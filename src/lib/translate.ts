import { backfillBriefs } from "./brief";
import { sql } from "./db";
import { chineseMoney } from "./metrics";
import { safeFetch } from "./safe-fetch";
import { clip, hashId } from "./text";
import type { SignalRow } from "./types";

const EDGE_URL =
  "https://edge.microsoft.com/translate/translatetext?from=&to=zh-Hans&isEnterpriseClient=false";
const GOOGLE_URL = "https://translate.googleapis.com/translate_a/single";
const MYMEMORY_URL = "https://api.mymemory.translated.net/get";
const BATCH = 20;

const state = globalThis as unknown as {
  flowTranslateRunning?: Promise<void>;
  flowTranslateBlockedUntil?: number;
};

export function isMostlyChinese(text: string): boolean {
  const chars = [...text].filter((ch) => /\S/.test(ch));
  if (chars.length === 0) return true;
  const cjk = chars.filter((ch) => /[\u4e00-\u9fff]/.test(ch)).length;
  return cjk >= 2 && cjk / chars.length >= 0.22;
}

export function needsChinese(text: string | null | undefined): boolean {
  const value = (text || "").trim();
  if (!value) return false;
  if (hasKana(value)) return true;
  if (value.includes("」」")) return true;
  if (hasLeadingEnglishName(value)) return true;
  if (startsWithEnglishSentence(value) || hasLooseEnglishPhrase(value)) return true;
  if (/\bShow HN\b/.test(value) || /，HN，|\bHN\b/.test(value)) return true;
  if (/^名称「/.test(value) && /提交重大公告/.test(value)) return true;
  if (!/[A-Za-z]/.test(value)) return false;
  return !isChineseDisplay(value);
}

export function isChineseDisplay(text: string | null | undefined): boolean {
  const value = (text || "").trim();
  if (!value) return false;
  if (value.includes("」」")) return false;
  if (hasKana(value) && !/^应用「[^」]+」$/.test(value)) return false;
  if (/\bShow HN\b/.test(value) || /，HN，/.test(value)) return false;
  if (/^名称「/.test(value) && /提交重大公告/.test(value)) return false;
  if (hasLeadingEnglishName(value)) return false;
  if (isFramedShortName(value)) return true;
  if (/^开源仓库\s+\S+/.test(value) && cjkCount(value) >= 2 && !isEnglishSentence(value.replace(/^开源仓库\s+/, ""))) {
    return /[\u4e00-\u9fff]/.test(value);
  }
  const inner = unwrapFrame(value);
  if (inner !== value && isEnglishSentence(inner)) return false;
  const cjk = cjkCount(value);
  if (cjk < 2) return false;
  if (startsWithEnglishSentence(value)) return false;
  if (isEnglishSentence(value) && cjk < 6) return false;
  if (isMostlyChinese(value)) return true;
  if (cjk >= 4) return true;
  return /[的了是在和与及或为将把被从到对就也还又很更最不没这那其吗呢吧着过，。！？：；、]/.test(value);
}

export async function translateSignals(signals: SignalRow[]): Promise<void> {
  const pending = signals.filter((item) => needsTranslation(item));
  if (pending.length === 0) return;
  for (let i = 0; i < pending.length; i += BATCH) {
    await translateRows(pending.slice(i, i + BATCH));
    await yieldToLoop();
  }
}

export function kickBackfill(): void {
  void backfillTranslations().catch((error: unknown) => {
    console.error("translation backfill failed", error instanceof Error ? error.message : error);
  });
}

export async function translateStoredBoards(): Promise<void> {
  await backfillLeaderboards();
}

export async function backfillTranslations(): Promise<void> {
  if (state.flowTranslateRunning) {
    await state.flowTranslateRunning;
    return;
  }
  state.flowTranslateRunning = runBackfill().finally(() => {
    state.flowTranslateRunning = undefined;
  });
  await state.flowTranslateRunning;
}

