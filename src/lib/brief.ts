import { sql } from "./db";
import { getMeta, setMeta } from "./settings";
import { stripHtml } from "./text";
import { isChineseDisplay } from "./translate";
import type { CalendarEvent, LeaderboardItem, SignalRow } from "./types";

const BOILERPLATE =
  /\b(read more|continue reading|click here|appeared first on|subscribe to|sign up|all rights reserved|cookie policy)\b|阅读全文|点击查看|展开全文/gi;

export type Brief = {
  summary: string;
  conclusion: string;
};

export function isCompleteBrief(text: string | null | undefined): boolean {
  const value = (text || "").trim();
  if (!value || !isChineseDisplay(value)) return false;
  if (/[….]{2,}|……/.test(value)) return false;
  if (!/[。！？]$/.test(value)) return false;
  const sentences = value.split(/[。！？]/).map((part) => part.trim()).filter(Boolean);
  if (sentences.length < 1 || sentences.length > 2) return false;
  return sentences.every((sentence) => sentence.length >= 8);
}

export function briefForSignal(row: {
  title: string;
  title_zh?: string | null;
  excerpt?: string | null;
  excerpt_zh?: string | null;
  source_id?: string | null;
  source_name?: string | null;
  theme?: string | null;
  track?: string | null;
  grade?: string | null;
  sectors?: string[] | string | null;
  rank?: number | null;
  rank_delta?: number | null;
  rank_state?: string | null;
}): Brief | null {
  const title = chineseOrEmpty(row.title_zh) || "";
  if (!title) return null;
  const rawExcerptEarly = chineseOrEmpty(row.excerpt_zh) || chineseOrEmpty(row.excerpt) || "";
  if (looksTruncated(title) && !completeSentences(rawExcerptEarly) && row.source_id !== "sec-8k" && row.source_id !== "polymarket") {
    return null;
  }
  const source = row.source_name || "公开来源";
  const rawExcerpt = chineseOrEmpty(row.excerpt_zh) || chineseOrEmpty(row.excerpt) || "";
  const excerpt = completeSentences(rawExcerpt);
  const sectors = parseSectors(row.sectors);
  const summary = signalSummary(row.source_id || "", title, excerpt, rawExcerpt, source, row.rank ?? null);
  const conclusion = signalConclusion({
    sourceId: row.source_id || "",
    theme: row.theme === "traffic" ? "traffic" : "invest",
    title,
    summary,
    sectors,
    grade: row.grade ?? null,
    rank: row.rank ?? null,
    rankDelta: row.rank_delta ?? null,
    rankState: row.rank_state ?? null,
    excerpt: `${row.excerpt || ""} ${row.excerpt_zh || ""} ${row.title}`,
  });
  if (!isCompleteBrief(summary) || !isOneSentenceConclusion(conclusion)) {
    return null;
  }
  return { summary, conclusion };
}

export function briefForBoardItem(
  boardTitle: string,
  item: Pick<LeaderboardItem, "title" | "titleZh" | "detail" | "detailZh" | "rank" | "rankDelta" | "rankState">,
): Brief | null {
  const title = chineseOrEmpty(item.titleZh);
  if (!title) return null;
  const detail = completeSentences(chineseOrEmpty(item.detailZh) || "");
  const rankBit = item.rank ? `该条目目前排在${boardTitle}第${item.rank}名` : `该条目目前出现在${boardTitle}`;
  const move =
    item.rankState === "new"
      ? "这是本轮新上榜。"
      : item.rankState === "up" && item.rankDelta
        ? `名次比上一轮上升${item.rankDelta}位。`
        : item.rankState === "down" && item.rankDelta
          ? `名次比上一轮下降${Math.abs(item.rankDelta)}位。`
          : "名次与上一轮相比变化不大。";
  const topic = topicSentence(title);
  const detailSentence = detail ? firstSentence(detail) : "";
  const summary =
    detailSentence && detailSentence !== topic
      ? `${topic}${detailSentence}`
      : `${topic}${rankBit}。`;
  const conclusion =
    item.rankState === "new" || (item.rankState === "up" && (item.rankDelta ?? 0) >= 2)
      ? "结论：这个条目正在获得新增流量，适合继续观察能否留在榜上。"
      : item.rank != null && item.rank <= 3
        ? "结论：这个条目已进入榜单前列，当前曝光和下载关注度都偏高。"
        : `结论：这个条目仍在${boardTitle}内，流量热度需要结合后续名次再确认。`;
  if (!isCompleteBrief(summary) || !isOneSentenceConclusion(conclusion)) return null;
  return { summary, conclusion };
}

