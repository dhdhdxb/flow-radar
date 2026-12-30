import { getSettings, saveSettings, toPublicSettings, type AppSettings } from "@/lib/settings";
import { requireOwner } from "@/lib/owner";
import { assertPublicHttpUrl } from "@/lib/ssrf";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  const settings = await getSettings();
  return Response.json(toPublicSettings(settings), {
    headers: { "cache-control": "private, no-store" },
  });
}

export async function PUT(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const current = await getSettings();
    const patch: Partial<AppSettings> = {};

    if (typeof body.pollIntervalMinutes === "number") {
      patch.pollIntervalMinutes = body.pollIntervalMinutes;
    }
    if (Array.isArray(body.watchKeywords)) {
      patch.watchKeywords = body.watchKeywords
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 40);
    }
    if (typeof body.notifyOnHighAlert === "boolean") {
      patch.notifyOnHighAlert = body.notifyOnHighAlert;
    }
    if (typeof body.notifySOnly === "boolean") {
      patch.notifySOnly = body.notifySOnly;
    }
    if (typeof body.notifyTelegramChatId === "string") {
      patch.notifyTelegramChatId = body.notifyTelegramChatId.trim().slice(0, 64);
    }
    if (typeof body.openaiModel === "string") {
      patch.openaiModel = body.openaiModel.trim().slice(0, 80) || current.openaiModel;
    }

    patch.notifyWebhookUrl = await optionalUrl(body.notifyWebhookUrl, current.notifyWebhookUrl);
    patch.notifyFeishuUrl = await optionalUrl(body.notifyFeishuUrl, current.notifyFeishuUrl);
    patch.notifyWecomUrl = await optionalUrl(body.notifyWecomUrl, current.notifyWecomUrl);
    patch.openaiBaseUrl = await optionalUrl(body.openaiBaseUrl, current.openaiBaseUrl, false);

    if (typeof body.notifyTelegramBotToken === "string") {
      const token = body.notifyTelegramBotToken.trim();
      if (token && token !== "********") patch.notifyTelegramBotToken = token.slice(0, 120);
    }
    if (typeof body.openaiApiKey === "string") {
      const key = body.openaiApiKey.trim();
      if (key && key !== "********") patch.openaiApiKey = key.slice(0, 200);
    }
    if (body.clearTelegramToken === true) patch.notifyTelegramBotToken = "";
    if (body.clearOpenaiKey === true) patch.openaiApiKey = "";
    if (body.clearWebhook === true) patch.notifyWebhookUrl = "";
    if (body.clearFeishu === true) patch.notifyFeishuUrl = "";
    if (body.clearWecom === true) patch.notifyWecomUrl = "";

    const saved = await saveSettings(patch);
    return Response.json(toPublicSettings(saved), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存失败";
    return Response.json({ error: message }, { status: 400 });
  }
}

async function optionalUrl(
  value: unknown,
  fallback: string,
  allowEmpty = true,
): Promise<string> {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "********") return fallback;
  if (!allowEmpty && !trimmed) return fallback;
  await assertPublicHttpUrl(trimmed);
  return trimmed.slice(0, 500);
}
