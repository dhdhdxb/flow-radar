import { sql } from "./db";
import { getSettings } from "./settings";
import { safeFetch } from "./safe-fetch";
import type { SignalRow } from "./types";
import { SEVERITY_LABEL, TRACK_LABEL } from "./types";

export async function notifyNewSignals(signals: SignalRow[]): Promise<void> {
  const settings = await getSettings();
  if (!settings.notifyOnHighAlert) return;
  const hot = settings.notifySOnly
    ? signals.filter((item) => item.theme === "invest" && item.grade === "S")
    : signals.filter((item) => item.severity === "high_alert" || item.severity === "high_heat");
  if (hot.length === 0) return;
  const lines = hot.slice(0, 6).flatMap((item) => {
    const title = item.title_zh;
    if (!title) return [];
    const label = item.grade === "S" ? "顶级" : SEVERITY_LABEL[item.severity];
    return [`【${label}｜${TRACK_LABEL[item.track]}】${title}\n${item.url}`];
  });
  if (lines.length === 0) return;
  const text = settings.notifySOnly
    ? `投资流量APP发现 ${hot.length} 条顶级突发\n\n${lines.join("\n\n")}`
    : `投资流量APP发现 ${hot.length} 条高优先级信号\n\n${lines.join("\n\n")}`;
  await dispatchAll(text, "signal");
}

export async function sendTestNotification(): Promise<{ channel: string; ok: boolean; detail: string }[]> {
  return dispatchAll(
    "投资流量APP测试通知：推送通道已接通。之后出现高影响信号时，会发到这里。",
    "test",
  );
}

async function dispatchAll(
  text: string,
  kind: string,
): Promise<{ channel: string; ok: boolean; detail: string }[]> {
  const settings = await getSettings();
  const jobs: { channel: string; run: () => Promise<void> }[] = [];
  if (settings.notifyWebhookUrl) {
    jobs.push({
      channel: "webhook",
      run: () => postJson(settings.notifyWebhookUrl, { text, source: "flow-radar", kind }),
    });
  }
  if (settings.notifyFeishuUrl) {
    jobs.push({
      channel: "feishu",
      run: () =>
        postJson(settings.notifyFeishuUrl, {
          msg_type: "text",
          content: { text },
        }),
    });
  }
  if (settings.notifyWecomUrl) {
    jobs.push({
      channel: "wecom",
      run: () =>
        postJson(settings.notifyWecomUrl, {
          msgtype: "text",
          text: { content: text },
        }),
    });
  }
  if (settings.notifyTelegramBotToken && settings.notifyTelegramChatId) {
    jobs.push({
      channel: "telegram",
      run: () => sendTelegram(settings.notifyTelegramBotToken, settings.notifyTelegramChatId, text),
    });
  }
  if (jobs.length === 0) {
    return [{ channel: "none", ok: false, detail: "尚未配置任何推送通道" }];
  }
  const results = [];
  for (const job of jobs) {
    try {
      await job.run();
      await logNotice(job.channel, true, "ok");
      results.push({ channel: job.channel, ok: true, detail: "已发送" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "发送失败";
      await logNotice(job.channel, false, detail);
      results.push({ channel: job.channel, ok: false, detail });
    }
  }
  return results;
}

async function postJson(url: string, body: unknown): Promise<void> {
  const response = await safeFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: 10000,
    checkPublic: true,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}`);
  }
}

async function sendTelegram(token: string, chatId: string, text: string): Promise<void> {
  if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)) throw new Error("Telegram Bot Token 格式无效");
  if (!/^-?[0-9]+$/.test(chatId) && !/^@[A-Za-z0-9_]{5,}$/.test(chatId)) {
    throw new Error("Telegram Chat ID 格式无效");
  }
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  await postJson(url, { chat_id: chatId, text, disable_web_page_preview: true });
}

async function logNotice(channel: string, ok: boolean, detail: string): Promise<void> {
  await sql(
    "insert into notification_log (channel, ok, detail) values ($1, $2, $3)",
    [channel, ok, detail.slice(0, 240)],
  );
}