export function briefForOpportunity(row: {
  title: string;
  product: string;
  trend: string;
  idea: string;
  source_label: string;
}): Brief | null {
  const title = chineseOrEmpty(row.title);
  if (!title) return null;
  const trend = completeSentences(row.trend) || ensureSentence(row.trend);
  const idea = completeSentences(row.idea) || ensureSentence(row.idea);
  const summary = `${title}来自${row.source_label || "流量榜单"}。${firstSentence(trend)}`;
  const conclusion = `结论：${firstSentence(idea).replace(/。$/, "")}。`;
  if (!isCompleteBrief(summary) || !isOneSentenceConclusion(conclusion)) return null;
  return { summary, conclusion };
}

export function briefForEvent(kind: "macro" | "earnings", event: CalendarEvent): Brief | null {
  const title = chineseOrEmpty(event.title);
  if (!title) return null;
  const when = event.when ? event.when.slice(0, 10) : "日期待定";
  const detail = completeSentences(event.detail) || ensureSentence(event.detail || "日程细节尚未公布");
  if (kind === "macro") {
    const summary = `${title}列入本周宏观日程，时间是${when}。${firstSentence(detail)}`;
    const conclusion = /美联储|利率|通胀|非农|就业|生产总值/.test(title)
      ? `结论：${title}会直接影响利率和风险资产定价，公布前后波动通常加大。`
      : `结论：${title}属于需要跟踪的宏观事件，结果会影响相关板块预期。`;
    if (!isCompleteBrief(summary) || !isOneSentenceConclusion(conclusion)) return null;
    return { summary, conclusion };
  }
  const summary = `${title}的财报日期是${when}。${firstSentence(detail)}`;
  const conclusion = "结论：这家公司临近财报，业绩和指引会直接影响该股及同板块资金。";
  if (!isCompleteBrief(summary) || !isOneSentenceConclusion(conclusion)) return null;
  return { summary, conclusion };
}

export function isOneSentenceConclusion(text: string | null | undefined): boolean {
  const value = (text || "").trim();
  if (!value.startsWith("结论：")) return false;
  const body = value.slice(3).trim();
  if (!isChineseDisplay(body) || !/[。！？]$/.test(body)) return false;
  const sentences = body.split(/[。！？]/).map((part) => part.trim()).filter(Boolean);
  return sentences.length === 1 && sentences[0].length >= 8;
}

export async function backfillBriefs(): Promise<void> {
  const rows = await sql<SignalRow & { summary_zh: string | null; conclusion_zh: string | null }>(
    `select id, url, title, title_zh, excerpt, excerpt_zh, source_id, source_name,
            track, theme, severity, angle, heat_score, engagement, metrics, credibility,
            rank, time_kind, published_at, fetched_at, sectors, resonance, rank_delta, rank_state,
            grade, summary_zh, conclusion_zh
     from signals
     where title_zh is not null
     order by fetched_at desc
     limit 800`,
  );
  for (let i = 0; i < rows.length; i++) {
    const brief = briefForSignal(rows[i]);
    if (!brief) {
      if (rows[i].summary_zh || rows[i].conclusion_zh) {
        await sql("update signals set summary_zh = null, conclusion_zh = null where id = $1", [rows[i].id]);
      }
      continue;
    }
    if (rows[i].summary_zh === brief.summary && rows[i].conclusion_zh === brief.conclusion) continue;
    await sql("update signals set summary_zh = $1, conclusion_zh = $2 where id = $3", [
      brief.summary,
      brief.conclusion,
      rows[i].id,
    ]);
    if (i % 25 === 24) await yieldToLoop();
  }
  await backfillBoardBriefs();
  await backfillOpportunityBriefs();
  await backfillMarketBriefs();
}

async function backfillMarketBriefs(): Promise<void> {
  const raw = await getMeta("marketBoard");
  if (!raw) return;
  try {
    const board = JSON.parse(raw) as {
      macro?: CalendarEvent[];
      earnings?: CalendarEvent[];
    };
    let changed = false;
    for (const event of board.macro ?? []) {
      const brief = briefForEvent("macro", event);
      if (!brief) continue;
      if (event.summary === brief.summary && event.conclusion === brief.conclusion) continue;
      event.summary = brief.summary;
      event.conclusion = brief.conclusion;
      changed = true;
    }
    for (const event of board.earnings ?? []) {
      const brief = briefForEvent("earnings", event);
      if (!brief) continue;
      if (event.summary === brief.summary && event.conclusion === brief.conclusion) continue;
      event.summary = brief.summary;
      event.conclusion = brief.conclusion;
      changed = true;
    }
    if (changed) await setMeta("marketBoard", JSON.stringify(board));
  } catch {
    /* keep the previous board if the cached JSON cannot be read */
  }
}

