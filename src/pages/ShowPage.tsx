import { Link, useParams, useSearchParams } from "react-router-dom";
import { episodeTitle, verticalOf } from "../catalog";
import { useI18n, verticalLabel } from "../i18n/context";
import { useCatalog } from "../i18n/useCatalog";
import { SearchResults } from "../SearchResults";
import { useTitle } from "../useLibrary";
import { formatDay, hasCjk } from "../text";

export function ShowPage() {
  const { showId = "" } = useParams();
  const { copy, lang } = useI18n();
  const catalog = useCatalog();
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  const topic = params.get("k") ?? "";
  const show = catalog.status === "ready" ? catalog.shows.find((item) => item.showId === showId) : undefined;
  useTitle(show ? `${show.name} · ${copy.podcastsTitle}` : copy.podcastsTitle);

  if (query.trim()) return <SearchResults query={query} />;
  if (catalog.status === "error") return <p className="notice">{catalog.error}</p>;
  if (catalog.status !== "ready") return <p className="notice">{copy.openingShows}</p>;
  if (!show) return <p className="notice journal">{copy.showMissing} <Link to={`/podcasts?lang=${lang}`}>{copy.backPodcasts}</Link></p>;

  const related = show.relatedShowIds.flatMap((id) => {
    const match = catalog.shows.find((item) => item.showId === id);
    return match ? [match] : [];
  });
  const episodes = catalog.podcasts
    .filter((item) => item.showId === show.showId && (!topic || verticalOf(item.category)?.id === topic))
    .sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="journal">
      <p className="back-row"><Link to={`/podcasts?lang=${lang}`}>{copy.backPodcasts}</Link></p>
      <h1 className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</h1>
      <p className="byline">
        {show.host ? `${show.host} · ` : ""}
        {show.publisher} · {copy.countEpisodes(show.episodeCount)}
      </p>
      <div className="layout">
        <aside className="side">
          {show.blurb ? <p className="deck">{show.blurb}</p> : null}
          {related.length ? (
            <p className="count-line">
              {copy.sameNetwork}
              {related.map((item) => (
                <span key={item.showId}> · <Link to={`/podcasts/shows/${item.showId}?lang=${lang}`}>{item.name}</Link></span>
              ))}
            </p>
          ) : null}
          <p className="count-line">{topic ? copy.topicCount(verticalLabel(copy, topic), episodes.length) : copy.allOfShow(episodes.length)}</p>
        </aside>
        <div className="main">
          <div className="entry-grid">
            {episodes.map((item) => (
              <article className="entry tight" key={item.slug}>
                <p className="meta">
                  <span>{formatDay(item.date, lang)}</span>
                  <span className="dot">{verticalLabel(copy, item.category)}</span>
                  {item.series ? <span className="dot">{item.series}</span> : null}
                </p>
                <h3 className={hasCjk(episodeTitle(item)) ? undefined : "latin"}>
                  <Link to={`/podcasts/${item.slug}?lang=${lang}`}>{episodeTitle(item)}</Link>
                </h3>
                {item.guest ? <p className="sum clamp">{item.guest}</p> : null}
              </article>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
