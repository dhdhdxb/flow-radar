import { requireOwner } from "@/lib/owner";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  if (!/^[a-z0-9._-]{2,80}$/i.test(id)) {
    return Response.json({ error: "无效数据源" }, { status: 400 });
  }
  const body = (await request.json()) as { enabled?: boolean };
  if (typeof body.enabled !== "boolean") {
    return Response.json({ error: "缺少 enabled" }, { status: 400 });
  }
  await sql("update sources set enabled = $1 where id = $2", [body.enabled, id]);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  if (!/^[a-z0-9._-]{2,80}$/i.test(id)) {
    return Response.json({ error: "无效数据源" }, { status: 400 });
  }
  const rows = await sql<{ builtin: boolean }>("select builtin from sources where id = $1", [id]);
  if (!rows[0]) return Response.json({ error: "数据源不存在" }, { status: 404 });
  if (rows[0].builtin) {
    return Response.json({ error: "内置源只能停用，不能删除" }, { status: 400 });
  }
  await sql("delete from sources where id = $1 and builtin = false", [id]);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
