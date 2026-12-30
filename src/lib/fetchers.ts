import Parser from "rss-parser";
import { safeFetchText } from "./safe-fetch";
import { safeHttpUrl } from "./ssrf";
import { looksCollective } from "./classify";
import { extractTextMetrics, formatCount, formatTraffic, mergeMetrics } from "./metrics";
import { clip, decodeEntities, parseDate, stripHtml } from "./text";
import { chineseSecExcerpt } from "./translate";
import type { MetricBadge, RawItem, SourceRow } from "./types";

const UA =
  "Mozilla/5.0 (compatible; FlowRadar/1.0; +https://localhost) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const MAX_BYTES = 2_000_000;
const parser = new Parser({
  timeout: 12000,
  headers: { "User-Agent": UA },
  customFields: {
    item: [
      ["published", "published"],
      ["updated", "updated"],
      ["dc:date", "dcDate"],
      ["created", "created"],
    ],
  },
});

type FetchResult = { items: RawItem[]; status: string };

export async function fetchSource(source: SourceRow): Promise<FetchResult> {
  switch (source.kind) {
    case "rss":
      return { items: await fetchRss(source), status: "ok" };
    case "hn_top":
      return { items: await fetchHnList(source, "topstories"), status: "ok" };
    case "hn_best":
      return { items: await fetchHnList(source, "beststories"), status: "ok" };
    case "hn_show":
      return { items: await fetchHnShow(source), status: "ok" };
    case "github_trending":
      return { items: await fetchGithubTrending(source), status: "ok" };
    case "github_search":
      return { items: await fetchGithubSearch(source), status: "ok" };
    case "apple_chart":
      return { items: await fetchAppleChart(source), status: "ok" };
    case "google_trends":
      return { items: await fetchGoogleTrends(source), status: "ok" };
    case "google_play":
      return { items: await fetchGooglePlay(source), status: "ok" };
    case "sec_atom":
      return { items: await fetchSecFilings(source), status: "ok" };
    case "polymarket":
      return { items: await fetchPolymarket(source), status: "ok" };
    case "reddit":
      return fetchReddit(source);
    default:
      throw new Error(`未知数据源类型: ${source.kind as string}`);
  }
}

async function fetchRss(source: SourceRow): Promise<RawItem[]> {
  const xml = await fetchText(source.url, source.builtin);
  const feed = await parser.parseString(xml);
  const items: RawItem[] = [];
  for (const entry of feed.items.slice(0, 24)) {
    const url = safeHttpUrl(entry.link || entry.guid || "");
    const title = stripHtml(entry.title || "").trim();
    if (!url || !title) continue;
    if (source.id === "gnews-funding" && !looksCollective(`${title} ${entry.contentSnippet || ""}`)) {
      continue;
    }
    const excerpt = clip(stripHtml(entry.contentSnippet || entry.content || entry.summary || ""), 280);
    items.push({
      title: clip(title, 220),
      url,
      excerpt,
      publishedAt: sourcePublishedAt(entry),
      timeKind: sourcePublishedAt(entry) ? "source" : "missing",
      engagement: 0,
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      metrics: extractTextMetrics(`${title} ${excerpt}`),
    });
  }
  return items;
}

