import type { RawItem } from "./types";

const SECTORS: { label: string; re: RegExp }[] = [
  { label: "算力/半导体", re: /\b(nvidia|semiconductor|chip|gpu|tsmc|asml|foundry|wafer|export control)\b|半导体|芯片|算力|英伟达/i },
  { label: "能源/航运", re: /\b(crude|oil|opec|natural gas|lng|tanker|shipping|freight|pipeline|refinery)\b|原油|石油|航运|天然气|油价/i },
  { label: "AI安全", re: /\b(openai|anthropic|cyberattack|data breach|model safety|ai safety|ransomware)\b|人工智能|网络安全|数据泄露/i },
  { label: "机器人", re: /\b(robot|robotics|humanoid|automation)\b|机器人|人形/i },
  { label: "生物医药", re: /\b(fda|pharma|biotech|vaccine|clinical trial|drug)\b|医药|疫苗|生物科技|药监/i },
  { label: "宏观利率", re: /\b(federal reserve|interest rate|inflation|cpi|treasury|yield|rate cut|rate hike)\b|美联储|降息|加息|通胀|国债/i },
  { label: "加密资产", re: /\b(bitcoin|ethereum|crypto|stablecoin)\b|比特币|加密货币/i },
  { label: "消费与应用", re: /\b(app store|iphone|retail|consumer|e-commerce|subscription)\b|消费|零售|应用商店/i },
];

const STOP = new Set([
  "the", "and", "for", "with", "from", "that", "this", "will", "after", "says", "said",
  "into", "over", "about", "their", "have", "has", "been", "were", "was", "are", "its",
  "news", "live", "update", "report", "market", "markets", "stock", "stocks",
]);

export function sectorsFor(text: string): string[] {
  const hits: string[] = [];
  for (const sector of SECTORS) {
    if (sector.re.test(text)) hits.push(sector.label);
    if (hits.length >= 2) break;
  }
  return hits;
}

export function entityKeys(title: string): string[] {
  const keys = new Set<string>();
  const latin = title.match(/\b[A-Z][A-Za-z0-9&.-]{2,}(?:\s+[A-Z][A-Za-z0-9&.-]{2,}){0,2}\b/g) ?? [];
  for (const raw of latin) {
    const key = raw.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (key.length >= 4 && !STOP.has(key)) keys.add(key);
  }
  const tickers = title.match(/\b[A-Z]{2,5}\b/g) ?? [];
  for (const ticker of tickers) {
    if (!STOP.has(ticker.toLowerCase())) keys.add(ticker.toLowerCase());
  }
  return [...keys].slice(0, 6);
}

export function resonanceIds(
  rows: { id: string; title: string; source_id: string | null }[],
): Set<string> {
  const buckets = new Map<string, { ids: Set<string>; sources: Set<string> }>();
  for (const row of rows) {
    const source = row.source_id || row.id;
    for (const key of entityKeys(row.title)) {
      const bucket = buckets.get(key) ?? { ids: new Set<string>(), sources: new Set<string>() };
      bucket.ids.add(row.id);
      bucket.sources.add(source);
      buckets.set(key, bucket);
    }
  }
  const marked = new Set<string>();
  for (const bucket of buckets.values()) {
    if (bucket.sources.size >= 2 && bucket.ids.size >= 2) {
      for (const id of bucket.ids) marked.add(id);
    }
  }
  return marked;
}

export function opportunityCopy(item: Pick<RawItem, "title" | "excerpt" | "sourceName" | "rank"> & {
  rankState?: string | null;
  rankDelta?: number | null;
}): { product: string; trend: string; idea: string } {
  const name = item.title;
  const rank = item.rank ? `第 ${item.rank} 名` : "榜单前列";
  const move =
    item.rankState === "new"
      ? "新上榜"
      : item.rankState === "up" && item.rankDelta
        ? `上升 ${item.rankDelta} 位`
        : item.rankState === "baseline"
          ? "首轮基线"
          : "仍在榜上";
  const text = `${item.title} ${item.excerpt}`.toLowerCase();
  let trend = "下载入口正在向少数头部产品集中，说明对应场景的需求仍在扩张。";
  let idea = "围绕这个场景做更窄的工作流工具，先服务愿意付费的重度用户。";
  if (/video|photo|camera|capcut|editor|tiktok|instagram|snapchat|剪辑|视频/.test(text)) {
    trend = "影像编辑类产品持续占据下载榜，内容生产正在从专业软件转向手机端。";
    idea = "做面向一人团队的竖屏成片模板、字幕和批量导出，而不是再做一个通用剪辑器。";
  } else if (/bank|pay|wallet|finance|invest|loan|支付|银行/.test(text)) {
    trend = "支付与理财入口的排名变化，通常领先于零售资金的风险偏好。";
    idea = "做账单归集、汇率提醒或小团队报销核对，避开重牌照的资金业务。";
  } else if (/shop|temu|amazon|store|购物|电商/.test(text)) {
    trend = "购物应用的榜单位置反映即时消费热度，也预示物流和广告预算的流向。";
    idea = "做跨境选品监控或差评归因，把公开榜单变化变成可执行的采购信号。";
  } else if (/chat|ai|claude|gpt|muse|note|写作|meta/.test(text)) {
    trend = "助手类应用上榜，说明用户愿意把日常文字和检索交给模型完成。";
    idea = "做垂直行业的提示词工作台或本地资料问答，而不是再做一个通用聊天壳。";
  } else if (/game|puzzle|rpg/.test(text)) {
    trend = "游戏冲榜更多反映投放和季节活动，需要和工具类需求分开看。";
    idea = "若要跟进，优先做攻略检索或素材工具，而不是直接复制玩法。";
  }
  return {
    product: `${name} · ${item.sourceName} ${rank} · ${move}`,
    trend,
    idea,
  };
}
