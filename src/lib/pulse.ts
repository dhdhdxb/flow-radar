import { getMeta, setMeta } from "./settings";
import { safeFetchText } from "./safe-fetch";

export type PulseQuote = {
  id: string;
  label: string;
  price: string;
  change: string;
  direction: "up" | "down" | "flat";
  quotedAt: string | null;
};

const SYMBOLS: { id: string; label: string; symbol: string }[] = [
  { id: "spx", label: "标普500", symbol: "^GSPC" },
  { id: "ndx", label: "纳斯达克", symbol: "^IXIC" },
  { id: "gold", label: "黄金", symbol: "GC=F" },
  { id: "oil", label: "原油", symbol: "CL=F" },
  { id: "btc", label: "比特币", symbol: "BTC-USD" },
];

export async function refreshMarketPulse(): Promise<void> {
  const quotes: PulseQuote[] = [];
  for (const item of SYMBOLS) {
    try {
      const quote = await fetchQuote(item);
      if (quote) quotes.push(quote);
    } catch {
      /* keep the strip partial rather than inventing a price */
    }
  }
  if (quotes.length === 0) return;
  await setMeta("marketPulse", JSON.stringify({ quotes, fetchedAt: new Date().toISOString() }));
}

export async function loadMarketPulse(): Promise<PulseQuote[]> {
  const raw = await getMeta("marketPulse");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { quotes?: PulseQuote[]; fetchedAt?: string };
    if (!parsed.fetchedAt || Date.now() - new Date(parsed.fetchedAt).getTime() > 2 * 60 * 60_000) {
      return [];
    }
    return Array.isArray(parsed.quotes) ? parsed.quotes.slice(0, 5) : [];
  } catch {
    return [];
  }
}

async function fetchQuote(item: { id: string; label: string; symbol: string }): Promise<PulseQuote | null> {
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
  const quotedAt =
    meta?.regularMarketTime && Number.isFinite(meta.regularMarketTime)
      ? new Date(meta.regularMarketTime * 1000).toISOString()
      : null;
  return {
    id: item.id,
    label: item.label,
    price: formatPrice(price),
    change: changePct == null ? "—" : `${changePct > 0 ? "+" : ""}${changePct.toFixed(2)}%`,
    direction,
    quotedAt,
  };
}

function formatPrice(value: number): string {
  if (value >= 1000) return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (value >= 100) return value.toFixed(2);
  return value.toFixed(2);
}
