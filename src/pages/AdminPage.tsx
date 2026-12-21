import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { loadNews, loadPodcasts } from "../data";
import {
  type EngageComment,
  type EngageSummaryMap,
  deleteEpisodeComment,
  fetchEngageSummary,
  fetchEpisodeEngage,
  formatCommentAuthor,
  postEpisodeComment,
} from "../engage";
import { useI18n, verticalLabel } from "../i18n/context";
import type { Copy } from "../i18n/copy";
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
  const { copy } = useI18n();
  const [password, setPassword] = useState(() => sessionStorage.getItem(SESSION_KEY) ?? "");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  useTitle(`${copy.adminTitle} · ${copy.brand}`);

  if (!password) {
    return (
      <div className="journal admin">
        <h1>{copy.adminTitle}</h1>
        <p className="deck">{copy.adminDeck}</p>
        <form
          className="admin-gate"
          onSubmit={(event) => {
            event.preventDefault();
            const next = draft.trim();
            if (!next) {
              setError(copy.passwordEmpty);
              return;
            }
            setError("");
            setPassword(next);
          }}
        >
          <label htmlFor="admin-password">{copy.passwordLabel}</label>
          <input
            id="admin-password"
            type="password"
            value={draft}
            autoComplete="current-password"
            onChange={(event) => setDraft(event.target.value)}
          />
          {error ? <p className="admin-error">{error}</p> : null}
          <button type="submit">{copy.enter}</button>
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
  const { copy } = useI18n();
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
      setMessage(copy.libraryMissing);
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
          rejectRef.current(copy.wrongPassword);
          return;
        }
        if (response.status === 503 || body?.error === "admin_password_not_configured") {
          rejectRef.current(copy.passwordUnset);
          return;
        }
        if (!response.ok || !body?.ok) {
          setMessage(copy.statsMissing);
          setStats(null);
          return;
        }
        sessionStorage.setItem(SESSION_KEY, password);
        setStats(body);
      })
      .catch(() => {
        if (!live) return;
        setMessage(copy.statsMissing);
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
        <h1>{copy.adminTitle}</h1>
        <button type="button" className="admin-text" onClick={onLock}>{copy.logout}</button>
      </div>
      <div className="admin-toolbar">
        <div className="index" role="toolbar" aria-label={copy.rangeLabel}>
          {RANGES.map((item) => (
            <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => setRange(item.id)}>
              {copy.ranges[item.id]}
            </button>
          ))}
        </div>
        <button type="button" className="admin-text" onClick={() => setTick((value) => value + 1)} disabled={busy}>
          {busy ? copy.refreshing : copy.refresh}
        </button>
      </div>

      <h2>{copy.traffic}</h2>
      {stats && stats.analyticsConfigured === false ? <p className="admin-banner">{copy.tokenMissing}</p> : null}
      {stats && stats.analyticsConfigured && stats.analyticsEnabled === false ? <p className="admin-banner">{copy.analyticsOff}</p> : null}
      {message ? <p className="admin-banner">{message}</p> : null}
      <div className="admin-kpis">
        <Kpi label={copy.pv} value={pageviews} />
        <Kpi label={copy.uv} value={visitors} />
        <Kpi label={copy.dailyPv} value={Math.round(pageviews / days)} />
        <Kpi label={copy.rangeKpi} value={copy.ranges[range]} />
      </div>
      <Trend series={stats?.series ?? []} />

      <h2>{copy.topPages}</h2>
      <Bars rows={stats?.topPages ?? []} labelOf={(key) => pageName(key, titles, copy)} />
      <h2>{copy.referrers}</h2>
      <Bars rows={stats?.referrers ?? []} />
      <h2>{copy.devices}</h2>
      <Bars rows={stats?.devices ?? []} />
      <h2>{copy.countries}</h2>
      <Bars rows={stats?.countries ?? []} />

      <h2>{copy.engageOverview}</h2>
      <EngageOverview password={password} titles={titles} tick={tick} />

      <h2>{copy.library}</h2>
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
  const { copy } = useI18n();
  if (series.length === 0) return <p className="notice">{copy.noSeries}</p>;
  const width = 640;
  const height = 180;
  const pad = 16;
  const max = Math.max(1, ...series.map((row) => Math.max(row.pageviews, row.visitors)));
  const x = (index: number) => pad + (index * (width - pad * 2)) / Math.max(1, series.length - 1);
  const y = (value: number) => height - pad - (value / max) * (height - pad * 2);
  const line = (key: "pageviews" | "visitors") => series.map((row, index) => `${x(index)},${y(row[key])}`).join(" ");
  return (
    <figure className="admin-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={copy.chartLabel}>
        <polyline points={line("pageviews")} fill="none" stroke="var(--green)" strokeWidth="2.5" />
        <polyline points={line("visitors")} fill="none" stroke="var(--gold)" strokeWidth="2.5" />
      </svg>
      <figcaption><span className="swatch pv" />{copy.views} <span className="swatch uv" />{copy.visitors}</figcaption>
    </figure>
  );
}