function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function translateTexts(texts: string[]): Promise<(string | null)[]> {
  if (texts.length === 0) return [];
  const out: (string | null)[] = texts.map(() => null);
  const missing: { index: number; text: string }[] = [];
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i].trim();
    if (!text) continue;
    if (!needsChinese(text)) {
      out[i] = text;
      continue;
    }
    const cached = await readCache(text);
    if (cached) {
      out[i] = cached;
      continue;
    }
    missing.push({ index: i, text });
  }

  const ordered = [
    ...missing.filter((item) => !hasKana(item.text)),
    ...missing.filter((item) => hasKana(item.text)),
  ];
  for (let i = 0; i < ordered.length; i += BATCH) {
    const batch = ordered.slice(i, i + BATCH);
    const translated = await translateBatch(batch.map((item) => item.text));
    for (let j = 0; j < batch.length; j++) {
      const zh = finalize(batch[j].text, translated[j]);
      out[batch[j].index] = zh;
      if (zh && isChineseDisplay(zh) && !isFramedShortName(zh)) await writeCache(batch[j].text, zh);
      else if (zh && isFramedShortName(zh) && !isEnglishSentence(batch[j].text)) {
        await writeCache(batch[j].text, zh);
      }
    }
  }
  return out;
}

async function runBackfill(): Promise<void> {
  await backfillBriefs();
  await sql(
    `delete from translation_cache
     where zh_text !~ '[一-龥]'
        or zh_text ~ '[ぁ-んァ-ヶ]'
        or (zh_text like '名称「%' and zh_text ~ '[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}')
        or (zh_text like '应用「%' and zh_text not like '%」')
        or zh_text = '开源仓库'`,
  );
  await sql(
    `update signals set title_zh = null
     where (title_zh like '应用「%' and title_zh not like '%」')
        or title_zh ~ '[ぁ-んァ-ヶ]'
        or (title_zh like '名称「%' and title_zh ~ '[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}')`,
  );
  await sql(
    `update signals set excerpt_zh = null
     where (excerpt_zh like '应用「%' and excerpt_zh not like '%」')
        or excerpt_zh ~ '[ぁ-んァ-ヶ]'
        or (excerpt_zh like '名称「%' and excerpt_zh ~ '[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}')`,
  );
  await rewriteMoneyMetrics();
  await polishStoredChinese();
  await fillChineseExcerpts();
  await backfillLeaderboards();
  await backfillOpportunities();
  const deadline = Date.now() + 55_000;
  for (let round = 0; round < 50 && Date.now() < deadline; round++) {
    await yieldToLoop();
    const rows = await sql<SignalRow>(
      `select id, url, title, title_zh, excerpt, excerpt_zh, source_id, source_name,
              track, theme, severity, angle, heat_score, engagement, metrics, credibility,
              rank, published_at, fetched_at
       from signals
       where title_zh is null
          or title_zh !~ '[一-龥]'
          or title_zh ~ '[ぁ-んァ-ヶ]'
          or (title_zh ~ '[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}' and title_zh !~ '^公司「')
          or title_zh like '名称「%'
          or title_zh like '%」」%'
          or title_zh like '8-K%'
          or title_zh like '%Show HN%'
          or title_zh ~ '^[A-Za-z].*[一-龥]'
          or (coalesce(excerpt, '') <> '' and (
            excerpt_zh is null
            or excerpt_zh !~ '[一-龥]'
            or excerpt_zh ~ '[ぁ-んァ-ヶ]'
            or excerpt_zh ~ '[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}[[:space:]]+[A-Za-z]{3,}'
            or excerpt_zh like '%Show HN%'
          or excerpt_zh ~ '[A-Za-z]{4,}[[:space:]]+[A-Za-z]{4,}'
          or title_zh ~ '[A-Za-z]{4,}[[:space:]]+[A-Za-z]{4,}'
          ))
       order by fetched_at desc
       limit 40`,
    );
    if (rows.length === 0) break;
    const before = rows.map((row) => `${row.id}:${row.title_zh || ""}:${row.excerpt_zh || ""}`).join("|");
    await translateRows(rows);
    const afterRows = await sql<{ id: string; title_zh: string | null; excerpt_zh: string | null }>(
      "select id, title_zh, excerpt_zh from signals where id = any($1::text[])",
      [rows.map((row) => row.id)],
    );
    const after = afterRows.map((row) => `${row.id}:${row.title_zh || ""}:${row.excerpt_zh || ""}`).join("|");
    if (after === before) break;
  }
  await fillChineseExcerpts();
  await backfillLeaderboards();
  await backfillOpportunities();
  await rewriteMoneyMetrics();
  await backfillBriefs();
}

