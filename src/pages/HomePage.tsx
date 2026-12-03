import { Link, useSearchParams } from "react-router-dom";
import { episodeTitle, issueItems, pickFeatured, showOf, topShows, VERTICALS, verticalLong } from "../catalog";
import { loadIssues, loadNews, loadPodcasts, loadShows } from "../data";
import { SearchResults } from "../SearchResults";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, formatWeekday, hasCjk } from "../text";
import type { EpisodeIndex, IssueRecord, NewsItem, ShowRecord } from "../types";

export function HomePage() {
  const news = useLoad(loadNews, "news");
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const shows = useLoad(loadShows, "shows");
  const issues = useLoad(loadIssues, "issues");
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  useTitle(query ? `搜索「${query}」 · AI 碎碎念` : "AI 碎碎念 · 每日资讯与深度播客");

  if (query.trim()) return <SearchResults query={query} />;
  if (news.status === "error" || podcasts.status === "error" || shows.status === "error" || issues.status === "error") {
    return <p className="notice">{news.error || podcasts.error || shows.error || issues.error}</p>;
  }
  if (news.status !== "ready" || podcasts.status !== "ready" || shows.status !== "ready" || issues.status !== "ready") {
    return <p className="notice">正在展开目录。</p>;
  }

  const latest = issues.data[0];
  const featured = pickFeatured(podcasts.data, 3);
  const shelf = topShows(shows.data, 8);
  const recent = issues.data.slice(0, 12);

  return (
    <div className="journal">
      <h1>AI 碎碎念</h1>
      <p className="deck">一份按日整理的早报，和按栏目收好的长访谈。</p>
      {latest ? <LatestIssue issue={latest} news={news.data} /> : <p className="notice">早报还没有放进来。</p>}
      <Featured episodes={featured} />
      <ShowRail shows={shelf} />
      <RecentIssues issues={recent} />
    </div>
  );
}

function LatestIssue({ issue, news }: { issue: IssueRecord; news: NewsItem[] }) {
  const items = issueItems(issue, news);
  return (
    <section>
      <div className="rule-head">
        <h2>最新一期</h2>
        <Link to={`/news/${issue.date}`}>阅读本期</Link>
      </div>
      <p className="byline">
        {issue.date} · {formatWeekday(issue.date)} · 第 {issue.issueNo} 期 · 共 {issue.itemIds.length} 条
        {issue.incomplete ? " · 试刊" : ""}
      </p>
      {VERTICALS.map((vertical) => {
        const rows = items.filter((item) => item.category === vertical.id);
        return (
          <div key={vertical.id} className="home-vert">
            <h3>
              {vertical.long}
              <span>{rows.length}</span>
            </h3>
            {rows.slice(0, 2).map((item) => (
              <p key={item.id} className={hasCjk(item.title) ? "home-line" : "home-line latin"}>
                {item.url ? (
                  <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
                ) : (
                  item.title
                )}
              </p>
            ))}
          </div>
        );
      })}
      <p className="more-links">
        <Link to="/news">往期目录</Link>
      </p>
    </section>
  );
}

function Featured({ episodes }: { episodes: EpisodeIndex[] }) {
  return (
    <section>
      <div className="rule-head">
        <h2>播客精选</h2>
        <Link to="/podcasts">全部播客</Link>
      </div>
      {episodes.length === 0 ? <p className="notice">最近两周还没有新的一集。</p> : null}
      {episodes.map((item) => (
        <article className="entry" key={item.slug}>
          <p className="meta">
            <Link to={item.showId ? `/podcasts/shows/${item.showId}` : "/podcasts"}>{showOf(item)}</Link>
            {item.host ? <span className="dot">{item.host}</span> : null}
            <span className="dot">{verticalLong(item.category)}</span>
            {item.date ? <span className="dot">{formatDay(item.date)}</span> : null}
          </p>
          <h3 className={hasCjk(episodeTitle(item)) ? undefined : "latin"}>
            <Link to={`/podcasts/${item.slug}`}>{episodeTitle(item)}</Link>
          </h3>
          {item.guest ? <p className="sum clamp">{item.guest}</p> : null}
        </article>
      ))}
    </section>
  );
}

function ShowRail({ shows }: { shows: ShowRecord[] }) {
  return (
    <section>
      <div className="rule-head">
        <h2>栏目</h2>
        <Link to="/podcasts">查看全部栏目</Link>
      </div>
      <div className="show-rail">
        {shows.map((show) => (
          <Link className="show-card" key={show.showId} to={`/podcasts/shows/${show.showId}`}>
            <strong className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</strong>
            <span>{show.host || show.publisher}</span>
            <em>{show.episodeCount} 期 · {formatDay(show.latestDate)}</em>
          </Link>
        ))}
      </div>
    </section>
  );
}

function RecentIssues({ issues }: { issues: IssueRecord[] }) {
  return (
    <section>
      <div className="rule-head">
        <h2>往期早报</h2>
        <Link to="/news">全部期数</Link>
      </div>
      <div className="issue-chips">
        {issues.map((issue) => (
          <Link key={issue.date} to={`/news/${issue.date}`}>
            <b>{issue.date.slice(5)}</b>
            <span>{issue.itemIds.length} 条</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
