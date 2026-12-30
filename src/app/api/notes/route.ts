import { sql } from "@/lib/db";
import { requireOwner } from "@/lib/owner";
import { ensureReady } from "@/lib/sync";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  await ensureReady();
  const rows = await sql<{ item_id: string; note: string; saved_at: string }>(
    `select item_id, note, saved_at from review_notes
     where viewer_id = $1
     order by saved_at desc
     limit 200`,
    [viewerId(identity)],
  );
  return Response.json(
    {
      notes: rows.map((row) => ({
        itemId: row.item_id,
        note: row.note,
        savedAt: row.saved_at,
      })),
    },
    { headers: { "cache-control": "private, no-store" } },
  );
}

export async function PUT(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    await ensureReady();
    const body = (await request.json()) as { itemId?: string; note?: string; saved?: boolean };
    const itemId = (body.itemId || "").trim();
    if (!/^[a-zA-Z0-9:_-]{6,80}$/.test(itemId)) {
      return Response.json({ error: "条目无效" }, { status: 400 });
    }
    const viewer = viewerId(identity);
    if (body.saved === false) {
      await sql("delete from review_notes where viewer_id = $1 and item_id = $2", [viewer, itemId]);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 280) : null;
    await sql(
      `insert into review_notes (viewer_id, item_id, note, saved_at, updated_at)
       values ($1, $2, $3, now(), now())
       on conflict (viewer_id, item_id) do update set
         note = case when $4::boolean then excluded.note else review_notes.note end,
         updated_at = now()`,
      [viewer, itemId, note ?? "", note !== null],
    );
    const rows = await sql<{ item_id: string; note: string; saved_at: string }>(
      "select item_id, note, saved_at from review_notes where viewer_id = $1 and item_id = $2",
      [viewer, itemId],
    );
    const row = rows[0];
    return Response.json(
      { itemId: row?.item_id, note: row?.note ?? "", savedAt: row?.saved_at ?? null },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存失败";
    return Response.json({ error: message }, { status: 400 });
  }
}

function viewerId(identity: { sub: string }): string {
  return identity.sub.slice(0, 120);
}