async function polishStoredChinese(): Promise<void> {
  const rows = await sql<{ id: string; title_zh: string | null; excerpt_zh: string | null }>(
    "select id, title_zh, excerpt_zh from signals where title_zh is not null or excerpt_zh is not null",
  );
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const title = row.title_zh ? polishZh(row.title_zh) : row.title_zh;
    const excerpt = row.excerpt_zh ? polishZh(row.excerpt_zh) : row.excerpt_zh;
    if (title !== row.title_zh || excerpt !== row.excerpt_zh) {
      await sql("update signals set title_zh = $1, excerpt_zh = $2 where id = $3", [title, excerpt, row.id]);
    }
    if (i % 30 === 29) await yieldToLoop();
  }
}

async function fillChineseExcerpts(): Promise<void> {
  const rows = await sql<{ id: string; title: string; excerpt: string; source_id: string | null }>(
    `select id, title, excerpt, source_id
     from signals
     where coalesce(excerpt, '') <> ''
       and (excerpt_zh is null or excerpt_zh = '' or excerpt_zh !~ '[一-龥]')`,
  );
  for (const row of rows) {
    const excerpt = row.excerpt.trim();
    let zh = "";
    if (!needsChinese(excerpt) && isChineseDisplay(excerpt)) {
      zh = excerpt;
    } else if (row.source_id === "sec-8k" || /^Filed:/i.test(excerpt)) {
      zh = chineseSecExcerpt(excerpt, row.title);
    }
    if (zh && isChineseDisplay(zh)) {
      await sql("update signals set excerpt_zh = $1 where id = $2", [clip(zh, 280), row.id]);
    }
  }
}

function needsTranslation(item: SignalRow): boolean {
  if (!item.title_zh || needsChinese(item.title_zh) || !isChineseDisplay(item.title_zh)) return true;
  const excerpt = (item.excerpt || "").trim();
  if (excerpt && (!item.excerpt_zh || needsChinese(item.excerpt_zh) || !isChineseDisplay(item.excerpt_zh))) {
    return true;
  }
  return false;
}

