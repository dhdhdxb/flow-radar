import type { MetricBadge } from "./types";

const MONEY_RE =
  /(?:US)?\$\s?\d[\d,]*(?:\.\d+)?\s*(?:trillion|billion|million|thousand|bn|mn|[kmb])?\b|€\s?\d[\d,]*(?:\.\d+)?\s*(?:billion|million|thousand)?|£\s?\d[\d,]*(?:\.\d+)?\s*(?:billion|million|thousand)?|\d[\d,]*(?:\.\d+)?\s*(?:亿美元|万美元|亿元|万元)/gi;

const PERCENT_RE = /[+-]?\d+(?:\.\d+)?\s*%/g;

export function extractTextMetrics(text: string): MetricBadge[] {
  const badges: MetricBadge[] = [];
  const money = text.match(MONEY_RE);
  if (money?.[0]) badges.push({ label: normalizeMoney(money[0]) });
  const percent = text.match(PERCENT_RE);
  if (percent?.[0]) badges.push({ label: percent[0].replace(/\s+/g, "") });
  return badges.slice(0, 2);
}

export function mergeMetrics(...groups: Array<MetricBadge[] | undefined>): MetricBadge[] {
  const seen = new Set<string>();
  const out: MetricBadge[] = [];
  for (const group of groups) {
    for (const item of group ?? []) {
      const label = item.label.trim();
      if (!label || seen.has(label)) continue;
      seen.add(label);
      out.push({ label });
      if (out.length >= 2) return out;
    }
  }
  return out;
}

export function formatTraffic(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const match = text.match(/^([\d,.]+)\s*([KMB])?\+?$/i);
  if (!match) return `搜索量 ${text}`;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return `搜索量 ${text}`;
  const unit = (match[2] || "").toUpperCase();
  const mult = unit === "K" ? 1_000 : unit === "M" ? 1_000_000 : unit === "B" ? 1_000_000_000 : 1;
  const value = base * mult;
  const plus = text.includes("+") ? "+" : "";
  if (value >= 10_000) {
    const wan = value / 10_000;
    const shown = Number.isInteger(wan) ? String(wan) : wan.toFixed(1).replace(/\.0$/, "");
    return `搜索量 ${shown}万${plus}`;
  }
  return `搜索量 ${Math.round(value)}${plus}`;
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export function chineseMoney(raw: string): string {
  const text = raw.replace(/,/g, "").replace(/\s+/g, " ").trim();
  const match = text.match(/^(?:US)?\$\s*([\d.]+)\s*(trillion|billion|million|thousand|tn|bn|mn|[kmbt])?$/i);
  if (!match) return raw.replace(/\s+/g, " ").trim();
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return raw.replace(/\s+/g, " ").trim();
  const unit = (match[2] || "").toLowerCase();
  const dollars =
    unit === "trillion" || unit === "tn" || unit === "t"
      ? amount * 1_000_000_000_000
      : unit === "billion" || unit === "bn" || unit === "b"
        ? amount * 1_000_000_000
        : unit === "million" || unit === "mn" || unit === "m"
          ? amount * 1_000_000
          : unit === "thousand" || unit === "k"
            ? amount * 1_000
            : amount;
  if (dollars >= 100_000_000) {
    const yi = dollars / 100_000_000;
    const shown = Number.isInteger(yi) ? String(yi) : yi.toFixed(2).replace(/\.?0+$/, "");
    return `${shown}亿美元`;
  }
  if (dollars >= 10_000) {
    const wan = dollars / 10_000;
    const shown = Number.isInteger(wan) ? String(wan) : wan.toFixed(1).replace(/\.0$/, "");
    return `${shown}万美元`;
  }
  return `${Math.round(dollars)}美元`;
}

function normalizeMoney(raw: string): string {
  return chineseMoney(raw);
}

export function credibilityFor(sourceId: string | null | undefined): string {
  const id = sourceId || "";
  if (
    id.startsWith("apple-") ||
    id.startsWith("gtrends-") ||
    id.startsWith("play-") ||
    id === "github-trending"
  ) {
    return "官方榜单";
  }
  if (id === "sec-8k") return "监管原文";
  if (id === "polymarket") return "真金市场";
  if (
    id.startsWith("cnbc-") ||
    id.startsWith("marketwatch") ||
    id.startsWith("yahoo-") ||
    id.startsWith("bloomberg-") ||
    id.startsWith("ft-") ||
    id.startsWith("economist-") ||
    id === "nyt-business" ||
    id === "bbc-business" ||
    id === "gnews-funding" ||
    id === "crunchbase"
  ) {
    return "权威财经";
  }
  if (
    id.startsWith("hn-") ||
    id.startsWith("github-") ||
    id === "lobsters" ||
    id === "producthunt"
  ) {
    return "一手开源";
  }
  return "主流媒体";
}
