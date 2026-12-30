const S_RE =
  /\b(war|invasion|missile|airstrikes?|strikes?|attacks? on|nuclear|coup|martial law|ceasefire|hostage|sanction(?:s|ed)?|troops|geopolitical|black swan|circuit breaker|trading halt|bankrupt(?:cy)?|insolven(?:t|cy)|default(?:ed)?|bank failure|fraud|delist(?:ed|ing)?|emergency (?:rate|meeting)|federal reserve|fomc|rate hike|rate cut|interest rates?|ecb|pboc|bank of japan)\b|战争|入侵|导弹|空袭|核武|政变|戒严|停火|制裁|地缘|熔断|停牌|破产|违约|暴雷|造假|退市|美联储|加息|降息|议息|紧急会议/i;

const BROAD_KEYWORDS = new Set([
  "ai",
  "funding",
  "launch",
  "open source",
  "acquisition",
  "layoff",
  "outage",
]);

export function gradeFor(
  theme: string,
  text: string,
  keywords: string[],
  sourceId?: string | null,
): "S" | "A" | null {
  if (theme !== "invest") return null;
  if (S_RE.test(text)) return "S";
  if (sourceId === "sec-8k" && /\b(bankrupt|delist|fraud|restatement|going concern|default)\b|破产|退市|造假|无法持续经营/i.test(text)) {
    return "S";
  }
  for (const keyword of keywords) {
    const trimmed = keyword.trim();
    if (!trimmed || BROAD_KEYWORDS.has(trimmed.toLowerCase())) continue;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = /^[\x00-\x7f]+$/.test(trimmed) ? `\\b${escaped}\\b` : escaped;
    if (new RegExp(pattern, "i").test(text)) return "S";
  }
  return "A";
}
