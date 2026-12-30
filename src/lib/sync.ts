import { applyRankSnapshot, type RankedItem } from "./charts";
import { classifyItem, looksCollective } from "./classify";
import { gradeFor } from "./grade";
import { refreshMarketBoard } from "./market-board";
import { sql } from "./db";
import { fetchSource } from "./fetchers";
import { resonanceIds, sectorsFor } from "./insight";
import { credibilityFor, extractTextMetrics, mergeMetrics } from "./metrics";
import { notifyNewSignals } from "./notify";
import { refreshOpportunities } from "./opportunities";
import { refreshMarketPulse } from "./pulse";
import { admitItem } from "./relevance";
import { getMeta, getSettings, setMeta } from "./settings";
import { BOARD_SOURCE_IDS, BUILTIN_SOURCES } from "./sources";
import { hashId, normalizeTitle, normalizeUrl } from "./text";
import { backfillBriefs } from "./brief";
import {
  isChineseDisplay,
  kickBackfill,
  translateSignals,
  translateStoredBoards,
} from "./translate";
import type { LeaderboardItem, MetricBadge, RawItem, SignalRow, SourceRow } from "./types";

export type SyncStatus = {
  running: boolean;
  lastSyncAt: string | null;
  lastNewCount: number;
  lastFetched: number;
  lastError: string | null;
};

const PRIORITY_SOURCE_IDS = new Set([
  "bbc-business",
  "cnbc-markets",
  "yahoo-finance",
  "sec-8k",
  "polymarket",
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
]);

const PRIORITY_ITEMS = 8;

const state = globalThis as unknown as {
  flowSyncRunning?: boolean;
  flowSyncPromise?: Promise<SyncStatus>;
  flowReady?: Promise<void>;
  flowReadKickAt?: number;
};

export async function ensureReady(): Promise<void> {
  state.flowReady ??= (async () => {
    await seedBuiltins();
    await applyProductDefaults();
  })().catch((error: unknown) => {
    state.flowReady = undefined;
    throw error;
  });
  await state.flowReady;
}

export function kickReadRefresh(allowSync: boolean): void {
  const now = Date.now();
  if (state.flowReadKickAt && now - state.flowReadKickAt < 4000) return;
  state.flowReadKickAt = now;
  void (async () => {
    try {
      await ensureReady();
      const total = Number((await sql<{ n: number }>("select count(*)::int as n from signals"))[0]?.n || 0);
      const boards = Number(
        (await sql<{ n: number }>("select count(*)::int as n from leaderboards"))[0]?.n || 0,
      );
      if (total === 0 || boards === 0) void runSync("boot");
      else if (allowSync && (await isStale())) void runSync("lazy");
      kickBackfill();
    } catch (error) {
      console.error("flow-radar read refresh failed", error instanceof Error ? error.message : error);
    }
  })();
}

export async function getSyncStatus(): Promise<SyncStatus> {
  const rows = await sql<{ key: string; value: unknown }>(
    "select key, value from settings where key = any($1::text[])",
    [["lastSyncAt", "lastNewCount", "lastFetched", "lastError"]],
  );
  const meta = new Map(rows.map((row) => [row.key, metaText(row.value)]));
  const lastSyncAt = meta.get("lastSyncAt") ?? null;
  const lastNewCount = Number(meta.get("lastNewCount") || "0");
  const lastFetched = Number(meta.get("lastFetched") || "0");
  const lastError = meta.get("lastError") ?? null;
  return {
    running: Boolean(state.flowSyncRunning),
    lastSyncAt,
    lastNewCount: Number.isFinite(lastNewCount) ? lastNewCount : 0,
    lastFetched: Number.isFinite(lastFetched) ? lastFetched : 0,
    lastError: lastError && lastError !== "null" ? lastError : null,
  };
}

function metaText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value == null) return null;
  return String(value);
}

export async function isStale(): Promise<boolean> {
  const settings = await getSettings();
  const last = await getMeta("lastSyncAt");
  if (!last) return true;
  const age = Date.now() - new Date(last).getTime();
  return age > settings.pollIntervalMinutes * 60_000;
}

