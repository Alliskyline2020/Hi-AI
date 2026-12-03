import { Link, useParams, useSearchParams } from "react-router-dom";
import { episodeTitle, verticalLong, verticalOf } from "../catalog";
import { loadPodcasts, loadShows } from "../data";
import { SearchResults } from "../SearchResults";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, hasCjk } from "../text";

export function ShowPage() {
  const { showId = "" } = useParams();
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const shows = useLoad(loadShows, "shows");
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  const topic = params.get("k") ?? "";

  const show = shows.status === "ready" ? shows.data.find((item) => item.showId === showId) : undefined;
  useTitle(show ? `${show.name} · 深度播客` : "栏目 · 深度播客");

  if (query.trim()) return <SearchResults query={query} />;
  if (podcasts.status === "error" || shows.status === "error") return <p className="notice">{podcasts.error || shows.error}</p>;
  if (podcasts.status !== "ready" || shows.status !== "ready") return <p className="notice">正在展开这个栏目。</p>;
  if (!show) return <p className="notice journal">没有这个栏目。回到 <Link to="/podcasts">深度播客</Link>。</p>;

  const related = show.relatedShowIds.flatMap((id) => {
    const match = shows.data.find((item) => item.showId === id);
    return match ? [match] : [];
  });
  const episodes = podcasts.data
    .filter((item) => item.showId === show.showId && (!topic || verticalOf(item.category)?.id === topic))
    .sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="journal">
      <p className="back-row">
        <Link to="/podcasts">深度播客</Link>
      </p>
      <h1 className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</h1>
      <p className="byline">
        {show.host ? `${show.host} · ` : ""}
        {show.publisher} · {show.episodeCount} 期
      </p>
      {show.blurb ? <p className="deck">{show.blurb}</p> : null}
      {related.length ? (
        <p className="count-line">
          同属一处
          {related.map((item, index) => (
            <span key={item.showId}>
              {index ? " · " : " · "}
              <Link to={`/podcasts/shows/${item.showId}`}>{item.name}</Link>
            </span>
          ))}
        </p>
      ) : null}
      <p className="count-line">{topic ? `${verticalLong(topic)} ${episodes.length} 期` : `全部 ${episodes.length} 期`}</p>
      {episodes.map((item) => (
        <article className="entry tight" key={item.slug}>
          <p className="meta">
            <span>{formatDay(item.date)}</span>
            <span className="dot">{verticalLong(item.category)}</span>
            {item.series ? <span className="dot">{item.series}</span> : null}
          </p>
          <h3 className={hasCjk(episodeTitle(item)) ? undefined : "latin"}>
            <Link to={`/podcasts/${item.slug}`}>{episodeTitle(item)}</Link>
          </h3>
          {item.guest ? <p className="sum clamp">{item.guest}</p> : null}
        </article>
      ))}
    </div>
  );
}
