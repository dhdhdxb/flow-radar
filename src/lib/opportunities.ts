import { sql } from "./db";
import { hashId } from "./text";
import { opportunityCopy } from "./insight";
import type { RankedItem } from "./charts";
import type { MetricBadge } from "./types";

export type OpportunityRow = {
  id: string;
  title: string;
  product: string;
  trend: string;
  idea: string;
  summary: string | null;
  conclusion: string | null;
  metrics: MetricBadge[];
  source_label: string;
  url: string;
  updated_at: string;
};

export async function refreshOpportunities(items: RankedItem[]): Promise<void> {
  const rising = items.filter(
    (item) => item.rankState === "new" || (item.rankState === "up" && (item.rankDelta ?? 0) >= 2),
  );
  const fillers = items.filter(
    (item) => (item.rank ?? 99) <= 5 && !rising.some((row) => row.url === item.url),
  );
  const pool = [...rising, ...fillers].slice(0, 8);
  const keep = new Set<string>();
  for (const item of pool) {
    const id = hashId(`opp:${item.sourceId}:${item.url}`);
    keep.add(id);
    const copy = opportunityCopy(item);
    const metrics = [
      ...(item.rank ? [{ label: `榜第 ${item.rank} 名` }] : []),
      ...(item.rankState === "new"
        ? [{ label: "新上榜" }]
        : item.rankState === "up" && item.rankDelta
          ? [{ label: `↑${item.rankDelta}` }]
          : item.rankState === "baseline"
            ? [{ label: "首轮基线" }]
            : []),
    ].slice(0, 2);
    await sql(
      `insert into opportunities (id, title, product, trend, idea, metrics, source_label, url, updated_at)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8, now())
       on conflict (id) do update set
         title = excluded.title,
         product = excluded.product,
         trend = excluded.trend,
         idea = excluded.idea,
         metrics = excluded.metrics,
         source_label = excluded.source_label,
         url = excluded.url,
         updated_at = now()`,
      [id, item.title, copy.product, copy.trend, copy.idea, JSON.stringify(metrics), item.sourceName, item.url],
    );
  }
  if (keep.size > 0) {
    await sql("delete from opportunities where not (id = any($1::text[]))", [[...keep]]);
  }
}

export async function loadOpportunities(ids?: string[]): Promise<OpportunityRow[]> {
  if (ids) {
    if (ids.length === 0) return [];
    return sql<OpportunityRow>(
      `select id, title, product, trend, idea, summary, conclusion, metrics, source_label, url, updated_at
       from opportunities where id = any($1::text[])
       order by updated_at desc`,
      [ids],
    );
  }
  return sql<OpportunityRow>(
    `select id, title, product, trend, idea, summary, conclusion, metrics, source_label, url, updated_at
     from opportunities
     order by updated_at desc
     limit 16`,
  );
}
