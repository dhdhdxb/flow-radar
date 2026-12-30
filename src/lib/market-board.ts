import { getMeta, setMeta } from "./settings";
import { safeFetchText } from "./safe-fetch";
import { briefForEvent, isCompleteBrief, isOneSentenceConclusion } from "./brief";
import { isChineseDisplay, needsChinese, translateTexts } from "./translate";
import type { CalendarEvent, PulseQuote } from "./types";

const ETFS: { id: string; label: string; symbol: string }[] = [
  { id: "spy", label: "标普基金", symbol: "SPY" },
  { id: "qqq", label: "纳指基金", symbol: "QQQ" },
  { id: "xle", label: "能源基金", symbol: "XLE" },
  { id: "smh", label: "半导体基金", symbol: "SMH" },
  { id: "gld", label: "黄金基金", symbol: "GLD" },
  { id: "ibit", label: "比特币基金", symbol: "IBIT" },
];

const EVENT_ZH: Record<string, string> = {
  "FOMC Meeting Minutes": "美联储会议纪要",
  "FOMC Statement": "美联储利率决议",
  "Federal Funds Rate": "联邦基金利率",
  "CPI m/m": "美国居民消费价格月率",
  "CPI y/y": "美国居民消费价格年率",
  "Core CPI m/m": "美国核心居民消费价格月率",
  "Non-Farm Employment Change": "非农就业",
  "Unemployment Rate": "失业率",
  "GDP q/q": "国内生产总值季率",
  "PPI m/m": "生产者价格月率",
  "Retail Sales m/m": "零售销售月率",
  "President Trump Speaks": "特朗普讲话",
};

export type MarketBoard = {
  etfs: PulseQuote[];
  macro: CalendarEvent[];
  earnings: CalendarEvent[];
  etfNote: string | null;
  macroNote: string | null;
  earningsNote: string | null;
  fetchedAt: string | null;
};

export async function refreshMarketBoard(options: { earnings?: boolean } = {}): Promise<void> {
  const previous = await readBoard();
  const etfs: PulseQuote[] = [];
  for (const item of ETFS) {
    try {
      const quote = await fetchEtf(item);
      if (quote) etfs.push(quote);
    } catch {
      /* omit a missing quote rather than inventing a move */
    }
  }

  let macro: CalendarEvent[] = [];
  let macroNote: string | null = null;
  try {
    macro = await fetchMacro();
    if (macro.length === 0 && previous.macro.length > 0) {
      macro = previous.macro;
      macroNote = previous.macroNote;
    } else if (macro.length === 0) {
      macroNote = "本周暂无已公布的重大宏观日程。";
    }
  } catch {
    if (previous.macro.length > 0) {
      macro = previous.macro;
      macroNote = previous.macroNote;
    } else {
      macroNote = "宏观日历暂时取不到，稍后再试。";
    }
  }

  let earnings: CalendarEvent[] = [];
  let earningsNote: string | null = null;
  const earningsFresh =
    previous.fetchedAt && Date.now() - new Date(previous.fetchedAt).getTime() < 6 * 60 * 60_000;
  if (earningsFresh && previous.earnings.length > 0) {
    earnings = previous.earnings;
  } else if (options.earnings === false) {
    earnings = previous.earnings;
    earningsNote = previous.earningsNote;
  } else {
    try {
      earnings = await fetchEarnings();
      if (earnings.length === 0) earningsNote = "近几日没有取到较大市值的财报日期。";
    } catch {
      earningsNote = "财报日历暂时取不到，稍后再试。";
    }
  }

  await translateEvents(macro);
  await translateEvents(earnings);
  for (const event of macro) {
    const brief = briefForEvent("macro", event);
    event.summary = brief?.summary ?? null;
    event.conclusion = brief?.conclusion ?? null;
  }
  for (const event of earnings) {
    const brief = briefForEvent("earnings", event);
    event.summary = brief?.summary ?? null;
    event.conclusion = brief?.conclusion ?? null;
  }

  const board: MarketBoard = {
    etfs,
    macro,
    earnings,
    etfNote: etfs.length === 0 ? "板块行情暂时取不到，没有用估算涨跌代替。" : null,
    macroNote,
    earningsNote,
    fetchedAt: new Date().toISOString(),
  };
  await setMeta("marketBoard", JSON.stringify(board));
}

export async function loadMarketBoard(): Promise<MarketBoard> {
  const board = await readBoard();
  if (!board.fetchedAt || Date.now() - new Date(board.fetchedAt).getTime() > 6 * 60 * 60_000) {
    return {
      etfs: [],
      macro: [],
      earnings: [],
      etfNote: "板块行情暂时取不到，没有用估算涨跌代替。",
      macroNote: "宏观日历暂时取不到，稍后再试。",
      earningsNote: "财报日历暂时取不到，稍后再试。",
      fetchedAt: null,
    };
  }
  const ready = (event: CalendarEvent) =>
    isChineseDisplay(event.title) &&
    isCompleteBrief(event.summary) &&
    isOneSentenceConclusion(event.conclusion);
  const earnings = board.earnings
    .filter(ready)
    .map((event) => ({
      ...event,
      detail: event.detail.replace(/市值\s*([\d.]+)\s*([MBT])\b/i, (_, num: string, unit: string) => {
        const label = unit.toUpperCase() === "T" ? "万亿" : unit.toUpperCase() === "B" ? "十亿" : "百万";
        return `市值 ${num}${label}美元`;
      }),
    }));
  return {
    ...board,
    macro: board.macro.filter(ready),
    earnings,
  };
}