async function translateRows(rows: SignalRow[]): Promise<void> {
  const jobs: { id: string; field: "title" | "excerpt"; text: string }[] = [];
  const secRows = rows.filter(
    (row) =>
      (!row.title_zh || !isChineseDisplay(row.title_zh) || needsChinese(row.title_zh)) &&
      (row.source_id === "sec-8k" ||
        /提交重大公告：|提交\s*8-K：/.test(row.title) ||
        /提交重大公告：|提交\s*8-K：/.test(row.title_zh || "")),
  );
  if (secRows.length > 0) {
    const companies = secRows.map((row) => secCompany(row.title_zh || row.title));
    const translated = await translateTexts(companies);
    for (let i = 0; i < secRows.length; i++) {
      const zh = formatSecTitle(secRows[i].title_zh || secRows[i].title, translated[i]);
      if (zh && isChineseDisplay(zh)) {
        await sql("update signals set title_zh = $1 where id = $2", [clip(zh, 220), secRows[i].id]);
      }
    }
  }

  for (const row of rows) {
    if (!row.title_zh || !isChineseDisplay(row.title_zh) || needsChinese(row.title_zh)) {
      if (row.source_id === "sec-8k" || /提交重大公告：|提交\s*8-K：/.test(row.title) || /提交重大公告：|提交\s*8-K：/.test(row.title_zh || "")) {
        // Title is handled in the SEC batch above. Excerpts are handled below.
      } else if (isRepoName(row.title)) {
        const excerptZh = row.excerpt_zh && isChineseDisplay(row.excerpt_zh) ? row.excerpt_zh : null;
        const zh = excerptZh || `开源仓库 ${row.title}`;
        await sql("update signals set title_zh = $1 where id = $2", [clip(zh, 220), row.id]);
      } else if (!needsChinese(row.title) && isChineseDisplay(row.title)) {
        await sql("update signals set title_zh = $1 where id = $2", [clip(row.title, 220), row.id]);
      } else {
        jobs.push({ id: row.id, field: "title", text: stripPublisher(row.title) });
      }
    }
    const excerpt = (row.excerpt || "").trim();
    if (excerpt && (!row.excerpt_zh || !isChineseDisplay(row.excerpt_zh) || needsChinese(row.excerpt_zh))) {
      if (row.source_id === "sec-8k" || /^Filed:/i.test(excerpt)) {
        await sql("update signals set excerpt_zh = $1 where id = $2", [clip(chineseSecExcerpt(excerpt, row.title), 280), row.id]);
      } else if (!needsChinese(excerpt) && isChineseDisplay(excerpt)) {
        await sql("update signals set excerpt_zh = $1 where id = $2", [clip(excerpt, 280), row.id]);
      } else if (linkHeavy(excerpt)) {
        await sql("update signals set excerpt_zh = $1 where id = $2", ["摘要主要为原文链接。", row.id]);
      } else {
        jobs.push({ id: row.id, field: "excerpt", text: excerpt });
      }
    } else if (!excerpt && row.excerpt_zh == null) {
      await sql("update signals set excerpt_zh = '' where id = $1", [row.id]);
    }
  }

  for (let i = 0; i < jobs.length; i += BATCH) {
    const batch = jobs.slice(i, i + BATCH);
    const translated = await translateTexts(batch.map((job) => job.text));
    for (let j = 0; j < batch.length; j++) {
      const zh = translated[j];
      if (!zh || !isChineseDisplay(zh)) continue;
      const limit = batch[j].field === "title" ? 220 : 280;
      if (batch[j].field === "title") {
        await sql("update signals set title_zh = $1 where id = $2", [clip(zh, limit), batch[j].id]);
      } else {
        await sql("update signals set excerpt_zh = $1 where id = $2", [clip(zh, limit), batch[j].id]);
      }
    }
  }

  for (const row of rows) {
    if (!isRepoName(row.title)) continue;
    const latest = await sql<{ excerpt_zh: string | null }>("select excerpt_zh from signals where id = $1", [row.id]);
    const excerptZh = latest[0]?.excerpt_zh;
    if (excerptZh && isChineseDisplay(excerptZh) && !excerptZh.startsWith("开源仓库")) {
      await sql("update signals set title_zh = $1 where id = $2", [clip(excerptZh, 220), row.id]);
    }
  }
}

async function translateBatch(texts: string[]): Promise<(string | null)[]> {
  const edge = await translateEdge(texts, texts.some((text) => hasKana(text)) ? "ja" : "");
  if (edge.every((item) => item)) return edge;
  const out = [...edge];
  for (let i = 0; i < texts.length; i++) {
    if (out[i]) continue;
    out[i] = await translateGoogle(texts[i]);
    if (!out[i]) out[i] = await translateMyMemory(texts[i]);
  }
  return out;
}

async function translateEdge(texts: string[], from = ""): Promise<(string | null)[]> {
  const url = from
    ? `https://edge.microsoft.com/translate/translatetext?from=${from}&to=zh-Hans&isEnterpriseClient=false`
    : EDGE_URL;
  try {
    const response = await safeFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0",
      },
      body: JSON.stringify(texts),
      timeoutMs: 12000,
      checkPublic: true,
    });
    if (response.status < 200 || response.status >= 300) return texts.map(() => null);
    const data = JSON.parse(response.body) as {
      translations?: { text?: string }[];
    }[];
    if (!Array.isArray(data) || data.length !== texts.length) return texts.map(() => null);
    return data.map((item) => item.translations?.[0]?.text?.trim() || null);
  } catch {
    return texts.map(() => null);
  }
}

