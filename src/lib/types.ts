export type Track =
  | "breaking"
  | "collective_money"
  | "individual_money"
  | "social_viral";

export type Theme = "invest" | "traffic";

export type Severity = "high_alert" | "high_heat" | "normal";

export type SourceKind =
  | "rss"
  | "hn_top"
  | "hn_best"
  | "hn_show"
  | "github_trending"
  | "github_search"
  | "apple_chart"
  | "google_trends"
  | "google_play"
  | "sec_atom"
  | "polymarket"
  | "reddit";

export type TrackHint = Track | "mixed";

export type MetricBadge = {
  label: string;
};

export type SourceRow = {
  id: string;
  name: string;
  url: string;
  kind: SourceKind;
  track_hint: TrackHint;
  builtin: boolean;
  enabled: boolean;
  last_fetch_at: string | null;
  last_status: string | null;
  last_error: string | null;
  last_item_count: number;
};

export type SignalRow = {
  id: string;
  url: string;
  title: string;
  title_zh: string | null;
  excerpt: string | null;
  excerpt_zh: string | null;
  summary_zh: string | null;
  conclusion_zh: string | null;
  source_id: string | null;
  source_name: string;
  track: Track;
  theme: Theme;
  severity: Severity;
  angle: string;
  heat_score: number;
  engagement: number;
  metrics: MetricBadge[];
  credibility: string;
  rank: number | null;
  time_kind: "source" | "missing" | "snapshot";
  published_at: string | null;
  fetched_at: string;
  sectors: string[];
  resonance: boolean;
  rank_delta: number | null;
  rank_state: "baseline" | "new" | "up" | "down" | "flat" | null;
  grade: "S" | "A" | null;
  days_on_chart: number | null;
  trend_direction: "up" | "down" | "flat" | "new" | null;
};

export type RawItem = {
  title: string;
  url: string;
  excerpt: string;
  publishedAt: Date | null;
  engagement: number;
  sourceId: string;
  sourceName: string;
  trackHint: TrackHint;
  rank?: number;
  metrics?: MetricBadge[];
  timeKind?: "source" | "missing" | "snapshot";
  rankDelta?: number | null;
  rankState?: "baseline" | "new" | "up" | "down" | "flat";
};

export type LeaderboardItem = {
  rank: number;
  title: string;
  titleZh: string | null;
  detail: string;
  detailZh: string | null;
  summaryZh?: string | null;
  conclusionZh?: string | null;
  url: string;
  metrics: MetricBadge[];
  publishedAt: string | null;
  timeKind: "source" | "missing" | "snapshot";
  rankDelta: number | null;
  rankState: "baseline" | "new" | "up" | "down" | "flat" | null;
  daysOnChart?: number | null;
  trendDirection?: "up" | "down" | "flat" | "new" | null;
};

export type Leaderboard = {
  id: string;
  title: string;
  sourceLabel: string;
  fetchedAt: string;
  baseline: boolean;
  items: LeaderboardItem[];
};

export type OpportunityCard = {
  id: string;
  title: string;
  product: string;
  trend: string;
  idea: string;
  summary: string;
  conclusion: string;
  metrics: MetricBadge[];
  sourceLabel: string;
  url: string;
};

export type PulseQuote = {
  id: string;
  label: string;
  price: string;
  change: string;
  direction: "up" | "down" | "flat";
  quotedAt: string | null;
};

export type CalendarEvent = {
  id: string;
  title: string;
  when: string | null;
  detail: string;
  summary?: string | null;
  conclusion?: string | null;
};

export type ReviewNote = {
  itemId: string;
  note: string;
  savedAt: string;
};

export type PublicSettings = {
  pollIntervalMinutes: number;
  watchKeywords: string[];
  notifyWebhookSet: boolean;
  notifyTelegramBotTokenSet: boolean;
  notifyTelegramChatId: string;
  notifyFeishuSet: boolean;
  notifyWecomSet: boolean;
  notifyOnHighAlert: boolean;
  notifySOnly: boolean;
  openaiBaseUrl: string;
  openaiApiKeySet: boolean;
  openaiModel: string;
};

export const TRACK_LABEL: Record<Track, string> = {
  breaking: "重大事件",
  collective_money: "资金流向",
  individual_money: "产品与付费",
  social_viral: "注意力",
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  high_alert: "高影响",
  high_heat: "高热",
  normal: "动态",
};

export const THEME_LABEL: Record<Theme, string> = {
  invest: "投资信息流",
  traffic: "流量榜单",
};
