import { Link, useSearchParams } from "react-router-dom";
import { issueItems, pickFeatured, topShows } from "../catalog";
import { useI18n } from "../i18n/context";
import { useCatalog } from "../i18n/useCatalog";
import { SearchResults } from "../SearchResults";
import { EpisodeRow } from "../EpisodeRow";
import { useTitle } from "../useLibrary";
import { formatDay, formatWeekday, hasCjk } from "../text";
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
  const recent = catalog.issues.slice(0, 12);

  return (
    <div className="journal">
      <h1 className="deck">{copy.homeDeck}</h1>
      <div className="layout">
        <div className="main">
          {latest ? <LatestIssue issue={latest} news={catalog.news} /> : <p className="notice">{copy.empty}</p>}
          <Featured episodes={featured} />
        </div>
        <aside className="side">
          <ShowRail shows={shelf} />
          <RecentIssues issues={recent} />
        </aside>
      </div>
    </div>
  );
}

function LatestIssue({ issue, news }: { issue: IssueRecord; news: NewsItem[] }) {
  const { copy, lang } = useI18n();
  const items = issueItems(issue, news);
  return (
    <section>
      <div className="rule-head">
        <h2>{copy.latestIssue}</h2>
        <Link to={withLang(`/news/${issue.date}`, lang)}>{copy.readIssue}</Link>
      </div>
      <p className="byline">{copy.issueLine(issue.date, formatWeekday(issue.date, lang), issue.issueNo, issue.itemIds.length, issue.incomplete)}</p>
      <div className="vert-grid">
        {copy.verticals.map((vertical) => {
          const rows = items.filter((item) => item.category === vertical.id);
          return (
            <div key={vertical.id} className="home-vert">
              <h3>
                {vertical.label}
                <span>{rows.length}</span>
              </h3>
              {rows.slice(0, 2).map((item) => (
                <p key={item.id} className={hasCjk(item.title) ? "home-line" : "home-line latin"}>
                  {item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a> : item.title}
                </p>
              ))}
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
  return (
    <section>
      <div className="rule-head">
        <h2>{copy.featured}</h2>
        <Link to={withLang("/podcasts", lang)}>{copy.allPodcasts}</Link>
      </div>
      {episodes.length === 0 ? <p className="notice">{copy.noRecentEpisodes}</p> : null}
      <div className="ep-list">
        {episodes.map((item) => <EpisodeRow key={item.slug} item={item} />)}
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
            <strong className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</strong>
            <span>{show.host || show.publisher}</span>
            <em>{copy.countEpisodes(show.episodeCount)} · {formatDay(show.latestDate, lang)}</em>
          </Link>
        ))}
      </div>
    </section>
  );
}

function RecentIssues({ issues }: { issues: IssueRecord[] }) {
  const { copy, lang } = useI18n();
  return (
    <section>
      <div className="rule-head">
        <h2>{copy.recentIssues}</h2>
        <Link to={withLang("/news", lang)}>{copy.allIssues}</Link>
      </div>
      <div className="issue-chips">
        {issues.map((issue) => (
          <Link key={issue.date} to={withLang(`/news/${issue.date}`, lang)}>
            <b>{issue.date.slice(5)}</b>
            <span>{copy.countItems(issue.itemIds.length)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function withLang(path: string, lang: string) {
  return `${path}?lang=${lang}`;
}