async function translateGoogle(text: string): Promise<string | null> {
  if ((state.flowTranslateBlockedUntil || 0) > Date.now()) return null;
  try {
    const url = `${GOOGLE_URL}?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(text.slice(0, 450))}`;
    const response = await safeFetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      timeoutMs: 8000,
      checkPublic: true,
    });
    if (response.status === 429) {
      state.flowTranslateBlockedUntil = Date.now() + 10 * 60_000;
      return null;
    }
    if (response.status < 200 || response.status >= 300) return null;
    const data = JSON.parse(response.body) as unknown;
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
    const joined = (data[0] as unknown[])
      .map((part) => (Array.isArray(part) ? String(part[0] ?? "") : ""))
      .join("")
      .trim();
    return joined || null;
  } catch {
    return null;
  }
}

async function translateMyMemory(text: string): Promise<string | null> {
  if ((state.flowTranslateBlockedUntil || 0) > Date.now()) return null;
  try {
    const url = `${MYMEMORY_URL}?q=${encodeURIComponent(text.slice(0, 450))}&langpair=en|zh-CN`;
    const response = await safeFetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      timeoutMs: 8000,
      checkPublic: true,
    });
    if (response.status === 429) {
      state.flowTranslateBlockedUntil = Date.now() + 10 * 60_000;
      return null;
    }
    if (response.status < 200 || response.status >= 300) return null;
    const data = JSON.parse(response.body) as {
      responseStatus?: number;
      responseData?: { translatedText?: string };
    };
    if (data.responseStatus && data.responseStatus !== 200) return null;
    const translated = data.responseData?.translatedText?.trim() || "";
    if (!translated || /MYMEMORY WARNING/i.test(translated)) return null;
    return translated;
  } catch {
    return null;
  }
}

function secCompany(title: string): string {
  const cleaned = title
    .replace(/^(名称|公司|应用)「([^」]+)」/, "$2")
    .replace(/」+$/g, "")
    .replace(/^8-K\/A\s*-\s*/i, "")
    .replace(/^8-K\s*-\s*/i, "")
    .trim();
  const match = cleaned.match(/^(.*?)\s*提交重大公告：(.+)$/) || cleaned.match(/^(.*?)\s*提交\s*8-K：(.+)$/);
  return (match?.[1] || cleaned).trim();
}

function formatSecTitle(title: string, companyZh: string | null): string | null {
  const cleaned = title
    .replace(/^(名称|公司|应用)「([^」]+)」/, "$2")
    .replace(/」+$/g, "")
    .replace(/^8-K\/A\s*-\s*/i, "")
    .replace(/^8-K\s*-\s*/i, "")
    .trim();
  const match = cleaned.match(/^(.*?)\s*提交重大公告：(.+)$/) || cleaned.match(/^(.*?)\s*提交\s*8-K：(.+)$/);
  if (!match) return companyZh;
  const translated = (companyZh || "").replace(/^应用「/, "公司「").replace(/^名称「/, "公司「");
  const name =
    translated &&
    /[\u4e00-\u9fff]{2,}/.test(translated) &&
    !isEnglishSentence(unwrapFrame(translated)) &&
    !/^公司「/.test(translated)
      ? translated
      : translated.startsWith("公司「")
        ? translated
        : `公司「${match[1]}」`;
  return `${name}提交重大公告：${match[2].replace(/^提交重大公告：/, "")}`;
}

function finalize(source: string, translated: string | null): string | null {
  const zh = polishZh(translated || "");
  if (zh && isChineseDisplay(zh)) return zh;
  if (zh && cjkCount(zh) >= 2 && !hasKana(zh) && !isEnglishSentence(zh)) return zh;
  if (!needsChinese(source) && isChineseDisplay(source)) return source;
  if (isEnglishSentence(source) || source.trim().length > 48) return null;
  if (isRepoName(source)) return `开源仓库 ${source.trim()}`;
  if (hasKana(source) && source.trim().length <= 24) return `应用「${source.trim()}」`;
  if (/[A-Za-z]/.test(source)) {
    const kind = /\b(Inc|Ltd|LLC|Corp|Limited|Holdings|Company|Co)\b\.?/i.test(source) ? "公司" : "应用";
    return `${kind}「${source.trim()}」`;
  }
  return null;
}

