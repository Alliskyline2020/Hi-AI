import { useMemo } from "react";
import { Link } from "react-router-dom";
import { showOf } from "./catalog";
import { useI18n, verticalLabel } from "./i18n/context";
import { searchEpisode, searchNews, useCatalog } from "./i18n/useCatalog";
import { formatDay, hasCjk, matchesQuery } from "./text";

export function SearchResults({ query }: { query: string }) {
  const { copy, lang } = useI18n();
  const catalog = useCatalog();
  const needle = query.trim();

  const result = useMemo(() => {
    if (catalog.status !== "ready") return null;
    const showHits = catalog.shows.filter((item) => matchesQuery(needle, [item.name, item.host, item.publisher, item.blurb, item.showId]));
    const episodeHits = catalog.podcastsRaw.filter((item) => matchesQuery(needle, searchEpisode(item, catalog.indexEn, catalog.showsEn)));
    const newsHits = catalog.newsRaw.filter((item) => matchesQuery(needle, searchNews(item, catalog.newsEn)));
    const issueHits = catalog.issues.filter((issue) => {
      if (issue.date.includes(needle)) return true;
      const compact = needle.replace(/\s/g, "");
      if (`第${issue.issueNo}期`.includes(compact) || `issue#${issue.issueNo}`.includes(compact.toLowerCase())) return true;
      const numbered = /(?:第\s*|#\s*)(\d+)/.exec(needle);
      return numbered ? Number(numbered[1]) === issue.issueNo : false;
    });
    return { showHits, episodeHits, newsHits, issueHits };
  }, [catalog, needle]);

  if (catalog.status === "error") return <p className="notice">{catalog.error}</p>;
  if (!result || catalog.status !== "ready") return <p className="notice">{copy.loading}</p>;

  const titles = new Map(catalog.podcasts.map((item) => [item.slug, item.displayTitle]));
  const newsTitles = new Map(catalog.news.map((item) => [item.id, item.title]));
  const issueNo = new Map(catalog.issues.map((item) => [item.date, item.issueNo]));
  const empty = result.showHits.length + result.episodeHits.length + result.newsHits.length + result.issueHits.length === 0;

  return (
    <div className="journal search">
      <h1>{lang === "en" ? `“${needle}”` : `「${needle}」`}</h1>
      <p className="count-line">{copy.searchCount(result.showHits.length, result.episodeHits.length, result.newsHits.length, result.issueHits.length)}</p>
      {empty ? <p className="notice">{copy.searchEmpty}</p> : null}
      {result.issueHits.length ? (
        <section>
          <h2 className="shelf-name">{copy.groupIssues}</h2>
          {result.issueHits.map((issue) => (
            <Link className="issue-row" key={issue.date} to={`/news/${issue.date}?lang=${lang}&q=${encodeURIComponent(needle)}`}>
              <strong>{copy.issueHeading(issue.issueNo)} · {issue.date}</strong>
              <span>{copy.countItems(issue.itemIds.length)}</span>
            </Link>
          ))}
        </section>
      ) : null}
      {result.showHits.length ? (
        <section>
          <h2 className="shelf-name">{copy.groupShows}</h2>
          {result.showHits.map((show) => (
            <Link className="issue-row" key={show.showId} to={`/podcasts/shows/${show.showId}?lang=${lang}`}>
              <strong className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</strong>
              <span>{show.host || show.publisher} · {copy.countEpisodes(show.episodeCount)}</span>
            </Link>
          ))}
        </section>
      ) : null}
      {result.episodeHits.length ? (
        <section>
          <h2 className="shelf-name">{copy.groupEpisodes}</h2>
          {result.episodeHits.slice(0, 12).map((item) => {
            const title = titles.get(item.slug) || item.displayTitle;
            return (
              <article className="entry" key={item.slug}>
                <p className="meta">
                  <span>{showOf(catalog.podcasts.find((row) => row.slug === item.slug) || item)}</span>
                  <span className="dot">{verticalLabel(copy, item.category)}</span>
                  {item.date ? <span className="dot">{formatDay(item.date, lang)}</span> : null}
                </p>
                <h3 className={hasCjk(title) ? undefined : "latin"}>
                  <Link to={`/podcasts/${item.slug}?lang=${lang}`}>{title}</Link>
                </h3>
              </article>
            );
          })}
        </section>
      ) : null}
      {result.newsHits.length ? (
        <section>
          <h2 className="shelf-name">{copy.groupNews}</h2>
          {result.newsHits.slice(0, 12).map((item) => {
            const title = newsTitles.get(item.id) || item.title;
            return (
              <article className="entry" key={item.id}>
                <p className="meta">
                  <span>{verticalLabel(copy, item.category)}</span>
                  <span className="dot"><Link to={`/news/${item.date}?lang=${lang}`}>{copy.issueHeading(issueNo.get(item.date) ?? 0)}</Link></span>
                  {item.source ? <span className="dot">{item.source}</span> : null}
                </p>
                <h3 className={hasCjk(title) ? undefined : "latin"}>
                  {item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">{title}</a> : title}
                </h3>
              </article>
            );
          })}
        </section>
      ) : null}
    </div>
  );
}
