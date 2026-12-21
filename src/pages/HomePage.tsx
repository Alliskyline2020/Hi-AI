import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { issueItems, pickFeatured, topShows } from "../catalog";
import { useEngageSummary } from "../engage";
import { useI18n } from "../i18n/context";
import { useCatalog } from "../i18n/useCatalog";
import { SearchResults } from "../SearchResults";
import { EpisodeRow } from "../EpisodeRow";
import { useTitle } from "../useLibrary";
import { formatDay, formatMonth, formatWeekday, hasCjk } from "../text";
import type { EpisodeIndex, IssueRecord, NewsItem, ShowRecord } from "../types";

export function HomePage() {
  const { copy } = useI18n();
  const catalog = useCatalog();
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  useTitle(query ? copy.searchTitle(query.trim()) : copy.siteTitle);

  if (query.trim()) return <SearchResults query={query} />;
  if (catalog.status === "error") return <p className="notice">{catalog.error}</p>;
  if (catalog.status !== "ready") return <p className="notice">{copy.loading}</p>;

  const latest = catalog.issues[0];
  const featured = pickFeatured(catalog.podcasts, 3);
  const shelf = topShows(catalog.shows, 8);

  return (
    <div className="journal home-page">
      <div className="layout">
        <div className="main">
          {latest ? <LatestIssue issue={latest} news={catalog.news} /> : <p className="notice">{copy.empty}</p>}
          <Featured episodes={featured} />
        </div>
        <aside className="side">
          <ShowRail shows={shelf} />
          <RecentIssues issues={catalog.issues} />
        </aside>
      </div>
    </div>
  );
}

const HOME_VERT_LIMIT = 3;

