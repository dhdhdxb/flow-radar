import { chartStreaks } from "./charts";
import { sql } from "./db";
import { gradeFor } from "./grade";
import { loadMarketBoard } from "./market-board";
import { loadOpportunities } from "./opportunities";
import { loadMarketPulse } from "./pulse";
import { getSettings } from "./settings";
import { ensureReady, getSyncStatus, kickReadRefresh } from "./sync";
import { toPublicSettings } from "./settings";
import { isCompleteBrief, isOneSentenceConclusion } from "./brief";
import { isChineseDisplay } from "./translate";
import type {
  Leaderboard,
  LeaderboardItem,
  MetricBadge,
  OpportunityCard,
  SignalRow,
  SourceRow,
  Theme,
} from "./types";

export type DashboardQuery = {
  theme?: string;
  lane?: string;
  q?: string;
  savedIds?: string[];
  grade?: string;
  limit?: number;
};

export async function loadDashboard(
  query: DashboardQuery,
  options: { allowSync?: boolean; includeAdmin?: boolean } = {},
) {
  await ensureReady();
  kickReadRefresh(Boolean(options.allowSync));

  const theme: Theme = query.theme === "traffic" ? "traffic" : "invest";
  const lane = query.lane || "all";
  const limit = Math.min(80, Math.max(12, query.limit ?? 40));
  const params: unknown[] = [];
  const where: string[] = [
    "title_zh is not null",
    "title_zh ~ '[一-龥]'",
    "summary_zh is not null",
    "conclusion_zh is not null",
  ];
  const opportunityLane = theme === "traffic" && lane === "opps";
  const boardLane = theme === "invest" && lane === "board";
  if (lane !== "saved" && !opportunityLane && !boardLane) {
    params.push(theme);
    where.push(`theme = $${params.length}`);
  }
  if (lane && lane !== "all" && lane !== "saved" && !opportunityLane) {
    if (theme === "invest" && lane === "sec") {
      where.push(`source_id = 'sec-8k'`);
    } else if (theme === "invest" && lane === "poly") {
      where.push(`source_id = 'polymarket'`);
    } else if (theme === "traffic" && lane === "apps") {
      where.push(`(source_id like 'apple-%' or source_id like 'play-%')`);
    } else if (theme === "traffic" && lane === "search") {
      where.push(`(source_id = 'gtrends-us' or source_id like 'github-%' or source_id like 'hn-%' or source_id = 'producthunt')`);
    }
  }
  if (query.q && query.q.trim()) {
    params.push(`%${query.q.trim().slice(0, 80)}%`);
    where.push(
      `(title ilike $${params.length} or coalesce(title_zh,'') ilike $${params.length} or coalesce(summary_zh,'') ilike $${params.length} or coalesce(conclusion_zh,'') ilike $${params.length} or coalesce(excerpt_zh,'') ilike $${params.length} or coalesce(excerpt,'') ilike $${params.length} or source_name ilike $${params.length})`,
    );
  }
  if (lane === "saved") {
    const ids = (query.savedIds ?? []).slice(0, 200);
    if (ids.length === 0) {
      where.push("false");
    } else {
      params.push(ids);
      where.push(`id = any($${params.length}::text[])`);
    }
  }
  if (theme === "invest" && query.grade === "S" && lane !== "saved" && !boardLane) {
    where.push(`grade = 'S'`);
  }
  if (opportunityLane || boardLane) where.push("false");
  params.push(limit);
  const signalQuery = opportunityLane
    ? Promise.resolve([] as SignalRow[])
    : sql<SignalRow>(
        `select id, url, title, title_zh, excerpt, excerpt_zh, summary_zh, conclusion_zh, source_id, source_name,
                track, theme, severity, angle, heat_score, engagement, metrics, credibility,
                rank, time_kind, published_at, fetched_at, sectors, resonance, rank_delta, rank_state,
                grade
         from signals
         where ${where.join(" and ")}
         order by published_at desc nulls last, rank asc nulls last, id desc
         limit $${params.length}`,
        params,
      );
  const [
    rawSignals,
    settingsRow,
    sources,
    sync,
    pendingRows,
    pulse,
    marketBoard,
    leaderboards,
    opportunityRows,
  ] = await Promise.all([
    signalQuery,
    getSettings(),
    sql<SourceRow>(
      `select id, name, url, kind, track_hint, builtin, enabled, last_fetch_at, last_status, last_error, last_item_count
       from sources order by builtin desc, name asc`,
    ),
    getSyncStatus(),
    sql<{ n: number }>(
      "select count(*)::int as n from signals where title_zh is null or summary_zh is null or conclusion_zh is null",
    ),
    theme === "invest" ? loadMarketPulse() : Promise.resolve([]),
    boardLane ? loadMarketBoard() : Promise.resolve(null),
    theme === "traffic" && lane !== "opps" ? loadLeaderboards() : Promise.resolve([]),
    theme === "traffic" && (lane === "opps" || lane === "saved" || lane === "all")
      ? loadOpportunities(lane === "saved" ? (query.savedIds ?? []).slice(0, 200) : undefined)
      : Promise.resolve([]),
  ]);
  const signals = (await attachStreaks(rawSignals.map((row) => normalizeSignal(row, settingsRow.watchKeywords)))).filter(
    (row) =>
      isChineseDisplay(row.title_zh) &&
      isCompleteBrief(row.summary_zh) &&
      isOneSentenceConclusion(row.conclusion_zh),
  );
  const liveSources = sources.filter((source) => source.enabled && source.last_status === "ok").length;
  const settings = options.includeAdmin ? toPublicSettings(settingsRow) : null;
  const opportunities = opportunityRows
    .map(toOpportunity)
    .filter(
      (item) =>
        isChineseDisplay(item.title) &&
        isCompleteBrief(item.summary) &&
        isOneSentenceConclusion(item.conclusion),
    );

  return {
    theme,
    signals,
    leaderboards,
    opportunities,
    pulse,
    marketBoard,
    sources: options.includeAdmin ? sources : [],
    liveSources,
    sourceTotal: sources.filter((s) => s.enabled).length,
    pendingTranslations: Number(pendingRows[0]?.n || 0),
    settings,
    canManage: Boolean(options.includeAdmin),
    sync,
    generatedAt: new Date().toISOString(),
  };
}

