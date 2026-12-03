import { useMemo } from "react";
import { Link } from "react-router-dom";
import { showOf, verticalLong } from "./catalog";
import { loadIssues, loadNews, loadPodcasts, loadShows } from "./data";
import { useLoad } from "./useLibrary";
import { formatDay, hasCjk, matchesQuery } from "./text";

export function SearchResults({ query }: { query: string }) {
  const news = useLoad(loadNews, "news");
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const shows = useLoad(loadShows, "shows");
  const issues = useLoad(loadIssues, "issues");
  const ready = news.status === "ready" && podcasts.status === "ready" && shows.status === "ready" && issues.status === "ready";

  const result = useMemo(() => {
    if (!ready) return null;
    const needle = query.trim();
    const showHits = shows.data.filter((item) => matchesQuery(needle, [item.name, item.host, item.publisher, item.blurb, item.showId]));
    const episodeHits = podcasts.data.filter((item) =>
      matchesQuery(needle, [item.displayTitle, item.title, item.summary, item.guest, showOf(item), item.host, item.category, item.series]),
    );
    const newsHits = news.data.filter((item) => matchesQuery(needle, [item.title, item.summary, item.source, item.category, verticalLong(item.category)]));
    const issueHits = issues.data.filter((issue) => {
      if (issue.date.includes(needle) || `第${issue.issueNo}期`.includes(needle.replace(/\s/g, ""))) return true;
      const numbered = /第\s*(\d+)\s*期/.exec(needle);
      return numbered ? Number(numbered[1]) === issue.issueNo : false;
    });
    return { showHits, episodeHits, newsHits, issueHits };
  }, [ready, query, shows, podcasts, news, issues]);

  if (news.status === "error" || podcasts.status === "error" || shows.status === "error" || issues.status === "error") {
    return <p className="notice">{news.error || podcasts.error || shows.error || issues.error}</p>;
  }
  if (!result || !ready) return <p className="notice">正在搜索。</p>;

  const issueNo = new Map(issues.data.map((item) => [item.date, item.issueNo]));
  const empty = result.showHits.length + result.episodeHits.length + result.newsHits.length + result.issueHits.length === 0;

  return (
    <div className="journal">
      <h1>「{query.trim()}」</h1>
      <p className="count-line">
        栏目 {result.showHits.length} · 单集 {result.episodeHits.length} · 资讯 {result.newsHits.length}
        {result.issueHits.length ? ` · 期次 ${result.issueHits.length}` : ""}
      </p>
      {empty ? <p className="notice">没有相符的栏目、单集或资讯。</p> : null}
      {result.issueHits.length ? (
        <section>
          <h2 className="shelf-name">期次</h2>
          {result.issueHits.map((issue) => (
            <Link className="issue-row" key={issue.date} to={`/news/${issue.date}?q=${encodeURIComponent(query)}`}>
              <strong>{issue.date} · 第 {issue.issueNo} 期</strong>
              <span>{issue.itemIds.length} 条</span>
            </Link>
          ))}
        </section>
      ) : null}
      {result.showHits.length ? (
        <section>
          <h2 className="shelf-name">栏目</h2>
          {result.showHits.map((show) => (
            <Link className="issue-row" key={show.showId} to={`/podcasts/shows/${show.showId}`}>
              <strong className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</strong>
              <span>{show.host || show.publisher} · {show.episodeCount} 期</span>
            </Link>
          ))}
        </section>
      ) : null}
      {result.episodeHits.length ? (
        <section>
          <h2 className="shelf-name">单集</h2>
          {result.episodeHits.slice(0, 12).map((item) => (
            <article className="entry" key={item.slug}>
              <p className="meta">
                <span>{showOf(item)}</span>
                <span className="dot">{verticalLong(item.category)}</span>
                {item.date ? <span className="dot">{formatDay(item.date)}</span> : null}
              </p>
              <h3 className={hasCjk(item.displayTitle) ? undefined : "latin"}>
                <Link to={`/podcasts/${item.slug}`}>{item.displayTitle}</Link>
              </h3>
            </article>
          ))}
        </section>
      ) : null}
      {result.newsHits.length ? (
        <section>
          <h2 className="shelf-name">资讯</h2>
          {result.newsHits.slice(0, 12).map((item) => (
            <article className="entry" key={item.id}>
              <p className="meta">
                <span>{verticalLong(item.category)}</span>
                <span className="dot">
                  <Link to={`/news/${item.date}`}>第 {issueNo.get(item.date) ?? ""} 期</Link>
                </span>
                {item.source ? <span className="dot">{item.source}</span> : null}
              </p>
              <h3 className={hasCjk(item.title) ? undefined : "latin"}>
                {item.url ? (
                  <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
                ) : (
                  item.title
                )}
              </h3>
            </article>
          ))}
        </section>
      ) : null}
    </div>
  );
}