async function fetchHnList(
  source: SourceRow,
  list: "topstories" | "beststories",
): Promise<RawItem[]> {
  const ids = (await fetchJson<number[]>(
    `https://hacker-news.firebaseio.com/v0/${list}.json`,
    true,
  )).slice(0, 24);
  const stories = await mapPool(ids, 6, async (id) => {
    try {
      return await fetchJson<HnItem>(
        `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
        true,
      );
    } catch {
      return null;
    }
  });
  return stories
    .filter((story): story is HnItem => Boolean(story && story.title))
    .map((story, index) => hnToItem(story, source, index + 1));
}

async function fetchHnShow(source: SourceRow): Promise<RawItem[]> {
  const data = await fetchJson<{ hits?: AlgoliaHit[] }>(source.url, true);
  const items: RawItem[] = [];
  for (const hit of data.hits ?? []) {
    const title = stripHtml(hit.title || "").trim();
    const url =
      safeHttpUrl(hit.url) ||
      safeHttpUrl(`https://news.ycombinator.com/item?id=${hit.objectID}`);
    if (!title || !url) continue;
    const points = Number(hit.points || 0);
    const comments = Number(hit.num_comments || 0);
    items.push({
      title: clip(title.replace(/^Show HN:\s*/i, ""), 220),
      url,
      excerpt: clip(
        stripHtml(hit.story_text || "").replace(/\bShow HN\b/g, "黑客新闻新品") ||
          `黑客新闻新品 · ${points} 分 · ${comments} 评论`,
        280,
      ),
      publishedAt: parseDate(hit.created_at || null),
      timeKind: hit.created_at ? "source" : "missing",
      engagement: points + comments,
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      rank: items.length + 1,
      metrics: [
        { label: `热度 ${formatCount(points)}` },
        { label: `评论 ${formatCount(comments)}` },
      ],
    });
  }
  return items;
}

async function fetchGithubTrending(source: SourceRow): Promise<RawItem[]> {
  const html = await fetchText(source.url, true);
  const articles = html.split(/<article[\s>]/i).slice(1, 26);
  const items: RawItem[] = [];
  for (const article of articles) {
    const repo = article.match(/href="\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)"/);
    if (!repo) continue;
    const fullName = repo[1];
    if (fullName.startsWith("sponsors/") || fullName.startsWith("trending/")) continue;
    const descMatch =
      article.match(/<p[^>]*color-fg-muted[^>]*>([\s\S]*?)<\/p>/i) ||
      article.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const plain = article.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const starsToday = plain.match(/([\d,]+)\s*stars today/i);
    const built = plain.match(/([\d,]+)\s+([\d,]+)\s+Built by/i);
    const today = starsToday ? Number(starsToday[1].replace(/,/g, "")) : 0;
    const stars = built ? Number(built[1].replace(/,/g, "")) : 0;
    const metrics: MetricBadge[] = [];
    if (stars > 0) metrics.push({ label: `星标 ${formatCount(stars)}` });
    if (today > 0) metrics.push({ label: `今日 +${formatCount(today)}` });
    items.push({
      title: clip(fullName, 220),
      url: `https://github.com/${fullName}`,
      excerpt: clip(stripHtml(descMatch?.[1] || "开源今日热门仓库"), 280),
      publishedAt: null,
      timeKind: "snapshot",
      engagement: today || stars,
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      rank: items.length + 1,
      metrics: mergeMetrics(metrics),
    });
  }
  if (items.length === 0) throw new Error("未能解析 GitHub Trending 页面");
  return items;
}

async function fetchGithubSearch(source: SourceRow): Promise<RawItem[]> {
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(`created:>${since}`)}&sort=stars&order=desc&per_page=20`;
  const data = await fetchJson<{
    items?: {
      full_name: string;
      html_url: string;
      description: string | null;
      stargazers_count: number;
      created_at: string;
      pushed_at: string;
    }[];
  }>(url, true, { Accept: "application/vnd.github+json", "User-Agent": "FlowRadar/1.0" });
  return (data.items ?? []).map((repo, index) => ({
    title: clip(repo.full_name, 220),
    url: repo.html_url,
    excerpt: clip(repo.description || "近 7 日新建且星标靠前的仓库", 280),
    publishedAt: parseDate(repo.created_at || repo.pushed_at),
    timeKind: repo.created_at || repo.pushed_at ? "source" : "missing",
    engagement: repo.stargazers_count,
    sourceId: source.id,
    sourceName: source.name,
    trackHint: source.track_hint,
    rank: index + 1,
    metrics: [{ label: `星标 ${formatCount(repo.stargazers_count)}` }],
  }));
}

async function fetchAppleChart(source: SourceRow): Promise<RawItem[]> {
  const data = await fetchJson<{
    feed?: {
      results?: { name?: string; artistName?: string; url?: string }[];
    };
  }>(source.url, true);
  const items: RawItem[] = [];
  for (const [index, app] of (data.feed?.results ?? []).entries()) {
    const title = stripHtml(app.name || "").trim();
    const url = safeHttpUrl(app.url || "");
    if (!title || !url) continue;
    const rank = index + 1;
    items.push({
      title: clip(title, 220),
      url,
      excerpt: clip(app.artistName || "苹果商店官方榜单", 280),
      publishedAt: null,
      timeKind: "snapshot",
      engagement: Math.max(1, 40 - rank),
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      rank,
      metrics: [{ label: `榜第 ${rank} 名` }],
    });
  }
  if (items.length === 0) throw new Error("未能解析 App Store 榜单");
  return items;
}

async function fetchGoogleTrends(source: SourceRow): Promise<RawItem[]> {
  const xml = await fetchText(source.url, true);
  const blocks = xml.split(/<item>/i).slice(1);
  const items: RawItem[] = [];
  for (const block of blocks.slice(0, 20)) {
    const query = decodeEntities(stripHtml(tagText(block, "title")));
    const traffic = decodeEntities(stripHtml(tagText(block, "ht:approx_traffic")));
    const newsTitle = decodeEntities(stripHtml(tagText(block, "ht:news_item_title")));
    const newsUrl = safeHttpUrl(decodeEntities(tagText(block, "ht:news_item_url")));
    const link = safeHttpUrl(decodeEntities(tagText(block, "link")));
    const title = newsTitle || query;
    const url =
      newsUrl ||
      link ||
      safeHttpUrl(`https://trends.google.com/trends/explore?q=${encodeURIComponent(query)}&geo=US`);
    if (!title || !url) continue;
    const trafficLabel = formatTraffic(traffic);
    const metrics: MetricBadge[] = [];
    if (trafficLabel) metrics.push({ label: trafficLabel });
    items.push({
      title: clip(title, 220),
      url,
      excerpt: clip(query && query !== title ? `热搜词：${query}` : "谷歌热搜", 280),
      publishedAt: parseDate(tagText(block, "pubDate") || null),
      timeKind: tagText(block, "pubDate") ? "source" : "snapshot",
      engagement: trafficToNumber(traffic),
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      rank: items.length + 1,
      metrics,
    });
  }
  if (items.length === 0) throw new Error("未能解析谷歌热搜");
  return items;
}

function sourcePublishedAt(entry: {
  isoDate?: string;
  pubDate?: string;
  published?: string;
  updated?: string;
  dcDate?: string;
  created?: string;
}): Date | null {
  // Prefer the original publication fields. `updated` is only a last resort.
  const candidates = [
    entry.published,
    entry.pubDate,
    entry.isoDate,
    entry.dcDate,
    entry.created,
    entry.updated,
  ];
  for (const value of candidates) {
    const parsed = parseDate(value || null);
    if (parsed) return parsed;
  }
  return null;
}

function tagText(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match?.[1]?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim() || "";
}

function trafficToNumber(raw: string): number {
  const match = raw.trim().match(/^([\d,.]+)\s*([KMB])?\+?$/i);
  if (!match) return 0;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return 0;
  const unit = (match[2] || "").toUpperCase();
  const mult = unit === "K" ? 1_000 : unit === "M" ? 1_000_000 : unit === "B" ? 1_000_000_000 : 1;
  return Math.round(base * mult);
}

async function fetchReddit(source: SourceRow): Promise<FetchResult> {
  try {
    const data = await fetchJson<RedditListing>(source.url, true);
    const items: RawItem[] = [];
    for (const child of data.data?.children ?? []) {
      const post = child.data;
      if (!post || post.stickied) continue;
      const url =
        safeHttpUrl(post.url_overridden_by_dest || post.url) ||
        safeHttpUrl(`https://www.reddit.com${post.permalink || ""}`);
      const title = stripHtml(post.title || "").trim();
      if (!url || !title) continue;
      items.push({
        title: clip(title, 220),
        url,
        excerpt: clip(stripHtml(post.selftext || `${post.subreddit || "reddit"} · ${post.score ?? 0} 分`), 280),
        publishedAt: post.created_utc ? new Date(post.created_utc * 1000) : null,
        timeKind: post.created_utc ? "source" : "missing",
        engagement: Number(post.score || 0) + Number(post.num_comments || 0),
        sourceId: source.id,
        sourceName: source.name,
        trackHint: source.track_hint,
      });
    }
    return { items, status: "ok" };
  } catch (error) {
    const rssUrl = source.url
      .replace("/hot.json?limit=20&raw_json=1", "/.rss")
      .replace("www.reddit.com", "www.reddit.com");
    try {
      const xml = await fetchText(rssUrl, true);
      const feed = await parser.parseString(xml);
      const items: RawItem[] = [];
      for (const entry of feed.items.slice(0, 20)) {
        const url = safeHttpUrl(entry.link || "");
        const title = stripHtml(entry.title || "").trim();
        if (!url || !title) continue;
        items.push({
          title: clip(title, 220),
          url,
          excerpt: clip(stripHtml(entry.contentSnippet || entry.content || ""), 280),
          publishedAt: sourcePublishedAt(entry),
          timeKind: sourcePublishedAt(entry) ? "source" : "missing",
          engagement: 0,
          sourceId: source.id,
          sourceName: source.name,
          trackHint: source.track_hint,
        });
      }
      if (items.length === 0) throw error;
      return { items, status: "ok" };
    } catch {
      throw error;
    }
  }
}

type HnItem = {
  id: number;
  title?: string;
  url?: string;
  score?: number;
  descendants?: number;
  time?: number;
  text?: string;
};

type AlgoliaHit = {
  objectID: string;
  title?: string;
  url?: string;
  points?: number;
  num_comments?: number;
  created_at?: string;
  story_text?: string;
};

type RedditListing = {
  data?: {
    children?: {
      data?: {
        title?: string;
        url?: string;
        url_overridden_by_dest?: string;
        permalink?: string;
        selftext?: string;
        score?: number;
        num_comments?: number;
        created_utc?: number;
        stickied?: boolean;
        subreddit?: string;
      };
    }[];
  };
};

function hnToItem(story: HnItem, source: SourceRow, rank: number): RawItem {
  const url =
    safeHttpUrl(story.url) ||
    `https://news.ycombinator.com/item?id=${story.id}`;
  const score = Number(story.score || 0);
  const comments = Number(story.descendants || 0);
  return {
    title: clip(stripHtml(story.title || ""), 220),
    url,
    excerpt: clip(
      stripHtml(story.text || `黑客新闻 · ${score} 分 · ${comments} 评论`),
      280,
    ),
    publishedAt: story.time ? new Date(story.time * 1000) : null,
    timeKind: story.time ? "source" : "missing",
    engagement: score + comments,
    sourceId: source.id,
    sourceName: source.name,
    trackHint: source.track_hint,
    rank,
    metrics: [
      { label: `热度 ${formatCount(score)}` },
      { label: `评论 ${formatCount(comments)}` },
    ],
  };
}

const SEC_UA = "InvestFlowApp/1.0 (research dashboard; contact=ops@investflow.app)";

const SEC_ITEMS: Record<string, string> = {
  "1.01": "重大协议",
  "1.02": "重大协议终止",
  "2.01": "资产收购或处置",
  "2.02": "经营业绩",
  "2.05": "重组计划",
  "2.06": "资产减值",
  "4.01": "审计师变更",
  "4.02": "财报不可依赖",
  "5.02": "董事或高管变动",
  "7.01": "公平披露",
  "8.01": "其他重大事项",
};

async function fetchGooglePlay(source: SourceRow): Promise<RawItem[]> {
  const html = await safeFetchText(source.url, {
    checkPublic: true,
    maxBytes: 4_000_000,
    timeoutMs: 15000,
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; InvestFlowApp/1.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      Accept: "text/html",
    },
  });
  const items: RawItem[] = [];
  const seen = new Set<string>();
  const pattern = /href="\/store\/apps\/details\?id=([^"]+)"[\s\S]{0,900}?<div title="([^"]+)">/g;
  for (const match of html.matchAll(pattern)) {
    const appId = match[1];
    const title = stripHtml(match[2] || "").trim();
    if (!appId || !title || seen.has(appId)) continue;
    seen.add(appId);
    const rank = items.length + 1;
    items.push({
      title: clip(title, 220),
      url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(appId)}`,
      excerpt: "谷歌应用官方榜单",
      publishedAt: null,
      timeKind: "snapshot",
      engagement: Math.max(1, 40 - rank),
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      rank,
      metrics: [{ label: `榜第 ${rank} 名` }],
    });
    if (items.length >= 20) break;
  }
  if (items.length === 0) throw new Error("未能解析 Google Play 榜单");
  return items;
}

async function fetchSecFilings(source: SourceRow): Promise<RawItem[]> {
  const xml = await safeFetchText(source.url, {
    checkPublic: true,
    timeoutMs: 15000,
    headers: {
      "User-Agent": SEC_UA,
      Accept: "application/atom+xml, application/xml, text/xml",
    },
  });
  const entries = xml.split(/<entry>/i).slice(1);
  const items: RawItem[] = [];
  for (const entry of entries) {
    const rawTitle = decodeEntities(stripHtml(tagText(entry, "title")));
    const company = rawTitle.replace(/^8-K\s*-\s*/i, "").replace(/\s*\(\d+\)\s*\(Filer\)\s*$/i, "").trim();
    const summary = stripHtml(decodeEntities(tagText(entry, "summary")));
    const codes = [...summary.matchAll(/Item\s+(\d+\.\d+)/gi)].map((match) => match[1]);
    const material = codes.filter((code) => SEC_ITEMS[code]);
    if (material.length === 0) continue;
    const link =
      safeHttpUrl(entry.match(/<link[^>]*href="([^"]+)"/i)?.[1] || "") ||
      safeHttpUrl(tagText(entry, "id"));
    if (!company || !link) continue;
    const labels = material.map((code) => SEC_ITEMS[code]).join("、");
    const updated = tagText(entry, "updated") || tagText(entry, "published");
    items.push({
      title: clip(`${company} 提交重大公告：${labels}`, 220),
      url: link,
      excerpt: clip(chineseSecExcerpt(summary, company), 280),
      publishedAt: parseDate(updated || null),
      timeKind: updated ? "source" : "missing",
      engagement: material.includes("2.02") || material.includes("1.01") ? 80 : 40,
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      metrics: [{ label: "重大公告" }, { label: labels.split("、")[0] || "公告" }],
    });
  }
  if (items.length === 0) throw new Error("未能解析 SEC 8-K 公告");
  return items;
}

async function fetchPolymarket(source: SourceRow): Promise<RawItem[]> {
  const data = await fetchJson<
    {
      question?: string;
      slug?: string;
      volume24hr?: number;
      outcomePrices?: string | string[];
      outcomes?: string | string[];
      createdAt?: string;
      updatedAt?: string;
    }[]
  >(source.url, true);
  const items: RawItem[] = [];
  for (const market of data) {
    const question = stripHtml(market.question || "").trim();
    const slug = (market.slug || "").trim();
    if (!question || !slug) continue;
    if (/\b(nfl|nba|mlb|nhl|epl|ufc|vs\.|win on 20\d{2})\b/i.test(question) || /^(nfl|nba|mlb|nhl|epl)-/i.test(slug)) {
      continue;
    }
    const prices = parseJsonList(market.outcomePrices).map((value) => Number(value));
    const outcomes = parseJsonList(market.outcomes);
    const yes = Number.isFinite(prices[0]) ? prices[0] : null;
    const volume = Number(market.volume24hr || 0);
    const metrics: MetricBadge[] = [];
    if (yes != null) metrics.push({ label: `隐含概率 ${Math.round(yes * 100)}%` });
    if (volume > 0) metrics.push({ label: `24小时 ${formatUsd(volume)}` });
    const created = market.createdAt || null;
    items.push({
      title: clip(question, 220),
      url: `https://polymarket.com/event/${encodeURIComponent(slug)}`,
      excerpt: clip(
        `是 ${yes != null ? `${Math.round(yes * 100)}%` : ""} · 24小时成交 ${formatUsd(volume)}`,
        280,
      ),
      publishedAt: parseDate(created),
      timeKind: created ? "source" : "missing",
      engagement: Math.round(volume),
      sourceId: source.id,
      sourceName: source.name,
      trackHint: source.track_hint,
      metrics,
    });
  }
  if (items.length === 0) throw new Error("未能解析 Polymarket 市场");
  return items;
}

