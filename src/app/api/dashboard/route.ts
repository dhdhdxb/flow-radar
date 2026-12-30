import { loadDashboard } from "@/lib/query";
import { viewerIsOwner } from "@/lib/owner";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const owner = await viewerIsOwner(request);
    const url = new URL(request.url);
    const saved = url.searchParams.get("saved") || "";
    const data = await loadDashboard(
      {
        theme: url.searchParams.get("theme") || "invest",
        lane: url.searchParams.get("lane") || "all",
        q: url.searchParams.get("q") || "",
        savedIds: owner && saved ? saved.split(",").filter(Boolean) : [],
        grade: url.searchParams.get("grade") || "",
        limit: Number(url.searchParams.get("limit") || "40"),
      },
      { allowSync: owner, includeAdmin: owner },
    );
    return Response.json(data, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "加载失败";
    return Response.json({ error: message }, { status: 500 });
  }
}