function LatestIssue({ issue, news }: { issue: IssueRecord; news: NewsItem[] }) {
  const { copy, lang } = useI18n();
  const items = issueItems(issue, news);
  return (
    <section className="latest-issue">
      <div className="rule-head">
        <h2>{copy.latestIssue}</h2>
        <Link to={withLang(`/news/${issue.date}`, lang)}>{copy.readIssue}</Link>
      </div>
      <p className="byline">{copy.issueLine(issue.date, formatWeekday(issue.date, lang), issue.issueNo, issue.itemIds.length, issue.incomplete)}</p>
      <div className="vert-grid">
        {copy.verticals.map((vertical) => {
          const rows = items.filter((item) => item.category === vertical.id);
          const visible = rows.slice(0, HOME_VERT_LIMIT);
          const overflow = rows.length - visible.length;
          return (
            <div key={vertical.id} className="home-vert">
              <h3>
                <span className="home-vert-name">{vertical.label}</span>
                <span className="home-vert-count">{copy.countItems(rows.length)}</span>
              </h3>
              <ol className="home-list">
                {visible.map((item, idx) => (
                  <li key={item.id} className="home-item">
                    <span className="home-idx" aria-hidden="true">{String(idx + 1).padStart(2, "0")}</span>
                    <p className={lang === "zh" && !hasCjk(item.title) ? "home-line latin" : "home-line"}>
                      {item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a> : item.title}
                    </p>
                  </li>
                ))}
              </ol>
              {overflow > 0 ? (
                <p className="home-vert-more">
                  <Link to={`${withLang(`/news/${issue.date}`, lang)}#v-${vertical.id}`}>
                    {copy.moreInVertical(overflow)}
                  </Link>
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="more-links"><Link to={withLang("/news", lang)}>{copy.archive}</Link></p>
    </section>
  );
}

function Featured({ episodes }: { episodes: EpisodeIndex[] }) {
  const { copy, lang } = useI18n();
  const summary = useEngageSummary();
  return (
    <section>
      <div className="rule-head">
        <h2>{copy.featured}</h2>
        <Link to={withLang("/podcasts", lang)}>{copy.allPodcasts}</Link>
      </div>
      {episodes.length === 0 ? <p className="notice">{copy.noRecentEpisodes}</p> : null}
      <div className="ep-list">
        {episodes.map((item) => <EpisodeRow key={item.slug} item={item} engage={summary[item.slug]} />)}
      </div>
    </section>
  );
}

function ShowRail({ shows }: { shows: ShowRecord[] }) {
  const { copy, lang } = useI18n();
  return (
    <section>
      <div className="rule-head">
        <h2>{copy.showsHeading}</h2>
        <Link to={withLang("/podcasts", lang)}>{copy.allShows}</Link>
      </div>
      <div className="show-rail">
        {shows.map((show) => (
          <Link className="show-card" key={show.showId} to={withLang(`/podcasts/shows/${show.showId}`, lang)}>
            <span className="sc-top">
              <strong className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</strong>
              <b>{copy.countEpisodes(show.episodeCount)}</b>
            </span>
            <em className="sc-sub">
              {[show.host || show.publisher, formatDay(show.latestDate, lang)].filter(Boolean).join(" · ")}
            </em>
          </Link>
        ))}
      </div>
    </section>
  );
}

const WEEKDAYS_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const WEEKDAYS_EN = ["M", "T", "W", "T", "F", "S", "S"];

function RecentIssues({ issues }: { issues: IssueRecord[] }) {
  const { copy, lang } = useI18n();
  const months = useMemo(() => {
    const uniq = [...new Set(issues.map((item) => item.date.slice(0, 7)))].sort((a, b) => b.localeCompare(a));
    return uniq;
  }, [issues]);
  const [monthIdx, setMonthIdx] = useState(0);
  const safeIdx = Math.min(monthIdx, Math.max(0, months.length - 1));
  const activeMonth = months[safeIdx] ?? "";

  const issueDates = useMemo(() => new Set(issues.map((item) => item.date)), [issues]);
  const latestDate = issues[0]?.date ?? "";

  const cells = useMemo(() => {
    if (!activeMonth) return [];
    const [yStr, mStr] = activeMonth.split("-");
    const year = Number(yStr);
    const month = Number(mStr);
    const first = new Date(Date.UTC(year, month - 1, 1));
    const leadBlanks = (first.getUTCDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const out: Array<{ key: string; date?: string; hasIssue?: boolean; isLatest?: boolean }> = [];
    for (let i = 0; i < leadBlanks; i += 1) {
      out.push({ key: `blank-${i}` });
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${yStr}-${mStr}-${String(day).padStart(2, "0")}`;
      out.push({
        key: iso,
        date: iso,
        hasIssue: issueDates.has(iso),
        isLatest: iso === latestDate,
      });
    }
    return out;
  }, [activeMonth, issueDates, latestDate]);

  const weekdays = lang === "en" ? WEEKDAYS_EN : WEEKDAYS_ZH;

  return (
    <section>
      <div className="rule-head">
        <h2>{copy.recentIssues}</h2>
        <Link to={withLang("/news", lang)}>{copy.allIssues}</Link>
      </div>
      {activeMonth ? (
        <div className="issue-cal">
          <div className="cal-head">
            <button
              type="button"
              className="cal-nav"
              disabled={safeIdx >= months.length - 1}
              aria-label={lang === "en" ? "Previous month" : "上个月"}
              onClick={() => setMonthIdx((i) => Math.min(months.length - 1, i + 1))}
            >
              ‹
            </button>
            <span className="cal-month">{formatMonth(`${activeMonth}-01`, lang)}</span>
            <button
              type="button"
              className="cal-nav"
              disabled={safeIdx <= 0}
              aria-label={lang === "en" ? "Next month" : "下个月"}
              onClick={() => setMonthIdx((i) => Math.max(0, i - 1))}
            >
              ›
            </button>
          </div>
          <div className="cal-grid" role="grid" aria-label={formatMonth(`${activeMonth}-01`, lang)}>
            {weekdays.map((wd, idx) => (
              <span key={`${wd}-${idx}`} className="cal-wd" aria-hidden="true">{wd}</span>
            ))}
            {cells.map((cell) => {
              if (!cell.date) return <span key={cell.key} className="cal-cell empty" aria-hidden="true" />;
              if (cell.hasIssue) {
                return (
                  <Link
                    key={cell.key}
                    className={cell.isLatest ? "cal-cell has-issue is-latest" : "cal-cell has-issue"}
                    to={withLang(`/news/${cell.date}`, lang)}
                    title={cell.date}
                    aria-label={cell.date}
                  />
                );
              }
              return <span key={cell.key} className="cal-cell no-issue" title={cell.date} aria-hidden="true" />;
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function withLang(path: string, lang: string) {
  return `${path}?lang=${lang}`;
}