async function loadLeaderboards(): Promise<Leaderboard[]> {
  const rows = await sql<{
    id: string;
    title: string;
    source_label: string;
    fetched_at: string;
    items: LeaderboardItem[] | string;
  }>("select id, title, source_label, fetched_at, items from leaderboards order by id");
  const order = [
    "apple-top-free",
    "apple-top-paid",
    "apple-jp-free",
    "apple-jp-paid",
    "apple-sg-free",
    "apple-sg-paid",
    "play-top-free",
    "gtrends-us",
    "github-trending",
    "hn-top",
  ];
  const boards = [];
  const streakMaps = await Promise.all(rows.map((row) => chartStreaks(row.id)));
  for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      const streaks = streakMaps[index];
      const items = parseItems(row.items)
        .filter(
          (item) =>
            item.title &&
            isChineseDisplay(item.titleZh) &&
            isCompleteBrief(item.summaryZh) &&
            isOneSentenceConclusion(item.conclusionZh),
        )
        .map((item) => {
          const streak = streaks.get(item.url);
          return {
            ...item,
            titleZh: cleanZh(item.titleZh),
            detailZh: isChineseDisplay(item.detailZh) ? cleanZh(item.detailZh) : null,
            rankDelta: item.rankDelta ?? null,
            rankState: item.rankState ?? null,
            daysOnChart: streak?.daysOnChart ?? null,
            trendDirection: streak?.trendDirection ?? null,
          };
        });
      boards.push({
        id: row.id,
        title: row.title,
        sourceLabel: row.source_label,
        fetchedAt: row.fetched_at,
        baseline: items.length > 0 && items.every((item) => item.rankState === "baseline"),
        items,
      });
  }
  return boards.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