export async function runSync(reason: "boot" | "interval" | "manual" | "lazy"): Promise<SyncStatus> {
  if (state.flowSyncPromise) return state.flowSyncPromise;
  state.flowSyncRunning = true;
  state.flowSyncPromise = doSync(reason).finally(() => {
    state.flowSyncRunning = false;
    state.flowSyncPromise = undefined;
  });
  return state.flowSyncPromise;
}

async function doSync(reason: string): Promise<SyncStatus> {
  await ensureReady();
  const run = await sql<{ id: number }>(
    "insert into sync_runs (status) values ($1) returning id",
    ["running"],
  );
  const runId = run[0]?.id;
  let fetched = 0;
  const fresh: SignalRow[] = [];
  const boardItems = new Map<string, RawItem[]>();
  try {
    const settings = await getSettings();
    const sources = await sql<SourceRow>(
      "select id, name, url, kind, track_hint, builtin, enabled, last_fetch_at, last_status, last_error, last_item_count from sources where enabled = true order by builtin desc, name asc",
    );
    const signalCount = Number((await sql<{ n: number }>("select count(*)::int as n from signals"))[0]?.n || 0);
    const boardCount = Number(
      (await sql<{ n: number }>("select count(*)::int as n from leaderboards"))[0]?.n || 0,
    );
    const cold = signalCount === 0 || boardCount === 0;
    const rankedBoards = new Map<string, RankedItem[]>();

    if (reason === "boot" || cold) {
      const priority = sources.filter((source) => PRIORITY_SOURCE_IDS.has(source.id));
      const first = await ingestSources(priority, settings.watchKeywords, PRIORITY_ITEMS, rankedBoards, boardItems);
      fetched += first.fetched;
      fresh.push(...first.fresh);
      await translateSignals(first.fresh);
      await translateStoredBoards();
      await backfillBriefs();
      await refreshOpportunities(
        [...rankedBoards.entries()]
          .filter(([id]) => id.startsWith("apple-") || id.startsWith("play-") || id === "github-trending")
          .flatMap(([, rows]) => rows),
      );
      await refreshMarketPulse();
      await refreshMarketBoard({ earnings: false });
      await setMeta("prioritySyncAt", new Date().toISOString());
      await yieldToLoop();
    }

    const remaining =
      reason === "boot" || cold
        ? sources.filter((source) => !PRIORITY_SOURCE_IDS.has(source.id))
        : sources;
    const rest = await ingestSources(remaining, settings.watchKeywords, null, rankedBoards, boardItems);
    fetched += rest.fetched;
    fresh.push(...rest.fresh);
    if (reason === "boot" || cold) {
      const priorityAgain = sources.filter((source) => PRIORITY_SOURCE_IDS.has(source.id));
      const fuller = await ingestSources(priorityAgain, settings.watchKeywords, null, rankedBoards, boardItems);
      fetched += fuller.fetched;
      fresh.push(...fuller.fresh);
    }

    await refreshStoredSignals(settings.watchKeywords);
    await saveLeaderboards(boardItems);
    await refreshOpportunities(
      [...rankedBoards.entries()]
        .filter(([id]) => id.startsWith("apple-") || id.startsWith("play-") || id === "github-trending")
        .flatMap(([, rows]) => rows),
    );
    await refreshMarketPulse();
    await refreshMarketBoard();
    await pruneOld();
    if (fresh.length > 0) await translateSignals(fresh);
    kickBackfill();
    if (fresh.length > 0 && reason !== "boot") {
      const translated = await sql<SignalRow>(
        `select id, url, title, title_zh, excerpt, excerpt_zh, source_id, source_name,
                track, theme, severity, angle, heat_score, engagement, metrics, credibility,
                rank, published_at, fetched_at, grade
         from signals where id = any($1::text[])`,
        [fresh.map((item) => item.id)],
      );
      await notifyNewSignals(translated);
    }
    const finished = new Date().toISOString();
    await setMeta("lastSyncAt", finished);
    await setMeta("lastNewCount", String(fresh.length));
    await setMeta("lastFetched", String(fetched));
    await setMeta("lastError", "null");
    if (runId) {
      await sql(
        "update sync_runs set finished_at = now(), status = $1, new_count = $2, total_fetched = $3 where id = $4",
        ["ok", fresh.length, fetched, runId],
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "同步失败";
    await setMeta("lastError", message.slice(0, 240));
    if (runId) {
      await sql(
        "update sync_runs set finished_at = now(), status = $1, error = $2, total_fetched = $3 where id = $4",
        ["error", message.slice(0, 240), fetched, runId],
      );
    }
  }
  return getSyncStatus();
}

async function ingestSources(
  sources: SourceRow[],
  keywords: string[],
  limitPerSource: number | null,
  rankedBoards: Map<string, RankedItem[]>,
  boardItems: Map<string, RawItem[]>,
): Promise<{ fetched: number; fresh: SignalRow[] }> {
  if (sources.length === 0) return { fetched: 0, fresh: [] };
  const results = await mapPool(sources, 3, async (source) => {
    try {
      const result = await fetchSource(source);
      const items = limitPerSource == null ? result.items : result.items.slice(0, limitPerSource);
      await markSource(source.id, "ok", null, result.items.length);
      return { sourceId: source.id, items };
    } catch (error) {
      const raw = error instanceof Error ? error.message : "抓取失败";
      const message = raw.includes("403")
        ? "该源拒绝了当前网络访问"
        : raw.includes("404")
          ? "该源地址不可用"
          : raw.includes("abort")
            ? "抓取超时"
            : raw;
      await markSource(source.id, "error", message.slice(0, 240), 0);
      return { sourceId: source.id, items: [] as RawItem[] };
    }
  });
  const items: RawItem[] = [];
  for (const result of results) {
    if ((BOARD_SOURCE_IDS as readonly string[]).includes(result.sourceId) && result.items.length > 0) {
      const ranked = await applyRankSnapshot(result.sourceId, result.items);
      rankedBoards.set(result.sourceId, ranked.items);
      boardItems.set(result.sourceId, ranked.items);
      items.push(...ranked.items);
    } else {
      items.push(...result.items);
    }
    await yieldToLoop();
  }
  await saveLeaderboards(boardItems);
  const fresh: SignalRow[] = [];
  for (let i = 0; i < items.length; i++) {
    const saved = await upsertSignal(items[i], keywords);
    if (saved) fresh.push(saved);
    if (i % 12 === 11) await yieldToLoop();
  }
  return { fetched: items.length, fresh };
}

function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function upsertSignal(
  item: RawItem,
  keywords: string[],
): Promise<SignalRow | null> {
  const decision = admitItem(item);
  if (!decision.ok) return null;
  const urlNorm = normalizeUrl(item.url);
  const titleNorm = normalizeTitle(item.title);
  if (!titleNorm) return null;
  const existingUrl = await sql<{ id: string }>(
    "select id from signals where url_norm = $1 limit 1",
    [urlNorm],
  );
  if (existingUrl[0]) {
    const published = item.publishedAt ? item.publishedAt.toISOString() : null;
    const timeKind = item.timeKind ?? (published ? "source" : "missing");
    await sql(
      `update signals
       set metrics = $1::jsonb, rank = coalesce($2, rank), credibility = $3, theme = $4,
           engagement = greatest(engagement, $5), source_name = $6,
           title = $7, title_norm = $8, excerpt = $9,
           title_zh = case when title is distinct from $7 then null else title_zh end,
           excerpt_zh = case when excerpt is distinct from $9 then null else excerpt_zh end,
           summary_zh = case when title is distinct from $7 or excerpt is distinct from $9 then null else summary_zh end,
           conclusion_zh = case when title is distinct from $7 or excerpt is distinct from $9 then null else conclusion_zh end,
           published_at = case
             when $11 = 'snapshot' then null
             when $10::timestamptz is not null then $10::timestamptz
             else published_at
           end,
           time_kind = case
             when $11 = 'snapshot' then 'snapshot'
             when $10::timestamptz is not null then 'source'
             when time_kind = 'source' and published_at is not null then 'source'
             else $11
           end,
           rank_delta = $13,
           rank_state = $14
       where id = $12`,
      [
        JSON.stringify(itemMetrics(item)),
        item.rank ?? null,
        credibilityFor(item.sourceId),
        decision.theme,
        item.engagement,
        item.sourceName,
        item.title,
        titleNorm,
        item.excerpt || null,
        published,
        timeKind,
        existingUrl[0].id,
        item.rankDelta ?? null,
        item.rankState ?? null,
      ],
    );
    return null;
  }
  const existingTitle = await sql<{ id: string }>(
    "select id from signals where title_norm = $1 and fetched_at > now() - interval '3 days' limit 1",
    [titleNorm],
  );
  if (existingTitle[0]) return null;
  const classified = classifyItem(item, keywords);
  const id = hashId(urlNorm);
  const published = item.publishedAt ? item.publishedAt.toISOString() : null;
  const timeKind = item.timeKind ?? (published ? "source" : "missing");
  await sql(
    `insert into signals (
      id, url, url_norm, title, title_norm, excerpt, source_id, source_name,
      track, theme, severity, angle, heat_score, engagement, metrics, credibility, rank,
      published_at, time_kind, rank_delta, rank_state, sectors, grade
    ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22::jsonb,$23)
    on conflict (url_norm) do nothing`,
    [
      id,
      item.url,
      urlNorm,
      item.title,
      titleNorm,
      item.excerpt || null,
      item.sourceId,
      item.sourceName,
      classified.track,
      decision.theme,
      classified.severity,
      classified.angle,
      classified.heatScore,
      item.engagement,
      JSON.stringify(itemMetrics(item)),
      credibilityFor(item.sourceId),
      item.rank ?? null,
      published,
      timeKind,
      item.rankDelta ?? null,
      item.rankState ?? null,
      JSON.stringify(sectorsFor(`${item.title} ${item.excerpt}`)),
      gradeFor(decision.theme, `${item.title} ${item.excerpt}`, keywords, item.sourceId),
    ],
  );
  const rows = await sql<SignalRow>(
    `select id, url, title, title_zh, excerpt, excerpt_zh, source_id, source_name,
            track, theme, severity, angle, heat_score, engagement, metrics, credibility,
            rank, time_kind, published_at, fetched_at, sectors, resonance, rank_delta, rank_state
     from signals where id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

async function refreshStoredSignals(keywords: string[]): Promise<void> {
  const rows = await sql<{
    id: string;
    title: string;
    excerpt: string | null;
    source_id: string | null;
    source_name: string;
    engagement: number;
    published_at: string | null;
    track_hint: string | null;
    url: string;
    metrics: MetricBadge[] | string | null;
    rank: number | null;
    rank_delta: number | null;
    rank_state: RawItem["rankState"] | null;
  }>(
    `select s.id, s.title, s.excerpt, s.source_id, s.source_name, s.engagement, s.published_at, s.url,
            s.metrics, s.rank, s.rank_delta, s.rank_state, src.track_hint
     from signals s
     left join sources src on src.id = s.source_id`,
  );
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const item: RawItem = {
      title: row.title,
      url: row.url,
      excerpt: row.excerpt || "",
      publishedAt: row.published_at ? new Date(row.published_at) : null,
      engagement: Number(row.engagement || 0),
      sourceId: row.source_id || "",
      sourceName: row.source_name,
      trackHint: (row.track_hint as RawItem["trackHint"]) || "mixed",
      rank: row.rank ?? undefined,
      metrics: parseMetrics(row.metrics),
      rankDelta: row.rank_delta,
      rankState: row.rank_state ?? undefined,
    };
    const decision = admitItem(item);
    if (!decision.ok) {
      await sql("delete from signals where id = $1", [row.id]);
      continue;
    }
    if (
      row.source_id === "gnews-funding" &&
      !looksCollective(`${row.title} ${row.excerpt || ""}`)
    ) {
      await sql("delete from signals where id = $1", [row.id]);
      continue;
    }
    const classified = classifyItem(item, keywords);
    await sql(
      `update signals
       set track = $1, theme = $2, severity = $3, angle = $4, heat_score = $5,
           metrics = $6::jsonb, credibility = $7, sectors = $8::jsonb, grade = $9
       where id = $10`,
      [
        classified.track,
        decision.theme,
        classified.severity,
        classified.angle,
        classified.heatScore,
        JSON.stringify(itemMetrics(item)),
        credibilityFor(row.source_id),
        JSON.stringify(sectorsFor(`${row.title} ${row.excerpt || ""}`)),
        gradeFor(decision.theme, `${row.title} ${row.excerpt || ""}`, keywords, row.source_id),
        row.id,
      ],
    );
    if (index % 20 === 19) await yieldToLoop();
  }
  const live = await sql<{ id: string; title: string; source_id: string | null }>(
    "select id, title, source_id from signals where theme = 'invest'",
  );
  const resonant = resonanceIds(live);
  await sql("update signals set resonance = false where resonance = true");
  if (resonant.size > 0) {
    await sql("update signals set resonance = true where id = any($1::text[])", [[...resonant]]);
  }
  await sql(
    `update signals
     set published_at = null, time_kind = 'snapshot'
     where source_id like 'apple-%' or source_id like 'play-%' or source_id = 'github-trending'`,
  );
  await sql(
    `update signals s
     set source_name = src.name
     from sources src
     where s.source_id = src.id and s.source_name is distinct from src.name`,
  );
  await sql(
    `update signals
     set title_zh = null
     where title_zh ~ '[-–—]\\s*[A-Za-z][A-Za-z0-9 .,&''/-]{1,42}$'`,
  );
  await sql(
    `update signals
     set title_zh = null
     where title ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
       and (title_zh is null or title_zh !~ '[一-龥]')`,
  );
  await sql(
    `update signals
     set excerpt_zh = null
     where source_id = 'sec-8k' and coalesce(excerpt_zh, '') like '%<%>%'`,
  );
}

async function saveLeaderboards(boardItems: Map<string, RawItem[]>): Promise<void> {
  const boards: { id: string; title: string; sourceLabel: string }[] = [
    { id: "apple-top-free", title: "苹果商店美区免费榜", sourceLabel: "官方榜单" },
    { id: "apple-top-paid", title: "苹果商店美区付费榜", sourceLabel: "官方榜单" },
    { id: "apple-jp-free", title: "苹果商店日本免费榜", sourceLabel: "官方榜单" },
    { id: "apple-jp-paid", title: "苹果商店日本付费榜", sourceLabel: "官方榜单" },
    { id: "apple-sg-free", title: "苹果商店新加坡免费榜", sourceLabel: "官方榜单" },
    { id: "apple-sg-paid", title: "苹果商店新加坡付费榜", sourceLabel: "官方榜单" },
    { id: "play-top-free", title: "谷歌应用免费榜", sourceLabel: "官方榜单" },
    { id: "gtrends-us", title: "谷歌热搜飙升", sourceLabel: "官方榜单" },
    { id: "github-trending", title: "开源今日飙升", sourceLabel: "官方榜单" },
    { id: "hn-top", title: "黑客新闻热议", sourceLabel: "一手开源" },
  ];
  for (const board of boards) {
    const raw = boardItems.get(board.id);
    if (!raw || raw.length === 0) continue;
    const kept = raw
      .filter((item) => admitItem(item).ok)
      .filter((item) => board.id !== "play-top-free" || !/\b(game|puzzle|rpg|clash|saga)\b/i.test(item.title))
      .slice(0, 12);
    const previous = await sql<{ items: LeaderboardItem[] | string }>(
      "select items from leaderboards where id = $1",
      [board.id],
    );
    const prevItems = parseBoardItems(previous[0]?.items);
    const prevByUrl = new Map(prevItems.map((item) => [item.url, item]));
    const items: LeaderboardItem[] = kept.map((item, index) => {
      const prev = prevByUrl.get(item.url);
      return {
        rank: item.rank ?? index + 1,
        title: item.title,
        titleZh:
          prev?.title === item.title && prev.titleZh && isChineseDisplay(prev.titleZh)
            ? prev.titleZh
            : null,
        detail: item.excerpt,
        detailZh:
          prev?.detail === item.excerpt && prev.detailZh && isChineseDisplay(prev.detailZh)
            ? prev.detailZh
            : null,
        summaryZh:
          prev?.title === item.title && prev.summaryZh ? prev.summaryZh : null,
        conclusionZh:
          prev?.title === item.title && prev.conclusionZh ? prev.conclusionZh : null,
        url: item.url,
        metrics: itemMetrics(item),
        publishedAt: item.publishedAt ? item.publishedAt.toISOString() : null,
        timeKind: item.timeKind ?? (item.publishedAt ? "source" : "missing"),
        rankDelta: item.rankDelta ?? null,
        rankState: item.rankState ?? null,
      };
    });
    await sql(
      `insert into leaderboards (id, title, source_label, fetched_at, items)
       values ($1, $2, $3, now(), $4::jsonb)
       on conflict (id) do update set
         title = excluded.title,
         source_label = excluded.source_label,
         fetched_at = excluded.fetched_at,
         items = excluded.items`,
      [board.id, board.title, board.sourceLabel, JSON.stringify(items)],
    );
  }
}

function itemMetrics(item: RawItem): MetricBadge[] {
  return mergeMetrics(item.metrics, extractTextMetrics(`${item.title} ${item.excerpt}`));
}

function parseMetrics(value: MetricBadge[] | string | null): MetricBadge[] {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as MetricBadge[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseBoardItems(value: LeaderboardItem[] | string | undefined): LeaderboardItem[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value) as LeaderboardItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function pruneOld(): Promise<void> {
  await sql("delete from signals where fetched_at < now() - interval '21 days'");
  await sql(
    `delete from signals where id in (
      select id from signals order by fetched_at desc offset 2500
    )`,
  );
}

async function markSource(
  id: string,
  status: string,
  error: string | null,
  count: number,
): Promise<void> {
  await sql(
    `update sources
     set last_fetch_at = now(), last_status = $1, last_error = $2, last_item_count = $3
     where id = $4`,
    [status, error, count, id],
  );
}

async function seedBuiltins(): Promise<void> {
  const ids = BUILTIN_SOURCES.map((source) => source.id);
  for (const source of BUILTIN_SOURCES) {
    await sql(
      `insert into sources (id, name, url, kind, track_hint, builtin, enabled)
       values ($1,$2,$3,$4,$5,true,true)
       on conflict (id) do update set
         name = excluded.name,
         url = excluded.url,
         kind = excluded.kind,
         track_hint = excluded.track_hint,
         builtin = true`,
      [source.id, source.name, source.url, source.kind, source.trackHint],
    );
  }
  await sql("delete from signals where source_id like 'reddit-%'");
  await sql("delete from sources where builtin = true and not (id = any($1::text[]))", [ids]);
}

async function applyProductDefaults(): Promise<void> {
  const version = await getMeta("defaultsVersion");
  if (version === "2") return;
  const rows = await sql<{ value: unknown }>(
    "select value from settings where key = 'pollIntervalMinutes'",
  );
  const current = rows[0]?.value;
  if (current == null || current === 15 || current === "15") {
    await sql(
      `insert into settings (key, value) values ('pollIntervalMinutes', '5'::jsonb)
       on conflict (key) do update set value = excluded.value`,
    );
  }
  await setMeta("defaultsVersion", "2");
}

async function mapPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let index = 0;
  async function run() {
    while (index < items.length) {
      const current = index++;
      out[current] = await worker(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, () => run()));
  return out;
}
