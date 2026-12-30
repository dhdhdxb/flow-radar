import type { RawItem, Severity, Track, TrackHint } from "./types";

const BREAKING_RE =
  /\b(war|invasion|missile|airstrikes?|strikes?|killed|death toll|earthquake|hurricane|typhoon|outage|bankrupt(?:cy)?|scandal|sanction|coup|explosion|ceasefire|nuclear|recession|default|hack(?:ed|ing)?|breach|layoff|shutdown|crisis|attack|conflict|troops|hostage|outbreak|evacuat|martial law|blackout)\b|战争|冲突|爆炸|制裁|破产|宕机|裁员|袭击|地震|疫情/i;

const CRISIS_RE =
  /\b(war|invasion|missile|airstrikes?|strikes?|killed|death toll|earthquake|nuclear|explosion|coup|hostage|outage|bankrupt(?:cy)?|blackout|martial law)\b|战争|爆炸|宕机|破产/i;

const COLLECTIVE_RE =
  /\b(funding round|series [a-f]|seed round|valuation|acquir(?:e|es|ed|ing)|acquisition|merger|ipo|venture capital|backed by|led by|term sheet|startup funding)\b|\braises?\b.{0,18}(\$|usd|€|£|\d)|\braised\b.{0,18}(\$|usd|€|£|\d)|融资|收购|并购|估值|领投/i;

export function looksCollective(text: string): boolean {
  return COLLECTIVE_RE.test(text);
}

const INDIVIDUAL_RE =
  /\b(product hunt|show hn|indie hackers?|side project|subscription|pricing|mrr|paying customers|chrome extension|waitlist|lifetime deal|now available)\b|独立开发|付费|订阅/i;

const SOCIAL_RE =
  /\b(trending|viral|hacker news|reddit|thread|github|open[ -]?source|stars?)\b|爆火|热议|开源/i;

const WATCH_BOOST_RE_CACHE = new Map<string, RegExp>();

function keywordRegex(keyword: string): RegExp {
  const cached = WATCH_BOOST_RE_CACHE.get(keyword);
  if (cached) return cached;
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(escaped, "i");
  WATCH_BOOST_RE_CACHE.set(keyword, re);
  return re;
}

function scoreTrack(text: string, hint: TrackHint): Record<Track, number> {
  const scores: Record<Track, number> = {
    breaking: 0,
    collective_money: 0,
    individual_money: 0,
    social_viral: 0,
  };
  if (BREAKING_RE.test(text)) scores.breaking += 4;
  if (CRISIS_RE.test(text)) scores.breaking += 2;
  if (COLLECTIVE_RE.test(text)) scores.collective_money += 4;
  if (INDIVIDUAL_RE.test(text)) scores.individual_money += 4;
  if (SOCIAL_RE.test(text)) scores.social_viral += 2;
  if (hint !== "mixed") scores[hint] += 3;
  return scores;
}

function pickTrack(scores: Record<Track, number>, hint: TrackHint): Track {
  const entries = Object.entries(scores) as [Track, number][];
  entries.sort((a, b) => b[1] - a[1]);
  if (entries[0][1] === 0) {
    return hint === "mixed" ? "social_viral" : hint;
  }
  return entries[0][0];
}

function hoursAgo(date: Date | null): number {
  if (!date) return 18;
  return Math.max(0, (Date.now() - date.getTime()) / 36e5);
}

export function classifyItem(
  item: RawItem,
  keywords: string[],
): {
  track: Track;
  severity: Severity;
  angle: string;
  heatScore: number;
} {
  const text = `${item.title} ${item.excerpt}`;
  const track = pickTrack(scoreTrack(text, item.trackHint), item.trackHint);
  const age = hoursAgo(item.publishedAt);
  let heat = 28;
  heat += Math.max(0, 30 - age * 1.4);
  heat += Math.min(28, Math.log10(item.engagement + 1) * 12);
  if (BREAKING_RE.test(text)) heat += 10;
  if (COLLECTIVE_RE.test(text) || INDIVIDUAL_RE.test(text)) heat += 6;
  for (const keyword of keywords) {
    if (keyword && keywordRegex(keyword).test(text)) heat += 8;
  }
  const heatScore = Math.max(1, Math.min(100, Math.round(heat)));

  let severity: Severity = "normal";
  if (track === "breaking" && CRISIS_RE.test(text)) {
    severity = "high_alert";
  } else if (
    heatScore >= 68 ||
    item.engagement >= 180 ||
    (track === "social_viral" && item.engagement >= 80)
  ) {
    severity = "high_heat";
  }

  return { track, severity, angle: angleFor(track, text), heatScore };
}

function angleFor(track: Track, text: string): string {
  if (track === "breaking") {
    if (/\b(war|invasion|missile|troops|ceasefire|sanction|coup)\b|战争|制裁/i.test(text)) {
      return "地缘风险";
    }
    if (/\b(outage|hack|breach|blackout|ransomware)\b|宕机|泄露/i.test(text)) {
      return "系统风险";
    }
    if (/\b(bank|market|recession|fed|inflation|default|oil)\b|通胀|衰退|原油/i.test(text)) {
      return "宏观冲击";
    }
    if (/\b(layoff|bankrupt|scandal|sec|lawsuit)\b|裁员|丑闻|诉讼/i.test(text)) {
      return "公司爆雷";
    }
    return "风险观察";
  }
  if (track === "collective_money") {
    if (/\b(acquir|acquisition|merger)\b|收购|并购/i.test(text)) return "并购信号";
    if (COLLECTIVE_RE.test(text)) return "资本加码";
    if (/\b(policy|subsidy|grant|chips act|stimulus)\b|补贴|专项资金/i.test(text)) {
      return "政策资金";
    }
    return "关注方向";
  }
  if (track === "individual_money") {
    if (/\b(pric|subscription|paid|mrr|revenue)\b|付费|订阅/i.test(text)) return "付费意愿";
    if (/\b(launch|product hunt|show hn|released)\b|上线/i.test(text)) return "创业切入点";
    return "产品机会";
  }
  if (/\b(github|open[ -]?source|repo|stars?)\b|开源/i.test(text)) return "开源热度";
  return "注意力风向";
}
