import type { RawItem, Theme } from "./types";

const NOISE_RE =
  /\b(nfl|nba|mlb|nhl|premier league|la liga|serie a|world cup|olympics?|touchdown|playoffs?|quarterback|super bowl|box office|red carpet|celebrity|kardashian|gossip|bachelor(?:ette)?|horoscope|zodiac|recipe|cookbook|skincare|dating tips|weather forecast|rainfall|lottery)\b|星座|菜谱|天气预报|娱乐八卦/i;

const SPORTS_NAME_RE =
  /\b(seahawks|lakers|yankees|cowboys|patriots|warriors|celtics|manchester united|real madrid|barcelona fc)\b/i;

const OPINION_RE =
  /^(opinion|commentary|editorial|op-ed|oped|review|podcast|newsletter)\b|\b(analysts?[’']?\s*views?|why i\b|why i'd|why i would|why i think|why i believe|i think|i'll|i will|my take|ask hn|personal story|here's why|here is why|continue to buy)\b|我为什么认为|为什么我|分析师观点|观点[:：]|评论[:：]/i;

const LOCAL_RE =
  /\b(city council|town council|county council|school board|parish council|local residents|neighbourhood|neighborhood association)\b|市议会|镇议会/i;

const HIGH_IMPACT_RE =
  /\b(federal reserve|central bank|interest rates?|rate cut|rate hike|inflation|cpi|gdp|treasury|bond yields?|recession|tariffs?|sanctions?|embargo|invasion|missile|airstrikes?|ceasefire|troops|nuclear|geopolitic|earnings|layoff|layoffs|bankrupt(?:cy)?|default|merger|ipo|funding round|series [a-f]|seed round|raises?\s+\$|raised\s+\$|valuation|venture capital|oil prices?|opec|crude|natural gas|shipping|supply[- ]chain|semiconductor|chip export|antitrust|regulator|regulation|securities and exchange|nasdaq|s&p|dow jones|stock market|shares? (?:jump|surge|fall|plunge|soar)|listed company|outage|cyberattack|data breach)\b|\b(?:acquir(?:e|es|ed|ing)|acquisition)\b.{0,48}(?:\$|billion|million|stake|company|group|corp)|央行|降息|加息|通胀|制裁|战争|导弹|财报|裁员|收购|并购|融资|上市|原油|供应链|监管/i;

const MARKET_RE =
  /\b(stocks?|shares|markets?|investors?|equities|fed|ecb|boj|imf|world bank|opec|bitcoin|ethereum|commodity|commodities|bank|banks|hedge fund|private equity|ipo|earnings|revenue|profit)\b|股市|美联储|基金|融资|财报/i;

const TECH_TRAFFIC_RE =
  /\b(app|apps|iphone|android|ios|github|open[ -]?source|openai|chatgpt|claude|gemini|nvidia|apple|google|microsoft|amazon|meta|tesla|startup|saas|software|developer|chip|semiconductor|ai\b|llm|robot|crypto|bitcoin|product hunt|hacker news)\b|开源|芯片|人工智能|创业/i;

const TRAFFIC_SOURCES = new Set([
  "apple-top-free",
  "apple-top-paid",
  "apple-jp-free",
  "apple-jp-paid",
  "apple-sg-free",
  "apple-sg-paid",
  "play-top-free",
  "gtrends-us",
  "github-trending",
  "github-search",
  "hn-top",
  "hn-best",
  "hn-show",
  "producthunt",
  "lobsters",
  "bbc-tech",
  "nyt-tech",
  "ars",
  "wired",
  "verge",
  "tc-startups",
]);

const OFFICIAL_BOARDS = new Set([
  "apple-top-free",
  "apple-top-paid",
  "apple-jp-free",
  "apple-jp-paid",
  "apple-sg-free",
  "apple-sg-paid",
  "play-top-free",
  "github-trending",
  "github-search",
  "hn-top",
  "hn-best",
  "hn-show",
  "producthunt",
]);

export function admitItem(item: Pick<RawItem, "title" | "excerpt" | "sourceId">): {
  ok: boolean;
  theme: Theme;
} {
  const text = `${item.title} ${item.excerpt}`.trim();
  const title = item.title.trim();
  if (!title) return { ok: false, theme: "invest" };

  if (item.sourceId === "sec-8k") return { ok: true, theme: "invest" };
  if (item.sourceId === "polymarket") {
    if (NOISE_RE.test(text) || SPORTS_NAME_RE.test(text) || /\b(vs\.?|nfl|nba|mlb|nhl|epl|ufc)\b/i.test(text)) {
      return { ok: false, theme: "invest" };
    }
    return { ok: true, theme: "invest" };
  }

  if (OPINION_RE.test(title) || OPINION_RE.test(text)) {
    return { ok: false, theme: "invest" };
  }

  const noisy = NOISE_RE.test(text) || SPORTS_NAME_RE.test(text);
  const highImpact = HIGH_IMPACT_RE.test(text) || MARKET_RE.test(text);
  const tech = TECH_TRAFFIC_RE.test(text);

  if (item.sourceId === "gtrends-us") {
    if (noisy && !highImpact && !tech) return { ok: false, theme: "traffic" };
    if (!highImpact && !tech) return { ok: false, theme: "traffic" };
    return { ok: true, theme: highImpact && !tech ? "invest" : "traffic" };
  }

  if (OFFICIAL_BOARDS.has(item.sourceId)) {
    if (noisy && !tech && !highImpact) return { ok: false, theme: "traffic" };
    return { ok: true, theme: "traffic" };
  }

  if ((noisy || LOCAL_RE.test(text)) && !highImpact) return { ok: false, theme: "invest" };

  if (TRAFFIC_SOURCES.has(item.sourceId)) {
    if (highImpact && MARKET_RE.test(text) && !tech) return { ok: true, theme: "invest" };
    if (tech || highImpact) return { ok: true, theme: highImpact && MARKET_RE.test(text) ? "invest" : "traffic" };
    return { ok: false, theme: "traffic" };
  }

  if (!HIGH_IMPACT_RE.test(text)) return { ok: false, theme: "invest" };
  return { ok: true, theme: "invest" };
}

export function isOfficialBoard(sourceId: string): boolean {
  return (
    sourceId === "apple-top-free" ||
    sourceId === "apple-top-paid" ||
    sourceId === "gtrends-us" ||
    sourceId === "github-trending" ||
    sourceId === "hn-top"
  );
}