async function readCache(text: string): Promise<string | null> {
  const rows = await sql<{ zh_text: string }>(
    "select zh_text from translation_cache where source_hash = $1",
    [hashId(text)],
  );
  const zh = rows[0]?.zh_text?.trim() || "";
  if (!zh || !isChineseDisplay(zh)) return null;
  if (isEnglishSentence(text) && isFramedShortName(zh)) return null;
  return zh;
}

async function writeCache(text: string, zh: string): Promise<void> {
  await sql(
    `insert into translation_cache (source_hash, source_text, zh_text, updated_at)
     values ($1, $2, $3, now())
     on conflict (source_hash) do update set zh_text = excluded.zh_text, updated_at = now()`,
    [hashId(text), text.slice(0, 500), zh.slice(0, 500)],
  );
}

async function backfillLeaderboards(): Promise<void> {
  const boards = await sql<{ id: string; items: LeaderboardStored[] | string }>(
    "select id, items from leaderboards",
  );
  for (const board of boards) {
    const items = parseItems(board.items);
    const jobs: { item: LeaderboardStored; field: "title" | "detail"; text: string }[] = [];
    let changed = false;
    for (const item of items) {
      if ((item.titleZh || "").startsWith("应用「") && !(item.titleZh || "").includes("」")) {
        item.titleZh = null;
        changed = true;
      }
      if ((item.detailZh || "").startsWith("应用「") && !(item.detailZh || "").includes("」")) {
        item.detailZh = null;
        changed = true;
      }
      if (item.detail && (!item.detailZh || !isChineseDisplay(item.detailZh) || needsChinese(item.detail))) {
        jobs.push({ item, field: "detail", text: item.detail });
      }
      if (isRepoName(item.title || "")) {
        continue;
      }
      if (item.title && (!item.titleZh || !isChineseDisplay(item.titleZh) || needsChinese(item.titleZh) || needsChinese(item.title))) {
        jobs.push({ item, field: "title", text: item.title });
      }
    }
    if (jobs.length > 0) {
      const translated = await translateTexts(jobs.map((job) => job.text));
      jobs.forEach((job, index) => {
        const zh = translated[index];
        if (!zh || !isChineseDisplay(zh)) return;
        if (job.field === "title") job.item.titleZh = zh;
        else job.item.detailZh = zh;
        changed = true;
      });
    }
    for (const item of items) {
      if (!isRepoName(item.title || "")) continue;
      const zh =
        item.detailZh && isChineseDisplay(item.detailZh) && !item.detailZh.startsWith("开源仓库")
          ? item.detailZh
          : `开源仓库 ${item.title}`;
      if (item.titleZh !== zh) {
        item.titleZh = zh;
        changed = true;
      }
    }
    if (changed) {
      await sql("update leaderboards set items = $1::jsonb where id = $2", [
        JSON.stringify(items),
        board.id,
      ]);
    }
  }
}