function Bars({ rows, labelOf }: { rows: Bucket[]; labelOf?: (key: string) => string }) {
  const { copy } = useI18n();
  if (rows.length === 0) return <p className="notice">{copy.noBars}</p>;
  const max = Math.max(1, ...rows.map((row) => row.pageviews));
  return (
    <ul className="admin-bars">
      {rows.map((row) => (
        <li key={row.key}>
          <span>{labelOf ? labelOf(row.key) : row.key || copy.direct}</span>
          <span className="track"><span style={{ width: `${Math.max(4, (row.pageviews / max) * 100)}%` }} /></span>
          <b>{row.pageviews.toLocaleString("zh-CN")}</b>
        </li>
      ))}
    </ul>
  );
}

function pageName(path: string, titles: Map<string, string>, copy: Copy) {
  if (path === "/" || path === "") return copy.pageHome;
  if (path === "/news" || path.startsWith("/news/")) return copy.pageNews;
  if (path === "/podcasts") return copy.pagePodcasts;
  if (path.startsWith("/podcasts/shows/")) return copy.pageShow;
  const match = /^\/podcasts\/([^/?#]+)/.exec(path);
  if (match) return titles.get(decodeURIComponent(match[1])) || copy.pageEpisode;
  return path;
}

function Inventory({ news, podcasts }: { news: NewsItem[]; podcasts: EpisodeIndex[] }) {
  const { copy, lang } = useI18n();
  const newsCats = countBy(news.map((item) => item.category));
  const podcastCats = countBy(podcasts.map((item) => item.category));
  const latest = [...news.map((item) => item.date), ...podcasts.map((item) => item.date)].sort().at(-1);
  const days = latest ? lastDays(latest, 14) : [];
  return (
    <>
      <div className="admin-kpis">
        <Kpi label={copy.newsCount} value={news.length} />
        <Kpi label={copy.podcastCount} value={podcasts.length} />
      </div>
      <ul className="admin-bars">
        {["AI", "科技", "金融", "军事"].map((name) => (
          <li key={name}>
            <span>{verticalLabel(copy, name)}</span>
            <span className="track"><span style={{ width: `${news.length ? (newsCats.get(name) ?? 0) / news.length * 100 : 0}%` }} /></span>
            <b>{newsCats.get(name) ?? 0}</b>
          </li>
        ))}
      </ul>
      <ul className="admin-bars">
        {["AI 前沿", "科技与产品", "金融与宏观", "军事与地缘"].map((name) => (
          <li key={name}>
            <span>{verticalLabel(copy, name)}</span>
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
              <span>{formatDay(day, lang)}</span>
              <b>{copy.dayActivity(newsCount, podcastCount)}</b>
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


function EngageOverview({
  password,
  titles,
  tick,
}: {
  password: string;
  titles: Map<string, string>;
  tick: number;
}) {
  const { copy, lang } = useI18n();
  const [summary, setSummary] = useState<EngageSummaryMap>({});
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [comments, setComments] = useState<EngageComment[]>([]);
  const [loadingSlug, setLoadingSlug] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [replyParent, setReplyParent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetchEngageSummary(true).then((data) => {
      if (live) setSummary(data);
    });
    return () => {
      live = false;
    };
  }, [tick]);

  const rows = useMemo(
    () =>
      Object.entries(summary)
        .map(([slug, counts]) => ({ slug, ...counts }))
        .filter((row) => row.subscribers > 0 || row.comments > 0)
        .sort((a, b) => b.comments - a.comments || b.subscribers - a.subscribers || a.slug.localeCompare(b.slug)),
    [summary],
  );
  const totalSubs = rows.reduce((sum, row) => sum + row.subscribers, 0);
  const totalComments = rows.reduce((sum, row) => sum + row.comments, 0);

  async function toggleManage(slug: string) {
    if (expandedSlug === slug) {
      setExpandedSlug(null);
      setComments([]);
      setReplyParent(null);
      setReplyText("");
      return;
    }
    setExpandedSlug(slug);
    setLoadingSlug(true);
    setReplyParent(null);
    setReplyText("");
    try {
      const detail = await fetchEpisodeEngage(slug);
      setComments(detail.comments);
    } catch {
      setComments([]);
    } finally {
      setLoadingSlug(false);
    }
  }

  async function handleAdminDelete(slug: string, id: string) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await deleteEpisodeComment(slug, id, password);
      setComments((prev) => prev.filter((item) => item.id !== id && item.parentId !== id));
      setSummary((prev) => {
        const next = { ...prev };
        if (res.subscriberCount > 0 || res.commentCount > 0) {
          next[slug] = { subscribers: res.subscriberCount, comments: res.commentCount };
        } else {
          delete next[slug];
        }
        return next;
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleAdminReply(event: React.FormEvent, slug: string) {
    event.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const res = await postEpisodeComment({
        slug,
        body: trimmed,
        parentId: replyParent,
        adminPassword: password,
      });
      setReplyText("");
      setReplyParent(null);
      if (res.comment) {
        setComments((prev) => [...prev, res.comment!]);
        setSummary((prev) => ({
          ...prev,
          [slug]: { subscribers: res.subscriberCount, comments: res.commentCount },
        }));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-engage">
      <div className="admin-kpis">
        <Kpi label={copy.totalSubscribers} value={totalSubs} />
        <Kpi label={copy.totalComments} value={totalComments} />
        <Kpi label={copy.activeEpisodes} value={rows.length} />
      </div>
      {rows.length === 0 ? (
        <p className="notice">{copy.noEngageYet}</p>
      ) : (
        <ul className="admin-engage-list">
          {rows.map((row) => {
            const open = expandedSlug === row.slug;
            return (
              <li key={row.slug} className="admin-engage-row">
                <div className="admin-engage-head">
                  <div className="admin-engage-title">
                    <Link to={`/podcasts/${row.slug}?lang=${lang}`}>{titles.get(row.slug) || row.slug}</Link>
                    <span className="admin-engage-counts">
                      {row.subscribers} {copy.subscribeShort} · {row.comments} {copy.discussionShort}
                    </span>
                  </div>
                  <div className="admin-engage-btns">
                    <button type="button" className="admin-text" onClick={() => toggleManage(row.slug)}>
                      {open ? copy.hideComments : copy.manageComments}
                    </button>
                  </div>
                </div>
                {open ? (
                  <div className="admin-engage-drawer">
                    {loadingSlug ? (
                      <p className="notice">{copy.refreshing}</p>
                    ) : (
                      <>
                        {comments.length === 0 ? (
                          <p className="notice">{copy.discussionEmpty}</p>
                        ) : (
                          <ul className="admin-cmt-list">
                            {comments.map((cmt) => (
                              <li key={cmt.id} className={cmt.parentId ? "admin-cmt is-reply" : "admin-cmt"}>
                                <div className="admin-cmt-meta">
                                  <b>{formatCommentAuthor(cmt, lang)}</b>
                                  {cmt.isOwner ? <span className="admin-owner-tag">{copy.ownerBadge}</span> : null}
                                  <span>{cmt.createdAt.slice(0, 16).replace("T", " ")}</span>
                                  {!cmt.parentId ? (
                                    <button type="button" className="admin-cmt-btn" onClick={() => setReplyParent(replyParent === cmt.id ? null : cmt.id)}>
                                      {replyParent === cmt.id ? copy.cancelReply : copy.reply}
                                    </button>
                                  ) : null}
                                  <button type="button" className="admin-cmt-btn danger" disabled={busy} onClick={() => handleAdminDelete(row.slug, cmt.id)}>
                                    {copy.deleteComment}
                                  </button>
                                </div>
                                <p className="admin-cmt-body">{cmt.body}</p>
                              </li>
                            ))}
                          </ul>
                        )}
                        <form className="admin-reply-form" onSubmit={(event) => handleAdminReply(event, row.slug)}>
                          <textarea
                            rows={2}
                            maxLength={1000}
                            value={replyText}
                            placeholder={replyParent ? copy.replyPlaceholder : copy.commentPlaceholder}
                            onChange={(event) => setReplyText(event.target.value)}
                          />
                          <div className="admin-reply-foot">
                            {replyParent ? (
                              <button type="button" className="admin-cmt-btn" onClick={() => setReplyParent(null)}>
                                {copy.cancelReply}
                              </button>
                            ) : <span />}
                            <button type="submit" className="admin-text" disabled={busy || !replyText.trim()}>
                              {busy ? copy.submitting : `${copy.ownerBadge} · ${copy.reply}`}
                            </button>
                          </div>
                        </form>
                      </>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