async function translateEvents(events: CalendarEvent[]): Promise<void> {
  const pending = events.filter(
    (event) =>
      needsChinese(event.title) ||
      !isChineseDisplay(event.title) ||
      /[A-Za-z].*公司[（(]/.test(event.title) ||
      /^公司「[^」]*[A-Za-z]/.test(event.title),
  );
  if (pending.length === 0) return;
  const parsed = pending.map((event) => {
    const raw = event.title.replace(/^(名称|公司|应用)「/, "").replace(/」/g, "").trim();
    const match = raw.match(/^(.*?)[（(]([A-Z.]{1,6})[）)]$/);
    let name = (match?.[1] || raw).trim();
    if (/[A-Za-z]/.test(name) && name.endsWith("公司") && !/[\u4e00-\u9fff]/.test(name.slice(0, -2))) {
      name = name.slice(0, -2).trim();
    }
    return { name: name || raw, ticker: match?.[2] || "" };
  });
  const translated = await translateTexts(parsed.map((item) => item.name));
  pending.forEach((event, index) => {
    const zh = (translated[index] || "").replace(/^(名称|公司|应用)「/, "").replace(/」$/, "");
    const ticker = parsed[index].ticker ? `（${parsed[index].ticker}）` : "";
    if (zh && /[\u4e00-\u9fff]{2,}/.test(zh) && isChineseDisplay(zh)) event.title = `${zh}${ticker}`;
    else event.title = `公司「${parsed[index].name}」${ticker}`;
  });
}

function countryName(code: string | undefined): string {
  if (code === "USD") return "美国";
  if (code === "CNY") return "中国";
  if (code === "EUR") return "欧元区";
  return "其他";
}

async function readBoard(): Promise<MarketBoard> {
  const raw = await getMeta("marketBoard");
  if (!raw) {
    return {
      etfs: [],
      macro: [],
      earnings: [],
      etfNote: null,
      macroNote: null,
      earningsNote: null,
      fetchedAt: null,
    };
  }
  try {
    const parsed = JSON.parse(raw) as MarketBoard;
    return {
      etfs: Array.isArray(parsed.etfs) ? parsed.etfs.slice(0, 6) : [],
      macro: Array.isArray(parsed.macro) ? parsed.macro.slice(0, 8) : [],
      earnings: Array.isArray(parsed.earnings) ? parsed.earnings.slice(0, 8) : [],
      etfNote: parsed.etfNote ?? null,
      macroNote: parsed.macroNote ?? null,
      earningsNote: parsed.earningsNote ?? null,
      fetchedAt: parsed.fetchedAt ?? null,
    };
  } catch {
    return {
      etfs: [],
      macro: [],
      earnings: [],
      etfNote: null,
      macroNote: null,
      earningsNote: null,
      fetchedAt: null,
    };
  }
}

async function fetchEtf(item: { id: string; label: string; symbol: string }): Promise<PulseQuote | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.symbol)}?interval=1d&range=1d`;
  const text = await safeFetchText(url, {
    checkPublic: true,
    timeoutMs: 10000,
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; InvestFlowApp/1.0)",
      Accept: "application/json",
    },
  });
  const data = JSON.parse(text) as {
    chart?: {
      result?: {
        meta?: {
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          previousClose?: number;
          regularMarketTime?: number;
        };
      }[];
    };
  };
  const meta = data.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  const prev = Number(meta?.chartPreviousClose ?? meta?.previousClose);
  if (!Number.isFinite(price) || price <= 0) return null;
  const changePct = Number.isFinite(prev) && prev > 0 ? ((price - prev) / prev) * 100 : null;
  const direction = changePct == null || Math.abs(changePct) < 0.005 ? "flat" : changePct > 0 ? "up" : "down";
  return {
    id: item.id,
    label: item.label,
    price: price.toFixed(2),
    change: changePct == null ? "—" : `${changePct > 0 ? "+" : ""}${changePct.toFixed(2)}%`,
    direction,
    quotedAt:
      meta?.regularMarketTime && Number.isFinite(meta.regularMarketTime)
        ? new Date(meta.regularMarketTime * 1000).toISOString()
        : null,
  };
}

async function fetchMacro(): Promise<CalendarEvent[]> {
  const text = await safeFetchText("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
    checkPublic: true,
    timeoutMs: 12000,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; InvestFlowApp/1.0)", Accept: "application/json" },
  });
  const rows = JSON.parse(text) as {
    title?: string;
    country?: string;
    date?: string;
    impact?: string;
  }[];
  const now = Date.now() - 6 * 60 * 60_000;
  const events = (Array.isArray(rows) ? rows : [])
    .filter((row) => row.impact === "High" || row.impact === "Medium")
    .filter((row) => row.country === "USD" || row.country === "CNY" || row.country === "EUR")
    .map((row) => {
      const at = row.date ? new Date(row.date) : null;
      return {
        id: `${row.country}-${row.title}-${row.date}`,
        title: EVENT_ZH[row.title || ""] || row.title || "宏观事件",
        when: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
        detail: `${countryName(row.country)} · ${row.impact === "High" ? "高影响" : "中影响"}`,
      };
    })
    .filter((row) => row.when && new Date(row.when).getTime() >= now)
    .sort((a, b) => String(a.when).localeCompare(String(b.when)))
    .slice(0, 8);

  try {
    const fomc = await fetchFomc();
    for (const item of fomc) {
      if (!events.some((event) => event.when?.slice(0, 10) === item.when?.slice(0, 10) && event.title.includes("美联储"))) {
        events.push(item);
      }
    }
  } catch {
    /* Fed page is a supplement; the weekly calendar can stand alone */
  }
  return events.sort((a, b) => String(a.when).localeCompare(String(b.when))).slice(0, 8);
}

async function fetchFomc(): Promise<CalendarEvent[]> {
  const html = await safeFetchText("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm", {
    checkPublic: true,
    timeoutMs: 12000,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; InvestFlowApp/1.0)", Accept: "text/html" },
  });
  const year = new Date().getUTCFullYear();
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const events: CalendarEvent[] = [];
  const re =
    /fomc-meeting__month[^>]*>\s*<strong>([A-Za-z]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)</g;
  for (const meetingYear of [year, year + 1]) {
    const block = html.split(`${meetingYear} FOMC Meetings`)[1]?.split("FOMC Meetings")[0] ?? "";
    let match: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((match = re.exec(block))) {
      const month = months.indexOf(match[1]);
      const day = Number(String(match[2]).replace("*", "").split("-").pop());
      if (month < 0 || !Number.isFinite(day)) continue;
      const when = new Date(Date.UTC(meetingYear, month, day, 12, 0, 0));
      if (when.getTime() < Date.now() - 86400000) continue;
      events.push({
        id: `fomc-${when.toISOString().slice(0, 10)}`,
        title: "美联储议息会议",
        when: when.toISOString(),
        detail: "美联储 · 官方日程",
      });
    }
  }
  return events.slice(0, 3);
}

async function fetchEarnings(): Promise<CalendarEvent[]> {
  const events: (CalendarEvent & { weight: number })[] = [];
  const start = new Date();
  let fetchedDays = 0;
  for (let offset = 0; offset < 10; offset += 1) {
    const day = new Date(start.getTime() + offset * 86400000);
    const stamp = day.toISOString().slice(0, 10);
    let html = "";
    try {
      html = await safeFetchText(`https://finance.yahoo.com/calendar/earnings?day=${stamp}`, {
        checkPublic: true,
        timeoutMs: 15000,
        maxBytes: 3_000_000,
        maxHeaderSize: 256_000,
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; InvestFlowApp/1.0)",
          Accept: "text/html",
        },
      });
      fetchedDays += 1;
    } catch {
      continue;
    }
    for (const row of parseEarnings(html, stamp)) events.push(row);
  }
  if (fetchedDays === 0) throw new Error("earnings calendar unavailable");
  return events
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
    .slice(0, 8)
    .sort((a, b) => String(a.when).localeCompare(String(b.when)))
    .map((event) => ({
      id: event.id,
      title: event.title,
      when: event.when,
      detail: event.detail,
    }));
}