async function backfillOpportunities(): Promise<void> {
  const rows = await sql<{
    id: string;
    title: string;
    product: string;
    source_label: string;
    url: string;
    title_zh: string | null;
    excerpt_zh: string | null;
    source_id: string | null;
  }>(
    `select o.id, o.title, o.product, o.source_label, o.url, s.title_zh, s.excerpt_zh, s.source_id
     from opportunities o
     left join signals s on s.url = o.url`,
  );
  const boards = await sql<{ items: LeaderboardStored[] | string }>("select items from leaderboards");
  const boardZh = new Map<string, string>();
  for (const board of boards) {
    for (const item of parseItems(board.items)) {
      if (item.url && item.titleZh && isChineseDisplay(item.titleZh) && !item.titleZh.startsWith("开源仓库")) {
        boardZh.set(item.url, item.titleZh);
      }
    }
  }
  for (const row of rows) {
    let zh = "";
    if (boardZh.get(row.url)) {
      zh = boardZh.get(row.url) || "";
    } else if (row.excerpt_zh && isChineseDisplay(row.excerpt_zh) && !needsChinese(row.excerpt_zh) && ((row.source_id || "").startsWith("github-") || isRepoName(row.title) || row.title.startsWith("开源仓库"))) {
      zh = row.excerpt_zh;
    } else if (row.title_zh && isChineseDisplay(row.title_zh) && !needsChinese(row.title_zh) && !row.title_zh.startsWith("开源仓库")) {
      zh = row.title_zh;
    } else if (row.excerpt_zh && isChineseDisplay(row.excerpt_zh) && !needsChinese(row.excerpt_zh)) {
      zh = row.excerpt_zh;
    } else if (isChineseDisplay(row.title) && !needsChinese(row.title)) {
      zh = row.title;
    }
    if (!zh) {
      const [translated] = await translateTexts([row.title]);
      if (translated && isChineseDisplay(translated)) zh = translated;
    }
    if (!zh) continue;
    const product = row.product.includes(row.title) ? row.product.replace(row.title, zh) : `${zh} · ${row.source_label}`;
    if (zh === row.title && product === row.product && isChineseDisplay(row.product)) continue;
    await sql("update opportunities set title = $1, product = $2 where id = $3", [
      clip(zh, 220),
      clip(product, 280),
      row.id,
    ]);
  }
}

async function rewriteMoneyMetrics(): Promise<void> {
  const signals = await sql<{ id: string; metrics: { label: string }[] | string }>(
    "select id, metrics from signals",
  );
  for (const row of signals) {
    const metrics = parseMetrics(row.metrics);
    let changed = false;
    const next = metrics.map((metric) => {
      const label = chineseMoney(metric.label);
      if (label !== metric.label) changed = true;
      return { label };
    });
    if (changed) {
      await sql("update signals set metrics = $1::jsonb where id = $2", [JSON.stringify(next), row.id]);
    }
  }
}

type LeaderboardStored = {
  rank: number;
  title: string;
  titleZh: string | null;
  detail: string;
  detailZh: string | null;
  url: string;
  metrics: { label: string }[];
};

