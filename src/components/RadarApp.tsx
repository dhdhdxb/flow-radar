"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
  CalendarEvent,
  Leaderboard,
  OpportunityCard,
  PublicSettings,
  PulseQuote,
  ReviewNote,
  SignalRow,
  SourceRow,
  Theme,
  Track,
} from "@/lib/types";

type Dashboard = {
  theme: Theme;
  signals: SignalRow[];
  leaderboards: Leaderboard[];
  opportunities: OpportunityCard[];
  pulse: PulseQuote[];
  marketBoard: {
    etfs: PulseQuote[];
    macro: CalendarEvent[];
    earnings: CalendarEvent[];
    etfNote: string | null;
    macroNote: string | null;
    earningsNote: string | null;
  } | null;
  sources: SourceRow[];
  liveSources: number;
  sourceTotal: number;
  pendingTranslations: number;
  settings: PublicSettings | null;
  canManage: boolean;
  sync: {
    running: boolean;
    lastSyncAt: string | null;
    lastNewCount: number;
    lastFetched: number;
    lastError: string | null;
  };
  generatedAt: string;
};

const INVEST_LANES = [
  { id: "all", label: "全部重大" },
  { id: "sec", label: "证监会公告" },
  { id: "poly", label: "预测市场" },
  { id: "board", label: "板块日历" },
];

const TRAFFIC_LANES = [
  { id: "apps", label: "应用飙升榜" },
  { id: "search", label: "热搜与开源" },
  { id: "opps", label: "机会库" },
];

const REGIONS = [
  { id: "us", label: "美区" },
  { id: "jp", label: "日本" },
  { id: "sg", label: "新加坡" },
  { id: "play", label: "谷歌应用" },
];

const SAVED_KEY = "flow-radar-saved";
const THEME_KEY = "flow-radar-theme";

