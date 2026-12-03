import { useEffect, useMemo, useRef, useState } from "react";
import { loadNews, loadPodcasts } from "../data";
import { useTitle } from "../useLibrary";
import { formatDay } from "../text";
import type { EpisodeIndex, NewsItem } from "../types";

const SESSION_KEY = "hi-ai-admin-password";
const RANGES = [
  { id: "24h", label: "24 小时" },
  { id: "7d", label: "7 天" },
  { id: "30d", label: "30 天" },
] as const;

type RangeId = (typeof RANGES)[number]["id"];

type Bucket = { key: string; pageviews: number; visitors: number };

type StatsPayload = {
  ok: boolean;
  error?: string;
  analyticsConfigured?: boolean;
  analyticsEnabled?: boolean;
  range?: string;
  since?: number;
  until?: number;
  totals?: { pageviews: number; visitors: number };
  series?: { date: string; pageviews: number; visitors: number }[];
  topPages?: Bucket[];
  referrers?: Bucket[];
  devices?: Bucket[];
  countries?: Bucket[];
};

export function AdminPage() {
  const [password, setPassword] = useState(() => sessionStorage.getItem(SESSION_KEY) ?? "");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  useTitle("数据看板 · AI 碎碎念");

  if (!password) {
    return (
      <div className="journal admin">
        <h1>数据看板</h1>
        <p className="deck">这一页不出现在导航里。输入访问密码后，才能看到流量和内容库。</p>
        <form
          className="admin-gate"
          onSubmit={(event) => {
            event.preventDefault();
            const next = draft.trim();
            if (!next) {
              setError("请先输入密码。");
              return;
            }
            setError("");
            setPassword(next);
          }}
        >
          <label htmlFor="admin-password">访问密码</label>
          <input
            id="admin-password"
            type="password"
            value={draft}
            autoComplete="current-password"
            onChange={(event) => setDraft(event.target.value)}
          />
          {error ? <p className="admin-error">{error}</p> : null}
          <button type="submit">进入</button>
        </form>
      </div>
    );
  }

  return (
    <Dashboard
      password={password}
      onReject={(message) => {
        sessionStorage.removeItem(SESSION_KEY);
        setPassword("");
        setDraft("");
        setError(message);
      }}
      onLock={() => {
        sessionStorage.removeItem(SESSION_KEY);
        setPassword("");
        setDraft("");
        setError("");
      }}
    />
  );
}

