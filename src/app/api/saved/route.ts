import { sql } from "@/lib/db";
import { requireOwner } from "@/lib/owner";
import { ensureReady } from "@/lib/sync";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    await ensureReady();
    const body = (await request.json()) as { ids?: string[] };
    const ids = (body.ids ?? [])
      .filter((id) => typeof id === "string" && /^[a-zA-Z0-9:_-]{6,80}$/.test(id))
      .slice(0, 200);
    const viewerKey = identity.sub.slice(0, 120);
    await sql("delete from saved_marks where viewer_key = $1", [viewerKey]);
    for (const id of ids) {
      await sql(
        "insert into saved_marks (viewer_key, item_id) values ($1, $2) on conflict do nothing",
        [viewerKey, id],
      );
    }
    return Response.json({ ok: true, count: ids.length }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存失败";
    return Response.json({ error: message }, { status: 500 });
  }
}