export function RadarApp() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState<Theme>("invest");
  const [lane, setLane] = useState("all");
  const [region, setRegion] = useState("us");
  const [query, setQuery] = useState("");
  const saved = useSyncExternalStore(subscribeSaved, getSaved, () => EMPTY_SAVED);
  const colorTheme = useSyncExternalStore(subscribeTheme, getTheme, () => "dark" as const);
  const [scanning, setScanning] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openOriginal, setOpenOriginal] = useState<string | null>(null);
  const [sOnly, setSOnly] = useState(false);
  const [sustainedOnly, setSustainedOnly] = useState(false);
  const [notes, setNotes] = useState<Record<string, ReviewNote>>({});
  const [readyKey, setReadyKey] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const cacheRef = useRef(new Map<string, Dashboard>());
  const loadSeq = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  const nowTick = useSyncExternalStore(subscribeClock, getClock, () => 0);
  const viewKey = `${theme}|${lane}|${query.trim()}|${sOnly ? "s" : "all"}`;
  const cacheKey = `${viewKey}|${lane === "saved" ? saved.join(",") : ""}`;

  useEffect(() => {
    document.documentElement.dataset.theme = colorTheme;
  }, [colorTheme]);

  const load = useCallback(async () => {
    const key = cacheKey;
    const seq = ++loadSeq.current;
    const cached = cacheRef.current.get(key);
    if (cached) {
      setData(cached);
      setReadyKey(viewKey);
      setError("");
    }
    const params = new URLSearchParams();
    params.set("theme", theme);
    params.set("lane", lane);
    if (query.trim()) params.set("q", query.trim());
    if (lane === "saved") params.set("saved", saved.join(","));
    if (theme === "invest" && sOnly) params.set("grade", "S");
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8000);
    try {
      const response = await fetch(`/api/dashboard?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const json = (await response.json()) as Dashboard & { error?: string };
      if (!response.ok) throw new Error(json.error || "加载失败");
      if (seq !== loadSeq.current) return;
      cacheRef.current.set(key, json);
      setData(json);
      setReadyKey(viewKey);
      setError("");
    } catch (err) {
      if (seq !== loadSeq.current) return;
      if (cached) return;
      const aborted = err instanceof DOMException && err.name === "AbortError";
      if (aborted && !timedOut) return;
      setError(aborted ? "读取超时，请重试" : err instanceof Error ? err.message : "加载失败");
    } finally {
      window.clearTimeout(timer);
    }
  }, [cacheKey, theme, lane, query, saved, sOnly, viewKey]);

  useEffect(() => {
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setData(cached);
      setReadyKey(viewKey);
      setError("");
    }
    void load();
    return () => {
      loadAbort.current?.abort();
    };
  }, [load, cacheKey, viewKey, retryTick]);

  const warming =
    !data ||
    data.sync.running ||
    data.pendingTranslations > 0 ||
    (data.signals.length === 0 && data.leaderboards.length === 0 && !data.marketBoard);

  useEffect(() => {
    const timer = setInterval(() => {
      void load();
    }, warming ? 1500 : 20000);
    return () => {
      clearInterval(timer);
    };
  }, [load, warming]);

  const prefetchKey = data
    ? `${data.sync.running ? "1" : "0"}|${data.pendingTranslations > 0 ? "1" : "0"}|${
        data.signals.length + data.leaderboards.length > 0 || data.marketBoard ? "1" : "0"
      }`
    : "";

  useEffect(() => {
    if (!prefetchKey) return;
    const targets: { theme: Theme; lane: string }[] = [
      { theme: "invest", lane: "all" },
      { theme: "invest", lane: "sec" },
      { theme: "invest", lane: "poly" },
      { theme: "invest", lane: "board" },
      { theme: "traffic", lane: "apps" },
      { theme: "traffic", lane: "search" },
      { theme: "traffic", lane: "opps" },
    ];
    let cancelled = false;
    const run = async () => {
      for (const target of targets) {
        if (cancelled) return;
        const key = `${target.theme}|${target.lane}||all|`;
        const params = new URLSearchParams();
        params.set("theme", target.theme);
        params.set("lane", target.lane);
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 8000);
        try {
          const response = await fetch(`/api/dashboard?${params.toString()}`, {
            cache: "no-store",
            signal: controller.signal,
          });
          const json = (await response.json()) as Dashboard & { error?: string };
          if (!cancelled && response.ok) cacheRef.current.set(key, json);
        } catch {
          /* a later tab switch will fetch again */
        } finally {
          window.clearTimeout(timer);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [prefetchKey]);

  const scan = async () => {
    setScanning(true);
    try {
      await fetch("/api/sync", { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "扫描失败");
    } finally {
      setScanning(false);
    }
  };

  const canManage = Boolean(data?.canManage);

  useEffect(() => {
    if (!canManage) return;
    void fetch("/api/notes", { cache: "no-store" })
      .then((response) => response.json())
      .then((json: { notes?: ReviewNote[] }) => {
        const next: Record<string, ReviewNote> = {};
        for (const item of json.notes ?? []) next[item.itemId] = item;
        setNotes(next);
      })
      .catch(() => undefined);
  }, [canManage]);

  const toggleSave = (id: string) => {
    if (!canManage) return;
    const saving = !saved.includes(id);
    const next = saving ? [id, ...saved] : saved.filter((item) => item !== id);
    const clipped = next.slice(0, 200);
    writeSaved(clipped);
    void fetch("/api/saved", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ viewerKey: viewerKey(), ids: clipped }),
    }).catch(() => undefined);
    void fetch("/api/notes", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: id, saved: saving }),
    })
      .then((response) => response.json())
      .then((json: ReviewNote & { savedAt?: string | null }) => {
        if (!saving) {
          setNotes((current) => {
            const copy = { ...current };
            delete copy[id];
            return copy;
          });
          return;
        }
        if (json.savedAt) {
          setNotes((current) => ({
            ...current,
            [id]: { itemId: id, note: json.note || "", savedAt: json.savedAt || new Date().toISOString() },
          }));
        }
      })
      .catch(() => undefined);
  };

  const saveNote = (id: string, note: string) => {
    if (!canManage) return;
    setNotes((current) => ({
      ...current,
      [id]: {
        itemId: id,
        note,
        savedAt: current[id]?.savedAt || new Date().toISOString(),
      },
    }));
    void fetch("/api/notes", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: id, note, saved: true }),
    }).catch(() => undefined);
  };

  const beijing = useMemo(() => {
    if (!nowTick) return "--:--";
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(nowTick * 1000));
  }, [nowTick]);

  const busy = scanning || Boolean(data?.sync.running);
  const lanes = theme === "invest" ? INVEST_LANES : TRAFFIC_LANES;
  const viewReady = readyKey === viewKey;

  return (
    <div className="radar-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <h1>投资流量APP</h1>
            <p>投资信息流 · 实时流量榜单</p>
          </div>
          <div className="top-meta">
            <span className="quiet">北京时间 {beijing}</span>
            <span className="quiet">
              {data ? `${data.liveSources}/${data.sourceTotal} 源在线` : "接通中"}
            </span>
            {canManage ? (
              <button className="solid-btn" onClick={() => void scan()} disabled={busy}>
                {busy ? "更新中" : "立即更新"}
              </button>
            ) : null}
            <button
              className="ghost-btn"
              onClick={() => writeTheme(colorTheme === "dark" ? "light" : "dark")}
            >
              {colorTheme === "dark" ? "浅色" : "深色"}
            </button>
            {canManage ? (
              <button className="ghost-btn" onClick={() => setSettingsOpen(true)}>
                设置
              </button>
            ) : (
              <span className="quiet">访客只读</span>
            )}
          </div>
        </div>
        <nav className="theme-switch" aria-label="主题">
          <button
            className={theme === "invest" ? "active" : ""}
            onClick={() => {
              setTheme("invest");
              setLane("all");
            }}
          >
            投资信息流
          </button>
          <button
            className={theme === "traffic" ? "active" : ""}
            onClick={() => {
              setTheme("traffic");
              setLane("apps");
            }}
          >
            流量榜单
          </button>
        </nav>
      </header>

      <main className="page">
        <div className="toolbar">
          <div className="tabs">
            {lanes.map((item) => (
              <button
                key={item.id}
                className={`tab ${lane === item.id ? "active" : ""}`}
                onClick={() => setLane(item.id)}
              >
                {item.label}
              </button>
            ))}
            <button
              className={`tab ${lane === "saved" ? "active" : ""}`}
              onClick={() => setLane("saved")}
            >
              收藏
            </button>
          </div>
          <input
            className="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索"
          />
        </div>

        {theme === "invest" && lane !== "board" ? (
          <div className="filter-row">
            <button className={`tab ${sOnly ? "active" : ""}`} onClick={() => setSOnly((value) => !value)}>
              仅看顶级
            </button>
          </div>
        ) : null}
        {theme === "traffic" && lane !== "opps" && lane !== "saved" ? (
          <div className="filter-row">
            <button
              className={`tab ${sustainedOnly ? "active" : ""}`}
              onClick={() => setSustainedOnly((value) => !value)}
            >
              持续起量
            </button>
          </div>
        ) : null}

        {theme === "invest" && lane !== "board" && (data?.pulse?.length ?? 0) > 0 ? (
          <div className="pulse" aria-label="市场脉搏">
            {data!.pulse.map((quote) => (
              <span key={quote.id} className={`pulse-item ${quote.direction}`}>
                <b>{quote.label}</b>
                <span>{quote.price}</span>
                <em>{quote.change}</em>
              </span>
            ))}
          </div>
        ) : null}

        {theme === "traffic" && lane === "apps" ? (
          <div className="region-row">
            {REGIONS.map((item) => (
              <button
                key={item.id}
                className={`tab ${region === item.id ? "active" : ""}`}
                onClick={() => setRegion(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : null}

        {!viewReady && !error ? <div className="loading">正在读取已核对的信号…</div> : null}

        {viewReady && theme === "invest" && lane === "board" ? <MarketBoardPanel board={data?.marketBoard ?? null} /> : null}

        {viewReady && theme === "traffic" && lane !== "saved" && lane !== "opps" ? (
          <section className="boards">
            {(data?.leaderboards ?? [])
              .filter((board) => boardVisible(board.id, lane, region))
              .map((board) => {
                const items = board.items.filter((item) => !sustainedOnly || (item.daysOnChart ?? 0) >= 2);
                return (
              <article key={board.id} className="board">
                <header>
                  <h2>{board.title}</h2>
                  <span>{board.baseline ? "首轮基线" : board.sourceLabel}</span>
                </header>
                {items.length === 0 ? (
                  <p className="muted small">
                    {sustainedOnly
                      ? "还没有连续两天留在已保存快照里的条目。天数只按真实快照累计。"
                      : "这一轮官方榜里没有通过筛选的投资或科技条目。"}
                  </p>
                ) : null}
                <ol>
                  {items.slice(0, 8).map((item) => (
                    <li key={`${board.id}-${item.rank}-${item.url}`}>
                      <a href={safeHref(item.url)} target="_blank" rel="noreferrer">
                        <b>{item.rank}</b>
                        <span>
                          <strong>{displayText(item.titleZh || "")}</strong>
                          <em>
                            {[
                              rankLabel(item.rankState, item.rankDelta),
                              streakText(item.daysOnChart, item.trendDirection),
                              item.metrics.map((metric) => metric.label).join(" · "),
                              formatSourceTime(item.publishedAt, item.timeKind, nowTick),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </em>
                          <CardBrief summary={item.summaryZh} conclusion={item.conclusionZh} />
                        </span>
                      </a>
                    </li>
                  ))}
                </ol>
              </article>
                );
              })}
          </section>
        ) : null}
        {viewReady && theme === "traffic" && lane !== "saved" && lane !== "opps" && data &&
        (data.leaderboards ?? []).filter((board) => boardVisible(board.id, lane, region)).length === 0 ? (
          <div className="empty">
            {data.sync.running
              ? "榜单正在更新，完成后会显示在这里。"
              : "这一栏暂时没有可显示的榜单。"}
          </div>
        ) : null}

        {viewReady && theme === "traffic" && (lane === "opps" || lane === "saved") ? (
          <section className="opp-list">
            {(data?.opportunities ?? [])
              .filter((item) => lane !== "saved" || saved.includes(item.id))
              .map((item) => (
                <article key={item.id} className="opp">
                  <div className="pills">
                    {item.metrics.map((metric) => (
                      <span key={metric.label} className="pill surge">
                        {metric.label}
                      </span>
                    ))}
                  </div>
                  <h3>{displayText(item.title)}</h3>
                  <CardBrief summary={item.summary} conclusion={item.conclusion} />
                  <p><b>榜单产品</b>{displayText(item.product)}</p>
                  <p><b>倒推走势</b>{displayText(item.trend)}</p>
                  <p><b>可做方向</b>{displayText(item.idea)}</p>
                  <div className="card-meta">
                    <span>{item.sourceLabel}</span>
                    <div className="card-actions">
                      <a href={safeHref(item.url)} target="_blank" rel="noreferrer">打开</a>
                      {canManage ? (
                        <button onClick={() => toggleSave(item.id)}>
                          {saved.includes(item.id) ? "已收藏" : "收藏"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {canManage && saved.includes(item.id) ? (
                    <ReviewBox
                      key={`${item.id}-${notes[item.id]?.note ?? ""}`}
                      note={notes[item.id]}
                      onSave={(note) => saveNote(item.id, note)}
                    />
                  ) : null}
                </article>
              ))}
            {lane === "opps" && (data?.opportunities?.length ?? 0) === 0 ? (
              <div className="empty">机会库会在榜单出现新上榜或明显上升后生成。</div>
            ) : null}
            {lane === "saved" && !canManage ? (
              <div className="empty">收藏和复盘笔记仅所有者可写。</div>
            ) : null}
          </section>
        ) : null}

        {error ? (
          <div className="error-box">
            <p>{error}</p>
            <button
              className="ghost-btn"
              onClick={() => {
                setError("");
                setRetryTick((value) => value + 1);
              }}
            >
              重试
            </button>
          </div>
        ) : null}
        {viewReady && data &&
        data.signals.length === 0 &&
        !(theme === "traffic" && (lane === "apps" || lane === "opps")) &&
        !(theme === "invest" && lane === "board") ? (
          <div className="empty">
            {data.pendingTranslations > 0 || data.sync.running
              ? "正在把新信号译成中文，完成后会显示在这里。"
              : sOnly
                ? "这一栏暂时没有 S 级信号。"
                : "这一栏暂时没有符合门槛的信号。"}
          </div>
        ) : null}

        <section className="feed" hidden={!viewReady || (theme === "traffic" && lane !== "saved" && lane !== "search") || (theme === "invest" && lane === "board")}>
          {data?.signals
            .filter((item) => !sustainedOnly || theme !== "traffic" || (item.days_on_chart ?? 0) >= 2)
            .map((item) => (
            <article key={item.id} className="card">
              <div className="pills">
                {item.grade === "S" || item.grade === "A" ? (
                  <span className={`pill ${item.grade === "S" ? "grade-s" : "quiet-pill"}`}>{item.grade === "S" ? "顶级" : "甲级"}</span>
                ) : null}
                {streakText(item.days_on_chart, item.trend_direction) ? (
                  <span className="pill quiet-pill">{streakText(item.days_on_chart, item.trend_direction)}</span>
                ) : null}
                {item.metrics.slice(0, 1).map((metric) => (
                  <span key={metric.label} className="pill">
                    {metric.label}
                  </span>
                ))}
                {(item.sectors ?? []).slice(0, 2).map((sector) => (
                  <span key={sector} className="pill quiet-pill">{sector}</span>
                ))}
                {item.resonance ? <span className="pill quiet-pill">多源共振</span> : null}
                {rankLabel(item.rank_state, item.rank_delta) ? (
                  <span className="pill surge">{rankLabel(item.rank_state, item.rank_delta)}</span>
                ) : null}
                <span className="pill quiet-pill">{item.credibility}</span>
              </div>
              <h3>
                <a href={safeHref(item.url)} target="_blank" rel="noreferrer">
                  {displayText(item.title_zh || "")}
                </a>
              </h3>
              <CardBrief summary={item.summary_zh} conclusion={item.conclusion_zh} />
              {openOriginal === item.id ? (
                <p className="original">
                  {displayText(item.title)}
                  {item.excerpt ? ` — ${displayText(item.excerpt)}` : ""}
                </p>
              ) : null}
              <div className="card-meta">
                <span>{item.source_name}</span>
                <span>{formatSourceTime(item.published_at, item.time_kind, nowTick)}</span>
                <div className="card-actions">
                  <button
                    onClick={() => setOpenOriginal((current) => (current === item.id ? null : item.id))}
                  >
                    {openOriginal === item.id ? "收起原文" : "原文"}
                  </button>
                  <a href={safeHref(item.url)} target="_blank" rel="noreferrer">
                    打开
                  </a>
                  {canManage ? (
                    <button onClick={() => toggleSave(item.id)}>
                      {saved.includes(item.id) ? "已收藏" : "收藏"}
                    </button>
                  ) : null}
                </div>
              </div>
              {canManage && saved.includes(item.id) && item.theme === "invest" ? (
                <ReviewBox
                  key={`${item.id}-${notes[item.id]?.note ?? ""}`}
                  note={notes[item.id]}
                  onSave={(note) => saveNote(item.id, note)}
                />
              ) : null}
            </article>
          ))}
        </section>
      </main>

      {settingsOpen && canManage ? (
        <SettingsDrawer
          sources={data?.sources ?? []}
          settings={data?.settings ?? undefined}
          onClose={() => setSettingsOpen(false)}
          onChanged={() => void load()}
        />
      ) : null}
    </div>
  );
}

function SettingsDrawer({
  sources,
  settings,
  onClose,
  onChanged,
}: {
  sources: SourceRow[];
  settings?: PublicSettings;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [interval, setIntervalMinutes] = useState(settings?.pollIntervalMinutes ?? 5);
  const [keywords, setKeywords] = useState((settings?.watchKeywords ?? []).join("，"));
  const [webhook, setWebhook] = useState("");
  const [feishu, setFeishu] = useState("");
  const [wecom, setWecom] = useState("");
  const [tgToken, setTgToken] = useState("");
  const [tgChat, setTgChat] = useState(settings?.notifyTelegramChatId ?? "");
  const [openaiBase, setOpenaiBase] = useState(settings?.openaiBaseUrl ?? "https://api.openai.com/v1");
  const [openaiKey, setOpenaiKey] = useState("");
  const [openaiModel, setOpenaiModel] = useState(settings?.openaiModel ?? "gpt-4o-mini");
  const [customName, setCustomName] = useState("");
  const [customUrl, setCustomUrl] = useState("");
  const [customHint, setCustomHint] = useState<Track | "mixed">("mixed");
  const [message, setMessage] = useState("");
  const [notifySOnly, setNotifySOnly] = useState(settings?.notifySOnly ?? true);

  const save = async () => {
    setMessage("正在保存…");
    const response = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pollIntervalMinutes: interval,
        watchKeywords: keywords.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean),
        notifyWebhookUrl: webhook,
        notifyFeishuUrl: feishu,
        notifyWecomUrl: wecom,
        notifyTelegramBotToken: tgToken,
        notifyTelegramChatId: tgChat,
        openaiBaseUrl: openaiBase,
        openaiApiKey: openaiKey,
        openaiModel,
        notifyOnHighAlert: true,
        notifySOnly,
      }),
    });
    const json = (await response.json()) as { error?: string };
    setMessage(response.ok ? "配置已保存" : json.error || "保存失败");
    if (response.ok) onChanged();
  };

  const addSource = async () => {
    const response = await fetch("/api/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: customName, url: customUrl, trackHint: customHint }),
    });
    const json = (await response.json()) as { error?: string };
    setMessage(response.ok ? "自定义源已加入" : json.error || "添加失败");
    if (response.ok) {
      setCustomName("");
      setCustomUrl("");
      onChanged();
    }
  };

  const toggleSource = async (id: string, enabled: boolean) => {
    await fetch(`/api/sources/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    onChanged();
  };

  const testNotify = async () => {
    const response = await fetch("/api/notify/test", { method: "POST" });
    const json = (await response.json()) as {
      error?: string;
      results?: { channel: string; ok: boolean; detail: string }[];
    };
    if (json.results) {
      setMessage(json.results.map((item) => `${item.channel}: ${item.detail}`).join("；"));
    } else {
      setMessage(json.error || "测试失败");
    }
  };

  return (
    <>
      <div className="drawer-mask" onClick={onClose} />
      <aside className="drawer">
        <div className="source-toggle">
          <h2>设置</h2>
          <button className="ghost-btn" onClick={onClose}>
            关闭
          </button>
        </div>
        <p className="muted small">
          默认每 5 分钟更新。标题和摘要会自动译成简体中文，无需填写密钥。
        </p>

        <div className="field">
          <label>更新间隔（分钟，5–180）</label>
          <input
            type="number"
            min={5}
            max={180}
            value={interval}
            onChange={(event) => setIntervalMinutes(Number(event.target.value))}
          />
        </div>
        <div className="field">
          <label>关注关键词，用逗号分隔</label>
          <textarea
            rows={3}
            value={keywords}
            onChange={(event) => setKeywords(event.target.value)}
          />
        </div>

        <p className="section-label" style={{ marginTop: 22 }}>
          数据源
        </p>
        {sources.map((source) => (
          <div key={source.id} className="source-toggle">
            <div>
              <div>{source.name}</div>
              <div className="muted small">
                {source.last_status === "ok"
                  ? `正常 · ${source.last_item_count} 条`
                  : source.last_error || "尚未扫描"}
              </div>
            </div>
            <button
              className="ghost-btn"
              onClick={() => void toggleSource(source.id, !source.enabled)}
            >
              {source.enabled ? "停用" : "启用"}
            </button>
          </div>
        ))}

        <div className="field">
          <label>添加自定义订阅源</label>
          <input
            placeholder="名称"
            value={customName}
            onChange={(event) => setCustomName(event.target.value)}
          />
          <input
            placeholder="https://example.com/feed.xml"
            value={customUrl}
            onChange={(event) => setCustomUrl(event.target.value)}
          />
          <select
            value={customHint}
            onChange={(event) => setCustomHint(event.target.value as Track | "mixed")}
          >
            <option value="mixed">自动判断</option>
            <option value="breaking">重大事件</option>
            <option value="collective_money">资金流向</option>
            <option value="individual_money">产品与付费</option>
            <option value="social_viral">注意力</option>
          </select>
          <button className="ghost-btn" onClick={() => void addSource()}>
            加入数据源
          </button>
        </div>

        <p className="section-label" style={{ marginTop: 22 }}>
          推送
        </p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={notifySOnly}
            onChange={(event) => setNotifySOnly(event.target.checked)}
          />
          仅推送 S 级突发
        </label>
        <div className="field">
          <label>通用回调地址 {settings?.notifyWebhookSet ? "· 已配置" : ""}</label>
          <input value={webhook} onChange={(event) => setWebhook(event.target.value)} placeholder="https://" />
        </div>
        <div className="field">
          <label>飞书机器人 {settings?.notifyFeishuSet ? "· 已配置" : ""}</label>
          <input value={feishu} onChange={(event) => setFeishu(event.target.value)} placeholder="https://" />
        </div>
        <div className="field">
          <label>企业微信机器人 {settings?.notifyWecomSet ? "· 已配置" : ""}</label>
          <input value={wecom} onChange={(event) => setWecom(event.target.value)} placeholder="https://" />
        </div>
        <div className="field">
          <label>电报机器人令牌 {settings?.notifyTelegramBotTokenSet ? "· 已配置" : ""}</label>
          <input value={tgToken} onChange={(event) => setTgToken(event.target.value)} placeholder="留空则保持原值" />
        </div>
        <div className="field">
          <label>电报会话编号</label>
          <input value={tgChat} onChange={(event) => setTgChat(event.target.value)} />
        </div>

        <p className="section-label" style={{ marginTop: 22 }}>
          可选翻译接口
        </p>
        <div className="field">
          <label>兼容接口地址</label>
          <input value={openaiBase} onChange={(event) => setOpenaiBase(event.target.value)} />
        </div>
        <div className="field">
          <label>接口密钥 {settings?.openaiApiKeySet ? "· 已配置" : "· 可不填"}</label>
          <input value={openaiKey} onChange={(event) => setOpenaiKey(event.target.value)} placeholder="留空则保持原值" />
        </div>
        <div className="field">
          <label>模型名</label>
          <input value={openaiModel} onChange={(event) => setOpenaiModel(event.target.value)} />
        </div>

        <div className="top-meta" style={{ marginTop: 18 }}>
          <button className="solid-btn" onClick={() => void save()}>
            保存
          </button>
          <button className="ghost-btn" onClick={() => void testNotify()}>
            发送测试通知
          </button>
        </div>
        {message ? <p className="small muted">{message}</p> : null}
      </aside>
    </>
  );
}

const EMPTY_SAVED: string[] = [];
const themeListeners = new Set<() => void>();
const savedListeners = new Set<() => void>();

function subscribeClock(listener: () => void) {
  const timer = setInterval(listener, 1000);
  return () => clearInterval(timer);
}

function getClock() {
  return Math.floor(Date.now() / 1000);
}

function subscribeTheme(listener: () => void) {
  themeListeners.add(listener);
  return () => themeListeners.delete(listener);
}

function subscribeSaved(listener: () => void) {
  savedListeners.add(listener);
  return () => savedListeners.delete(listener);
}

function getTheme(): "dark" | "light" {
  const stored = localStorage.getItem(THEME_KEY);
  return stored === "light" ? "light" : "dark";
}

function writeTheme(theme: "dark" | "light") {
  localStorage.setItem(THEME_KEY, theme);
  themeListeners.forEach((listener) => listener());
}

let savedCacheRaw = "";
let savedCache: string[] = EMPTY_SAVED;

function getSaved(): string[] {
  const raw = localStorage.getItem(SAVED_KEY) || "";
  if (raw === savedCacheRaw) return savedCache;
  savedCacheRaw = raw;
  if (!raw) {
    savedCache = EMPTY_SAVED;
    return savedCache;
  }
  try {
    const parsed = JSON.parse(raw) as string[];
    savedCache = Array.isArray(parsed) ? parsed : EMPTY_SAVED;
  } catch {
    savedCache = EMPTY_SAVED;
  }
  return savedCache;
}

function writeSaved(ids: string[]) {
  localStorage.setItem(SAVED_KEY, JSON.stringify(ids));
  savedListeners.forEach((listener) => listener());
}

function viewerKey(): string {
  const existing = localStorage.getItem("flow-radar-viewer");
  if (existing && /^[a-zA-Z0-9_-]{8,80}$/.test(existing)) return existing;
  const next = `v${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  localStorage.setItem("flow-radar-viewer", next);
  return next;
}

function displayText(value: string): string {
  return value.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
}

function CardBrief({
  summary,
  conclusion,
}: {
  summary?: string | null;
  conclusion?: string | null;
}) {
  if (!summary || !conclusion) return null;
  return (
    <span className="card-brief">
      <span className="summary">
        <b>核心摘要</b>
        {displayText(summary)}
      </span>
      <span className="conclusion">
        <b>结论：</b>
        {displayText(conclusion.replace(/^结论：/, ""))}
      </span>
    </span>
  );
}

function MarketBoardPanel({
  board,
}: {
  board: {
    etfs: PulseQuote[];
    macro: CalendarEvent[];
    earnings: CalendarEvent[];
    etfNote: string | null;
    macroNote: string | null;
    earningsNote: string | null;
  } | null;
}) {
  if (!board) return <div className="loading">正在读取板块与日历…</div>;
  return (
    <section className="market-board">
      <div>
        <p className="section-label">板块基金当日动向</p>
        {board.etfs.length === 0 ? <p className="muted small">{board.etfNote}</p> : null}
        <div className="etf-grid">
          {board.etfs.map((quote) => (
            <div key={quote.id} className={`etf ${quote.direction}`}>
              <b>{quote.label}</b>
              <span>{quote.change}</span>
            </div>
          ))}
        </div>
      </div>
      <div>
        <p className="section-label">宏观日历</p>
        {board.macro.length === 0 ? <p className="muted small">{board.macroNote}</p> : null}
        <ul className="cal-list">
          {board.macro.map((event) => (
            <li key={event.id}>
              <span>{formatWhen(event.when, event.detail.includes("官方日程"))}</span>
              <b>{event.title}</b>
              <em>{event.detail}</em>
              <CardBrief summary={event.summary} conclusion={event.conclusion} />
            </li>
          ))}
        </ul>
      </div>
      <div>
        <p className="section-label">财报日历</p>
        {board.earnings.length === 0 ? <p className="muted small">{board.earningsNote}</p> : null}
        <ul className="cal-list">
          {board.earnings.map((event) => (
            <li key={event.id}>
              <span>{formatWhen(event.when, true)}</span>
              <b>{event.title}</b>
              <em>{event.detail}</em>
              <CardBrief summary={event.summary} conclusion={event.conclusion} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function ReviewBox({
  note,
  onSave,
}: {
  note?: ReviewNote;
  onSave: (note: string) => void;
}) {
  const [draft, setDraft] = useState(note?.note ?? "");
  return (
    <div className="review">
      <label>我的判断</label>
      <textarea
        rows={2}
        maxLength={280}
        value={draft}
        placeholder="写下当时的判断，7 天后回看"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => onSave(draft)}
      />
      <p className="muted small">{reviewLabel(note?.savedAt)}</p>
    </div>
  );
}

function reviewLabel(savedAt: string | undefined): string {
  if (!savedAt) return "收藏后开始计算 7 天回看";
  const saved = new Date(savedAt);
  if (Number.isNaN(saved.getTime())) return "收藏后开始计算 7 天回看";
  const stamp = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
  }).format(saved);
  const elapsed = Date.now() - saved.getTime();
  if (elapsed >= 7 * 86400000) return `收藏于 ${stamp} · 已满7天·可复盘`;
  const left = Math.max(1, Math.ceil((7 * 86400000 - elapsed) / 86400000));
  return `收藏于 ${stamp} · 7天后回看 · 还剩 ${left} 天`;
}

function streakText(
  days: number | null | undefined,
  direction: string | null | undefined,
): string | null {
  if (!days || days < 2) return null;
  if (direction === "up") return `持续起量 · ${days}天上升`;
  if (direction === "down") return `连续在榜 · ${days}天`;
  return `持续起量 · ${days}天`;
}

function formatWhen(value: string | null, dateOnly = false): string {
  if (!value) return "时间未提供";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未提供";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    ...(dateOnly ? {} : { hour: "2-digit", minute: "2-digit", hour12: false }),
  }).format(date);
}

function rankLabel(
  state: string | null | undefined,
  delta: number | null | undefined,
): string | null {
  if (state === "new") return "新上榜";
  if (state === "up" && delta && delta > 0) return `↑${delta}`;
  if (state === "down" && delta && delta < 0) return `↓${Math.abs(delta)}`;
  return null;
}

function boardVisible(id: string, lane: string, region: string): boolean {
  if (lane === "search") return id === "gtrends-us" || id === "github-trending" || id === "hn-top";
  if (lane === "apps") {
    if (region === "play") return id === "play-top-free";
    if (region === "jp") return id.startsWith("apple-jp-");
    if (region === "sg") return id.startsWith("apple-sg-");
    return id === "apple-top-free" || id === "apple-top-paid";
  }
  return false;
}

function formatSourceTime(
  value: string | null | undefined,
  kind: string | null | undefined,
  nowTick: number,
): string {
  if (kind === "snapshot" || (!value && kind !== "source")) {
    return kind === "snapshot" ? "榜单快照" : "未提供发布时间";
  }
  if (!value) return "未提供发布时间";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未提供发布时间";
  const stamp = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  if (!nowTick) return `源头发布 ${stamp}`;
  const delta = Math.max(0, nowTick - Math.floor(date.getTime() / 1000));
  const relative =
    delta < 60
      ? "刚刚"
      : delta < 3600
        ? `${Math.floor(delta / 60)}分钟前`
        : delta < 86400
          ? `${Math.floor(delta / 3600)}小时前`
          : `${Math.floor(delta / 86400)}天前`;
  return `源头发布 ${stamp} · ${relative}`;
}

function safeHref(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.toString();
  } catch {
    /* ignore */
  }
  return "#";
}