function parseJsonList(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function formatUsd(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}百万美元`;
  if (value >= 10_000) return `${Math.round(value / 10_000)}万美元`;
  return `${Math.round(value)}美元`;
}

async function fetchText(url: string, builtin: boolean): Promise<string> {
  return safeFetchText(url, {
    checkPublic: !builtin,
    maxBytes: MAX_BYTES,
    headers: {
      "User-Agent": UA,
      Accept: "application/rss+xml, application/atom+xml, application/json, text/html, text/xml, */*",
    },
  });
}

async function fetchJson<T>(
  url: string,
  builtin: boolean,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const text = await fetchTextWithHeaders(url, builtin, extraHeaders);
  return JSON.parse(text) as T;
}

async function fetchTextWithHeaders(
  url: string,
  builtin: boolean,
  extraHeaders?: Record<string, string>,
): Promise<string> {
  return safeFetchText(url, {
    checkPublic: !builtin,
    maxBytes: MAX_BYTES,
    headers: {
      "User-Agent": extraHeaders?.["User-Agent"] || UA,
      Accept: "application/json, text/plain, */*",
      ...extraHeaders,
    },
  });
}

async function mapPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let index = 0;
  async function run() {
    while (index < items.length) {
      const current = index++;
      out[current] = await worker(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return out;
}