function parseItems(value: LeaderboardStored[] | string): LeaderboardStored[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value) as LeaderboardStored[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseMetrics(value: { label: string }[] | string | null | undefined): { label: string }[] {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as { label: string }[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function polishZh(text: string): string {
  return text
    .replace(/\bShow HN\b/g, "黑客新闻新品")
    .replace(/\bHumanoid Expansion\b/g, "人形机器人扩张")
    .replace(/\bTechNode\b/g, "")
    .replace(/，HN，/g, "，黑客新闻，")
    .replace(/\bHN\b/g, "黑客新闻")
    .replace(/\s*(?:[-–—|]|·)\s*[A-Za-z][A-Za-z0-9 .,&'’/-]{1,42}$/u, "")
    .replace(/\s+[A-Za-z][A-Za-z0-9.-]+\.(?:io|com|ai|net|org)\s*$/i, "")
    .replace(/\s+(?:Dealroom|TechNode|Bloomberg|Reuters|CNBC|Anadolu Ajansı|彭博|雅虎财经英国)\s*$/i, "")
    .replace(/([\u4e00-\u9fff0-9。！？])\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*(?:\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*){0,3}\s*$/u, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function stripPublisher(text: string): string {
  return text
    .replace(/\s+[-–—]\s+[A-Za-z0-9][A-Za-z0-9 .,&'’/-]{1,42}$/u, "")
    .replace(/\s+[-–—]\s*[\u4e00-\u9fffA-Za-z0-9 .]{0,8}(Dealroom|Bloomberg|Reuters|CNBC|Yahoo|MarketWatch).*$/i, "")
    .trim();
}

function linkHeavy(text: string): boolean {
  const urls = text.match(/https?:\/\/\S+/g) ?? [];
  if (urls.length === 0) return false;
  const urlChars = urls.join("").length;
  return urlChars / Math.max(text.length, 1) >= 0.55;
}

function hasKana(text: string): boolean {
  return /[\u3040-\u30ff]/.test(text);
}

function cjkCount(text: string): number {
  return [...text].filter((ch) => /[\u4e00-\u9fff]/.test(ch)).length;
}

function latinWords(text: string): string[] {
  return text.match(/[A-Za-z][A-Za-z0-9+.#-]*/g) ?? [];
}

function isEnglishSentence(text: string): boolean {
  const words = latinWords(text);
  if (words.length >= 4 && cjkCount(text) < 4) return true;
  if (text.trim().length > 48 && words.length >= 3 && cjkCount(text) < 2) return true;
  return false;
}

function unwrapFrame(text: string): string {
  const match = text.match(/^(?:应用|名称|公司)「([^」]+)」/);
  return match?.[1] || text;
}

function isFramedShortName(text: string): boolean {
  const match = text.match(/^(应用|名称|开源仓库|公司)「([^」]{1,48})」(.*)$/);
  if (!match) return false;
  if (isEnglishSentence(match[2])) return false;
  return latinWords(match[2]).length <= 5 && /[\u4e00-\u9fff]/.test(text);
}

function isRepoName(text: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(text.trim());
}

function hasLooseEnglishPhrase(text: string): boolean {
  const stripped = text.replace(
    /\b(?:TikTok|YouTube|iPhone|iPad|macOS|OpenAI|ChatGPT|CapCut|GitHub|Claude|Meta|Apple|Google|Microsoft|Amazon|Nvidia|NVIDIA|Facebook|Temu|Shadowrocket|Procreate|Canvas|WebGL|Linux|Windows|Android|Rust|Bevy|React|TypeScript|JSON|YAML|RSS|CLI|API|GPU|CPU|SSD|VPN|PDF|HN)\b/g,
    " ",
  );
  return /\b[A-Za-z]{4,}(?:\s+[A-Za-z]{4,})+\b/.test(stripped);
}

function startsWithEnglishSentence(text: string): boolean {
  const trimmed = text.trim().replace(/^[^A-Za-z\u4e00-\u9fff]+/, "");
  if (!/^[A-Za-z]/.test(trimmed)) return false;
  const beforeChinese = trimmed.split(/[\u4e00-\u9fff]/)[0] || trimmed;
  return latinWords(beforeChinese).length >= 4;
}

const SEC_ITEM_ZH: Record<string, string> = {
  "1.01": "订立重大协议",
  "1.02": "终止重大协议",
  "2.01": "完成资产收购或处置",
  "2.02": "公布经营业绩",
  "2.05": "重组计划",
  "2.06": "资产减值",
  "4.01": "变更审计师",
  "4.02": "此前财报不可依赖",
  "5.02": "董事或高管变动",
  "5.07": "向证券持有人提交表决事项",
  "7.01": "公平披露",
  "8.01": "其他重大事项",
  "9.01": "财务报表与附件",
};

export function chineseSecExcerpt(summary: string, company: string): string {
  const filed = summary.match(/Filed:\s*([0-9-]+)/i)?.[1];
  const acc = summary.match(/AccNo:\s*([0-9-]+)/i)?.[1];
  const size = summary.match(/Size:\s*([0-9.]+\s*[KMG]?B)/i)?.[1];
  const items = [...summary.matchAll(/Item\s+(\d+\.\d+)\s*:?\s*([^I]*?)(?=Item\s+\d+\.\d+|$)/gi)].map((match) => {
    const label = SEC_ITEM_ZH[match[1]] || match[2].trim() || "重大事项";
    return `第${match[1]}项：${label}`;
  });
  const parts = [
    filed ? `提交日期：${filed}` : "",
    acc ? `编号：${acc}` : "",
    size ? `大小：${size.replace(/\s+/g, "")}` : "",
    ...items,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(" ");
  return `${company.replace(/\s*提交重大公告：.*$/, "")} 向美国证监会提交重大公告`;
}

function hasLeadingEnglishName(text: string): boolean {
  const match = text.trim().match(/^([A-Za-z][A-Za-z0-9 .,&'’+/-]{1,80}?)(?=\s*[\u4e00-\u9fff：:])/);
  if (!match) return false;
  return latinWords(match[1]).filter((word) => word.length >= 2).length >= 2;
}
