import { sql } from "./db";
import { DEFAULT_KEYWORDS } from "./sources";
import type { PublicSettings } from "./types";

export type { PublicSettings };

export type AppSettings = {
  pollIntervalMinutes: number;
  watchKeywords: string[];
  notifyWebhookUrl: string;
  notifyTelegramBotToken: string;
  notifyTelegramChatId: string;
  notifyFeishuUrl: string;
  notifyWecomUrl: string;
  notifyOnHighAlert: boolean;
  notifySOnly: boolean;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiModel: string;
};

const DEFAULTS: AppSettings = {
  pollIntervalMinutes: 5,
  watchKeywords: DEFAULT_KEYWORDS,
  notifyWebhookUrl: "",
  notifyTelegramBotToken: "",
  notifyTelegramChatId: "",
  notifyFeishuUrl: "",
  notifyWecomUrl: "",
  notifyOnHighAlert: true,
  notifySOnly: true,
  openaiBaseUrl: "https://api.openai.com/v1",
  openaiApiKey: "",
  openaiModel: "gpt-4o-mini",
};

type SettingRow = { key: string; value: unknown };

export async function getSettings(): Promise<AppSettings> {
  const rows = await sql<SettingRow>("select key, value from settings");
  const map = new Map(rows.map((row) => [row.key, row.value]));
  return {
    pollIntervalMinutes: clampInterval(map.get("pollIntervalMinutes")),
    watchKeywords: asStringArray(map.get("watchKeywords"), DEFAULTS.watchKeywords),
    notifyWebhookUrl: asString(map.get("notifyWebhookUrl")),
    notifyTelegramBotToken: asString(map.get("notifyTelegramBotToken")),
    notifyTelegramChatId: asString(map.get("notifyTelegramChatId")),
    notifyFeishuUrl: asString(map.get("notifyFeishuUrl")),
    notifyWecomUrl: asString(map.get("notifyWecomUrl")),
    notifyOnHighAlert: map.get("notifyOnHighAlert") !== false,
    notifySOnly: map.get("notifySOnly") !== false,
    openaiBaseUrl: asString(map.get("openaiBaseUrl")) || DEFAULTS.openaiBaseUrl,
    openaiApiKey: asString(map.get("openaiApiKey")),
    openaiModel: asString(map.get("openaiModel")) || DEFAULTS.openaiModel,
  };
}

export function toPublicSettings(settings: AppSettings): PublicSettings {
  return {
    pollIntervalMinutes: settings.pollIntervalMinutes,
    watchKeywords: settings.watchKeywords,
    notifyWebhookSet: settings.notifyWebhookUrl !== "",
    notifyTelegramBotTokenSet: settings.notifyTelegramBotToken !== "",
    notifyTelegramChatId: settings.notifyTelegramChatId,
    notifyFeishuSet: settings.notifyFeishuUrl !== "",
    notifyWecomSet: settings.notifyWecomUrl !== "",
    notifyOnHighAlert: settings.notifyOnHighAlert,
    notifySOnly: settings.notifySOnly,
    openaiBaseUrl: settings.openaiBaseUrl,
    openaiApiKeySet: settings.openaiApiKey !== "",
    openaiModel: settings.openaiModel,
  };
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const next: AppSettings = {
    ...current,
    ...patch,
    pollIntervalMinutes: clampInterval(
      patch.pollIntervalMinutes ?? current.pollIntervalMinutes,
    ),
    watchKeywords: (patch.watchKeywords ?? current.watchKeywords)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 40),
  };
  const entries: [string, unknown][] = [
    ["pollIntervalMinutes", next.pollIntervalMinutes],
    ["watchKeywords", next.watchKeywords],
    ["notifyWebhookUrl", next.notifyWebhookUrl],
    ["notifyTelegramBotToken", next.notifyTelegramBotToken],
    ["notifyTelegramChatId", next.notifyTelegramChatId],
    ["notifyFeishuUrl", next.notifyFeishuUrl],
    ["notifyWecomUrl", next.notifyWecomUrl],
    ["notifyOnHighAlert", next.notifyOnHighAlert],
    ["notifySOnly", next.notifySOnly],
    ["openaiBaseUrl", next.openaiBaseUrl],
    ["openaiApiKey", next.openaiApiKey],
    ["openaiModel", next.openaiModel],
  ];
  for (const [key, value] of entries) {
    await sql(
      `insert into settings (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value`,
      [key, JSON.stringify(value)],
    );
  }
  return next;
}

export async function getMeta(key: string): Promise<string | null> {
  const rows = await sql<SettingRow>("select value from settings where key = $1", [key]);
  const value = rows[0]?.value;
  return typeof value === "string" ? value : value == null ? null : String(value);
}

export async function setMeta(key: string, value: string): Promise<void> {
  await sql(
    `insert into settings (key, value) values ($1, $2::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [key, JSON.stringify(value)],
  );
}

function clampInterval(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return 5;
  return Math.min(180, Math.max(5, Math.round(num)));
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  return value.filter((item): item is string => typeof item === "string").slice(0, 40);
}
