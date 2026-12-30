import { sql } from "./db";
import type { RawItem } from "./types";

export type RankState = "baseline" | "new" | "up" | "down" | "flat";

export type RankedItem = RawItem & {
  rankDelta: number | null;
  rankState: RankState;
};

type SnapshotItem = { key: string; rank: number; title: string; url: string };

export async function applyRankSnapshot(chartId: string, items: RawItem[]): Promise<{
  items: RankedItem[];
  baseline: boolean;
}> {
  const previous = await sql<{ items: SnapshotItem[] | string; captured_at: string }>(
    `select items, captured_at from chart_snapshots
     where chart_id = $1
     order by captured_at desc
     limit 1`,
    [chartId],
  );
  const prevItems = parseSnapshot(previous[0]?.items);
  const baseline = prevItems.length === 0;
  const prevRank = new Map(prevItems.map((item) => [item.key, item.rank]));
  const ranked: RankedItem[] = items.map((item, index) => {
    const rank = item.rank ?? index + 1;
    const key = item.url;
    if (baseline) return { ...item, rank, rankDelta: null, rankState: "baseline" };
    const before = prevRank.get(key);
    if (before == null) return { ...item, rank, rankDelta: null, rankState: "new" };
    const delta = before - rank;
    if (delta > 0) return { ...item, rank, rankDelta: delta, rankState: "up" };
    if (delta < 0) return { ...item, rank, rankDelta: delta, rankState: "down" };
    return { ...item, rank, rankDelta: 0, rankState: "flat" };
  });

  const snapshot: SnapshotItem[] = ranked.map((item) => ({
    key: item.url,
    rank: item.rank ?? 0,
    title: item.title,
    url: item.url,
  }));
  const unchanged =
    !baseline &&
    snapshot.length === prevItems.length &&
    snapshot.every((item, index) => item.key === prevItems[index]?.key && item.rank === prevItems[index]?.rank);
  const previousDay = previous[0]?.captured_at ? shanghaiDay(previous[0].captured_at) : "";
  const newDay = previousDay !== "" && previousDay !== shanghaiDay(new Date().toISOString());
  if (!unchanged || newDay) {
    await sql("insert into chart_snapshots (chart_id, items) values ($1, $2::jsonb)", [
      chartId,
      JSON.stringify(snapshot),
    ]);
  }
  await sql(
    `delete from chart_snapshots
     where chart_id = $1
       and id not in (
         select id from chart_snapshots where chart_id = $1 order by captured_at desc limit 120
       )`,
    [chartId],
  );
  return { items: ranked, baseline };
}

export type ChartStreak = {
  daysOnChart: number;
  trendDirection: "up" | "down" | "flat" | "new";
};

export async function chartStreaks(chartId: string): Promise<Map<string, ChartStreak>> {
  const rows = await sql<{ items: SnapshotItem[] | string; captured_at: string }>(
    `select items, captured_at from chart_snapshots
     where chart_id = $1
     order by captured_at desc
     limit 120`,
    [chartId],
  );
  const byDay = new Map<string, SnapshotItem[]>();
  for (const row of rows) {
    const day = shanghaiDay(row.captured_at);
    if (!byDay.has(day)) byDay.set(day, parseSnapshot(row.items));
  }
  const days = [...byDay.keys()];
  const streaks = new Map<string, ChartStreak>();
  const latest = byDay.get(days[0] ?? "") ?? [];
  for (const item of latest) {
    let streak = 0;
    let oldestRank = item.rank;
    for (const day of days) {
      const found = (byDay.get(day) ?? []).find((entry) => entry.key === item.key);
      if (!found) break;
      streak += 1;
      oldestRank = found.rank;
    }
    const earlier = days.slice(streak).some((day) => (byDay.get(day) ?? []).some((entry) => entry.key === item.key));
    let trendDirection: ChartStreak["trendDirection"] = "flat";
    if (streak <= 1) trendDirection = earlier || days.length <= 1 ? "flat" : "new";
    else if (item.rank < oldestRank) trendDirection = "up";
    else if (item.rank > oldestRank) trendDirection = "down";
    streaks.set(item.key, { daysOnChart: streak, trendDirection });
  }
  return streaks;
}

export function streakLabel(streak: ChartStreak | undefined): string | null {
  if (!streak || streak.daysOnChart < 2) return null;
  if (streak.trendDirection === "up") return `持续起量 · ${streak.daysOnChart}天上升`;
  if (streak.trendDirection === "down") return `连续在榜 · ${streak.daysOnChart}天`;
  return `持续起量 · ${streak.daysOnChart}天`;
}

function shanghaiDay(value: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

export function rankBadge(state: RankState | null | undefined, delta: number | null | undefined): string | null {
  if (state === "new") return "新上榜";
  if (state === "up" && delta && delta > 0) return `↑${delta}`;
  if (state === "down" && delta && delta < 0) return `↓${Math.abs(delta)}`;
  return null;
}

function parseSnapshot(value: SnapshotItem[] | string | undefined): SnapshotItem[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value) as SnapshotItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