async function backfillBoardBriefs(): Promise<void> {
  const boards = await sql<{ id: string; title: string; items: LeaderboardItem[] | string }>(
    "select id, title, items from leaderboards",
  );
  for (const board of boards) {
    const items = parseItems(board.items);
    let changed = false;
    for (const item of items) {
      const brief = briefForBoardItem(board.title, item);
      if (!brief) {
        if (item.summaryZh || item.conclusionZh) {
          item.summaryZh = null;
          item.conclusionZh = null;
          changed = true;
        }
        continue;
      }
      if (item.summaryZh === brief.summary && item.conclusionZh === brief.conclusion) continue;
      item.summaryZh = brief.summary;
      item.conclusionZh = brief.conclusion;
      changed = true;
    }
    if (changed) {
      await sql("update leaderboards set items = $1::jsonb where id = $2", [JSON.stringify(items), board.id]);
    }
    await yieldToLoop();
  }
}

async function backfillOpportunityBriefs(): Promise<void> {
  const rows = await sql<{
    id: string;
    title: string;
    product: string;
    trend: string;
    idea: string;
    source_label: string;
    summary: string | null;
    conclusion: string | null;
  }>("select id, title, product, trend, idea, source_label, summary, conclusion from opportunities");
  for (const row of rows) {
    const brief = briefForOpportunity(row);
    if (!brief) continue;
    if (row.summary === brief.summary && row.conclusion === brief.conclusion) continue;
    await sql("update opportunities set summary = $1, conclusion = $2 where id = $3", [
      brief.summary,
      brief.conclusion,
      row.id,
    ]);
  }
}

function signalSummary(
  sourceId: string,
  title: string,
  excerpt: string,
  rawExcerpt: string,
  source: string,
  rank: number | null,
): string {
  if (sourceId === "sec-8k") {
    const item = rawExcerpt.match(/第\s*([0-9.]+)项：([^。\s]+)/);
    const filed = rawExcerpt.match(/提交日期：([0-9-]+)/)?.[1];
    const fromTitle = title.match(/提交重大公告：(.+)$/)?.[1]?.trim();
    const matter = item?.[2] || fromTitle || "重大事项";
    const company = title.replace(/提交重大公告：.*$/, "").trim() || "该公司";
    const when = filed ? `提交日期是${filed}` : "提交日期以公告原文为准";
    return `${company}向美国证监会提交了重大公告，事项是${matter}。${when}。`;
  }
  if (excerpt && excerpt !== title && !excerpt.startsWith(title)) {
    const sentences = excerpt.split(/(?<=[。！？])/).map((part) => part.trim()).filter(Boolean);
    if (sentences.length >= 2) return `${sentences[0]}${sentences[1]}`;
    if (sentences.length === 1) return `${sentences[0]}这条来自${source}。`;
  }
  if (!topicSentence(title) && sourceId !== "polymarket" && sourceId !== "sec-8k") return "";
  if (sourceId === "polymarket") {
    const question = title.replace(/[？?]$/, "");
    return `这条预测市场关注的问题是「${question}」。当前价格反映交易者对这个结果的最新判断。`;
  }
  if (rank) {
    return `${topicSentence(title)}该条目前排在${source}第${rank}名。`;
  }
  return `${topicSentence(title)}消息来自${source}。`;
}

