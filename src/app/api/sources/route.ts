import { requireOwner } from "@/lib/owner";
import { sql } from "@/lib/db";
import { hashId } from "@/lib/text";
import { assertPublicHttpUrl } from "@/lib/ssrf";
import { ensureReady } from "@/lib/sync";
import type { SourceRow, TrackHint } from "@/lib/types";

export const dynamic = "force-dynamic";

const HINTS = new Set(["breaking", "collective_money", "individual_money", "social_viral", "mixed"]);

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  await ensureReady();
  const sources = await sql<SourceRow>(
    `select id, name, url, kind, track_hint, builtin, enabled, last_fetch_at, last_status, last_error, last_item_count
     from sources order by builtin desc, name asc`,
  );
  return Response.json({ sources }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    await ensureReady();
    const body = (await request.json()) as {
      name?: string;
      url?: string;
      trackHint?: string;
    };
    const name = (body.name || "").trim().slice(0, 60);
    const url = (body.url || "").trim();
    const trackHint = (HINTS.has(body.trackHint || "") ? body.trackHint : "mixed") as TrackHint;
    if (!name || !url) {
      return Response.json({ error: "请填写名称和 RSS 地址" }, { status: 400 });
    }
    await assertPublicHttpUrl(url);
    const count = await sql<{ n: number }>(
      "select count(*)::int as n from sources where builtin = false",
    );
    if (Number(count[0]?.n || 0) >= 20) {
      return Response.json({ error: "自定义源最多 20 个" }, { status: 400 });
    }
    const id = `custom-${hashId(url)}`;
    await sql(
      `insert into sources (id, name, url, kind, track_hint, builtin, enabled)
       values ($1,$2,$3,'rss',$4,false,true)
       on conflict (id) do update set name = excluded.name, url = excluded.url, enabled = true`,
      [id, name, url, trackHint],
    );
    return Response.json({ ok: true, id }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "添加失败";
    return Response.json({ error: message }, { status: 400 });
  }
}