function Dashboard({
  password,
  onReject,
  onLock,
}: {
  password: string;
  onReject: (message: string) => void;
  onLock: () => void;
}) {
  const [range, setRange] = useState<RangeId>("7d");
  const [stats, setStats] = useState<StatsPayload | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [news, setNews] = useState<NewsItem[]>([]);
  const [podcasts, setPodcasts] = useState<EpisodeIndex[]>([]);
  const [tick, setTick] = useState(0);
  const rejectRef = useRef(onReject);
  rejectRef.current = onReject;

  useEffect(() => {
    let live = true;
    Promise.all([loadNews(), loadPodcasts()]).then(([newsRows, podcastRows]) => {
      if (!live) return;
      setNews(newsRows);
      setPodcasts(podcastRows);
    }).catch(() => {
      if (!live) return;
      setMessage("内容库没有读到。");
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setMessage("");
    fetch(`/api/stats?range=${range}`, { headers: { "x-admin-password": password } })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as StatsPayload | null;
        if (!live) return;
        if (response.status === 401) {
          rejectRef.current("密码不正确。");
          return;
        }
        if (response.status === 503 || body?.error === "admin_password_not_configured") {
          rejectRef.current("服务端还没有配置访问密码。");
          return;
        }
        if (!response.ok || !body?.ok) {
          setMessage("统计暂时没有读到。内容库盘点仍然在下面。");
          setStats(null);
          return;
        }
        sessionStorage.setItem(SESSION_KEY, password);
        setStats(body);
      })
      .catch(() => {
        if (!live) return;
        setMessage("统计暂时没有读到。内容库盘点仍然在下面。");
        setStats(null);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [password, range, tick]);

  const titles = useMemo(() => new Map(podcasts.map((item) => [item.slug, item.displayTitle])), [podcasts]);
  const days = Math.max(1, range === "24h" ? 1 : range === "30d" ? 30 : 7);
  const pageviews = stats?.totals?.pageviews ?? 0;
  const visitors = stats?.totals?.visitors ?? 0;

  return (
    <div className="journal admin">
      <div className="rule-head">
        <h1>数据看板</h1>
        <button type="button" className="admin-text" onClick={onLock}>退出登录</button>
      </div>
      <div className="admin-toolbar">
        <div className="index" role="toolbar" aria-label="统计区间">
          {RANGES.map((item) => (
            <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => setRange(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <button type="button" className="admin-text" onClick={() => setTick((value) => value + 1)} disabled={busy}>
          {busy ? "读取中" : "刷新"}
        </button>
      </div>

      <h2>流量概览</h2>
      {stats && stats.analyticsConfigured === false ? <p className="admin-banner">还没有配置 Vercel Analytics 令牌。流量数字会在配置之后出现。</p> : null}
      {stats && stats.analyticsConfigured && stats.analyticsEnabled === false ? <p className="admin-banner">项目里的 Web Analytics 还没有打开。打开之后，这里会显示浏览和访客。</p> : null}
      {message ? <p className="admin-banner">{message}</p> : null}
      <div className="admin-kpis">
        <Kpi label="总浏览量" value={pageviews} />
        <Kpi label="独立访客" value={visitors} />
        <Kpi label="日均浏览" value={Math.round(pageviews / days)} />
        <Kpi label="统计区间" value={RANGES.find((item) => item.id === range)?.label ?? "7 天"} />
      </div>
      <Trend series={stats?.series ?? []} />

      <h2>热门页面</h2>
      <Bars rows={stats?.topPages ?? []} labelOf={(key) => pageName(key, titles)} />
      <h2>访问来源</h2>
      <Bars rows={stats?.referrers ?? []} />
      <h2>设备分布</h2>
      <Bars rows={stats?.devices ?? []} />
      <h2>地区分布</h2>
      <Bars rows={stats?.countries ?? []} />

      <h2>内容库盘点</h2>
      <Inventory news={news} podcasts={podcasts} />
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="admin-kpi">
      <b>{typeof value === "number" ? value.toLocaleString("zh-CN") : value}</b>
      <span>{label}</span>
    </div>
  );
}

function Trend({ series }: { series: { date: string; pageviews: number; visitors: number }[] }) {
  if (series.length === 0) return <p className="notice">这一段还没有按日的流量。</p>;
  const width = 640;
  const height = 180;
  const pad = 16;
  const max = Math.max(1, ...series.map((row) => Math.max(row.pageviews, row.visitors)));
  const x = (index: number) => pad + (index * (width - pad * 2)) / Math.max(1, series.length - 1);
  const y = (value: number) => height - pad - (value / max) * (height - pad * 2);
  const line = (key: "pageviews" | "visitors") => series.map((row, index) => `${x(index)},${y(row[key])}`).join(" ");
  return (
    <figure className="admin-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="每日浏览量和访客">
        <polyline points={line("pageviews")} fill="none" stroke="#1f4a3d" strokeWidth="2.5" />
        <polyline points={line("visitors")} fill="none" stroke="#a8741a" strokeWidth="2.5" />
      </svg>
      <figcaption><span className="swatch pv" />浏览 <span className="swatch uv" />访客</figcaption>
    </figure>
  );
}

function Bars({ rows, labelOf }: { rows: Bucket[]; labelOf?: (key: string) => string }) {
  if (rows.length === 0) return <p className="notice">这一栏还没有数据。</p>;
  const max = Math.max(1, ...rows.map((row) => row.pageviews));
  return (
    <ul className="admin-bars">
      {rows.map((row) => (
        <li key={row.key}>
          <span>{labelOf ? labelOf(row.key) : row.key || "直接访问"}</span>
          <span className="track"><span style={{ width: `${Math.max(4, (row.pageviews / max) * 100)}%` }} /></span>
          <b>{row.pageviews.toLocaleString("zh-CN")}</b>
        </li>
      ))}
    </ul>
  );
}

function pageName(path: string, titles: Map<string, string>) {
  if (path === "/" || path === "") return "首页";
  if (path === "/news" || path.startsWith("/news/")) return "每日资讯";
  if (path === "/podcasts") return "深度播客";
  if (path.startsWith("/podcasts/shows/")) return "栏目";
  const match = /^\/podcasts\/([^/?#]+)/.exec(path);
  if (match) return titles.get(decodeURIComponent(match[1])) || "播客";
  return path;
}

function Inventory({ news, podcasts }: { news: NewsItem[]; podcasts: EpisodeIndex[] }) {
  const newsCats = countBy(news.map((item) => item.category));
  const podcastCats = countBy(podcasts.map((item) => item.category));
  const latest = [...news.map((item) => item.date), ...podcasts.map((item) => item.date)].sort().at(-1);
  const days = latest ? lastDays(latest, 14) : [];
  return (
    <>
      <div className="admin-kpis">
        <Kpi label="新闻" value={news.length} />
        <Kpi label="播客" value={podcasts.length} />
      </div>
      <ul className="admin-bars">
        {["AI", "科技", "金融", "军事"].map((name) => (
          <li key={name}>
            <span>{name}</span>
            <span className="track"><span style={{ width: `${news.length ? (newsCats.get(name) ?? 0) / news.length * 100 : 0}%` }} /></span>
            <b>{newsCats.get(name) ?? 0}</b>
          </li>
        ))}
      </ul>
      <ul className="admin-bars">
        {["AI 前沿", "科技与产品", "金融与宏观", "军事与地缘"].map((name) => (
          <li key={name}>
            <span>{name}</span>
            <span className="track"><span style={{ width: `${podcasts.length ? ((podcastCats.get(name) ?? 0) / podcasts.length) * 100 : 0}%` }} /></span>
            <b>{podcastCats.get(name) ?? 0}</b>
          </li>
        ))}
      </ul>
      <ul className="admin-days">
        {days.map((day) => {
          const newsCount = news.filter((item) => item.date === day).length;
          const podcastCount = podcasts.filter((item) => item.date === day).length;
          return (
            <li key={day}>
              <span>{formatDay(day)}</span>
              <b>{newsCount} 条新闻 · {podcastCount} 篇播客</b>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function countBy(values: string[]) {
  const map = new Map<string, number>();
  for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
  return map;
}

function lastDays(end: string, count: number) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
  if (!match) return [];
  const cursor = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const days: string[] = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    const date = new Date(cursor);
    date.setUTCDate(cursor.getUTCDate() - index);
    days.push(date.toISOString().slice(0, 10));
  }
  return days;
}