function signalConclusion(input: {
  sourceId: string;
  theme: "invest" | "traffic";
  title: string;
  summary: string;
  sectors: string[];
  grade: string | null;
  rank: number | null;
  rankDelta: number | null;
  rankState: string | null;
  excerpt: string;
}): string {
  const text = `${input.title} ${input.summary} ${input.excerpt}`;
  if (input.sourceId === "sec-8k") {
    if (/经营业绩|2\.02/.test(text)) return "结论：这份公告涉及经营业绩，会直接影响盈利预期和估值。";
    if (/重大协议|1\.01|资产收购|2\.01/.test(text)) return "结论：这份公告涉及重大交易或资产变动，需要核对金额和对收入的影响。";
    if (/董事或高管|5\.02/.test(text)) return "结论：这份公告涉及董事或高管变动，重点看治理和执行是否连续。";
    if (/资产减值|2\.06|不可依赖|4\.02/.test(text)) return "结论：这份公告涉及减值或财报可靠性，属于需要优先核对的风险信号。";
    return "结论：这是一份证监会重大公告，先确认事项类型，再判断对公司披露和资金预期的影响。";
  }
  if (input.sourceId === "polymarket") {
    return "结论：预测市场价格变化反映资金对这一结果的最新判断，概率跳动本身就是信号。";
  }
  if (input.theme === "traffic") {
    if (input.rankState === "new" || (input.rankDelta ?? 0) >= 2) {
      return "结论：这条内容正在获得新增流量，适合继续观察能否形成持续热度。";
    }
    if (input.rank != null && input.rank <= 5) {
      return "结论：这条内容已进入流量前列，当前产品和注意力都值得跟踪。";
    }
    return "结论：这条内容反映当前产品或开源热度，是否值得跟进要看后续是否持续起量。";
  }
  if (input.sectors.includes("宏观利率") || /收益率|降息|加息|通胀|美联储|国债/.test(text)) {
    return "结论：利率和债券收益率正在影响风险资产定价，相关板块的资金预期需要重新核对。";
  }
  if (input.sectors.includes("能源/航运") || /原油|石油|油价|航运/.test(text)) {
    return "结论：能源或航运价格变化会传导到成本和通胀预期，相关板块资金可能跟着调整。";
  }
  if (input.sectors.includes("算力/半导体") || /芯片|半导体|算力|英伟达/.test(text)) {
    return "结论：算力和半导体链条的供需或政策变化，会直接影响相关公司的订单和估值。";
  }
  if (/融资|收购|并购|注资|亿美元|fund|acqui/i.test(text)) {
    return "结论：这笔资金或交易会改变相关公司的现金和竞争位置，需要核对规模与落地进度。";
  }
  if (input.grade === "S") {
    return "结论：这是一条需要优先处理的重大信号，先确认事实再看板块资金反应。";
  }
  return "结论：这条消息可能影响相关市场预期，先看事实是否落地，再判断资金是否跟进。";
}

function completeSentences(text: string): string {
  const cleaned = cleanBriefSource(text);
  if (!cleaned) return "";
  const parts = cleaned
    .split(/(?<=[。！？])/)
    .map((part) => part.trim())
    .filter(Boolean);
  const complete = parts.filter((part) => /[。！？]$/.test(part) && part.replace(/[。！？]$/, "").trim().length >= 8);
  if (complete.length === 0) return "";
  return complete.slice(0, 2).join("");
}

function cleanBriefSource(text: string): string {
  let value = stripHtml(text || "")
    .replace(BOILERPLATE, " ")
    .replace(/\s+/g, " ")
    .trim();
  value = value.replace(/[.…]+$/g, "").replace(/\s*(Plus|Read more)\s*$/i, "").trim();
  if (!value) return "";
  if (!/[。！？.!?]$/.test(value)) {
    const cut = Math.max(value.lastIndexOf("。"), value.lastIndexOf("！"), value.lastIndexOf("？"), value.lastIndexOf(". "));
    if (cut >= 8) value = value.slice(0, cut + 1).trim();
    else return "";
  }
  return value
    .replace(/!/g, "！")
    .replace(/\?/g, "？")
    .replace(/\.(\s|$)/g, "。$1")
    .replace(/\s+/g, " ")
    .trim();
}

function chineseOrEmpty(text: string | null | undefined): string {
  const value = (text || "").replace(/\s+/g, " ").trim();
  return value && isChineseDisplay(value) ? value : "";
}

function ensureSentence(text: string): string {
  const value = (text || "").replace(/\s+/g, " ").trim().replace(/[。！？.!?]+$/g, "");
  return value ? `${value}。` : "";
}

function firstSentence(text: string): string {
  const complete = completeSentences(text);
  if (complete) return complete.split(/(?<=[。！？])/)[0] || complete;
  return ensureSentence(text);
}

function topicSentence(title: string): string {
  const cleaned = title.replace(/\s+/g, " ").trim();
  if (!cleaned || looksTruncated(cleaned)) return "";
  if (/[。！？]$/.test(cleaned)) return cleaned;
  return `${cleaned}。`;
}

function looksTruncated(text: string): boolean {
  const value = text.replace(/\s+/g, " ").trim();
  if (!value) return true;
  if (/[和的在与及或并、,，:：\-–—]$/.test(value)) return true;
  if (/[A-Za-z]$/.test(value) && value.length > 18 && !/[。！？]$/.test(value) && !/\b[A-Z]{2,5}$/.test(value)) {
    return /(?:Pyth|Javascrip|TypeScrip|自托管和)$/.test(value);
  }
  return false;
}

function shortSubject(title: string): string {
  const cleaned = title.replace(/[。！？\s]+$/g, "").trim();
  if (cleaned && cleaned.length <= 36 && !looksTruncated(cleaned)) return cleaned;
  return "这条信号";
}

function parseSectors(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as string[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseItems(value: LeaderboardItem[] | string): LeaderboardItem[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value) as LeaderboardItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