function parseEarnings(html: string, day: string): (CalendarEvent & { weight: number })[] {
  const rows = html.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
  const parsed: (CalendarEvent & { weight: number })[] = [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((match) =>
      match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    );
    if (cells.length < 8 || cells[0] === "Symbol" || !/^[A-Z.]{1,6}$/.test(cells[0])) continue;
    const cap = parseCap(cells[7]);
    if (cap < 10_000_000_000) continue;
    const session = cells[3] === "BMO" ? "盘前" : cells[3] === "AMC" ? "盘后" : "时段未注明";
    parsed.push({
      id: `${cells[0]}-${day}`,
      title: `${cells[1] || cells[0]}（${cells[0]}）`,
      when: `${day}T12:00:00.000Z`,
      detail: `${session} · 市值 ${chineseCap(cells[7])}`,
      weight: cap,
    });
  }
  return parsed;
}

function chineseCap(value: string): string {
  const match = value.replace(/,/g, "").match(/^([\d.]+)\s*([MBT])$/i);
  if (!match) return value;
  const unit = match[2].toUpperCase() === "T" ? "万亿" : match[2].toUpperCase() === "B" ? "十亿" : "百万";
  return `${match[1]}${unit}美元`;
}

function parseCap(value: string): number {
  const match = value.replace(/,/g, "").match(/^([\d.]+)\s*([MBT])$/i);
  if (!match) return 0;
  const num = Number(match[1]);
  const unit = match[2].toUpperCase();
  if (!Number.isFinite(num)) return 0;
  if (unit === "T") return num * 1e12;
  if (unit === "B") return num * 1e9;
  return num * 1e6;
}
