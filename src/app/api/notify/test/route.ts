import { requireOwner } from "@/lib/owner";
import { sendTestNotification } from "@/lib/notify";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const results = await sendTestNotification();
    const ok = results.some((item) => item.ok);
    return Response.json(
      { ok, results },
      { status: ok ? 200 : 400, headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "测试失败";
    return Response.json({ error: message }, { status: 400 });
  }
}
