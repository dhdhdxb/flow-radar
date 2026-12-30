import { requireOwner } from "@/lib/owner";
import { getSyncStatus, runSync } from "@/lib/sync";

export const dynamic = "force-dynamic";

const state = globalThis as unknown as { flowManualSyncAt?: number };

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const now = Date.now();
    if (state.flowManualSyncAt && now - state.flowManualSyncAt < 15_000) {
      const current = await getSyncStatus();
      return Response.json(current, {
        status: 429,
        headers: { "cache-control": "private, no-store" },
      });
    }
    state.flowManualSyncAt = now;
    const status = await runSync("manual");
    return Response.json(status, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "扫描失败";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function GET() {
  const status = await getSyncStatus();
  return Response.json(status, { headers: { "cache-control": "private, no-store" } });
}