async function attachStreaks(signals: SignalRow[]): Promise<SignalRow[]> {
  const chartIds = [...new Set(signals.map((item) => item.source_id).filter((id): id is string => Boolean(id)))];
  const maps = new Map<string, Awaited<ReturnType<typeof chartStreaks>>>();
  const wanted = chartIds.filter(
    (chartId) =>
      chartId.startsWith("apple-") ||
      chartId.startsWith("play-") ||
      chartId === "github-trending" ||
      chartId === "gtrends-us" ||
      chartId === "hn-top",
  );
  const streakMaps = await Promise.all(wanted.map((chartId) => chartStreaks(chartId)));
  wanted.forEach((chartId, index) => {
    maps.set(chartId, streakMaps[index]);
  });
  return signals.map((item) => {
    const streak = item.source_id ? maps.get(item.source_id)?.get(item.url) : undefined;
    return {
      ...item,
      days_on_chart: streak?.daysOnChart ?? null,
      trend_direction: streak?.trendDirection ?? null,
    };
  });
}

function normalizeSignal(row: SignalRow, keywords: string[]): SignalRow {
  const theme = row.theme === "traffic" ? "traffic" : "invest";
  return {
    ...row,
    metrics: parseMetrics(row.metrics as MetricBadge[] | string),
    sectors: parseSectors(row.sectors as string[] | string),
    resonance: Boolean(row.resonance),
    title_zh: cleanZh(row.title_zh),
    excerpt_zh: cleanZh(
      isChineseDisplay(row.excerpt_zh)
        ? row.excerpt_zh
        : isChineseDisplay(row.excerpt)
          ? row.excerpt
          : row.excerpt_zh,
    ),
    theme,
    time_kind:
      row.time_kind === "snapshot" || row.time_kind === "source" ? row.time_kind : "missing",
    rank_delta: row.rank_delta == null ? null : Number(row.rank_delta),
    rank_state: row.rank_state ?? null,
    grade: row.grade === "S" || row.grade === "A" ? row.grade : gradeFor(theme, `${row.title} ${row.excerpt || ""}`, keywords, row.source_id),
    days_on_chart: row.days_on_chart ?? null,
    trend_direction: row.trend_direction ?? null,
  };
}

function toOpportunity(row: {
  id: string;
  title: string;
  product: string;
  trend: string;
  idea: string;
  summary: string | null;
  conclusion: string | null;
  metrics: MetricBadge[] | string;
  source_label: string;
  url: string;
}): OpportunityCard {
  return {
    id: row.id,
    title: row.title,
    product: row.product,
    trend: row.trend,
    idea: row.idea,
    summary: row.summary || "",
    conclusion: row.conclusion || "",
    metrics: parseMetrics(row.metrics),
    sourceLabel: row.source_label,
    url: row.url,
  };
}

function cleanZh(value: string | null | undefined): string | null {
  if (!value) return value ?? null;
  if (/[\u4e00-\u9fff]/.test(value)) return value.replace(/\s+/g, " ").trim();
  let text = value.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i += 1) {
    const next = text
      .replace(/\s*[-–—]{1,2}\s*[^\u4e00-\u9fff]{2,60}$/u, "")
      .replace(/\s+[^\s\u4e00-\u9fff]{2,48}$/u, "")
      .trim();
    if (next === text || !/[\u4e00-\u9fff]/.test(next)) break;
    text = next;
  }
  return text;
}

function parseMetrics(value: MetricBadge[] | string | null | undefined): MetricBadge[] {
  if (Array.isArray(value)) return value.slice(0, 2);
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as MetricBadge[];
    return Array.isArray(parsed) ? parsed.slice(0, 2) : [];
  } catch {
    return [];
  }
}

function parseSectors(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value.slice(0, 2);
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as string[];
    return Array.isArray(parsed) ? parsed.slice(0, 2) : [];
  } catch {
    return [];
  }
}

function parseItems(value: LeaderboardItem[] | string): LeaderboardItem[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value) as LeaderboardItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
