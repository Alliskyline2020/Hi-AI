import { Link, useSearchParams } from "react-router-dom";
import { episodeTitle, SHELVES, showOf, VERTICALS, verticalLong, verticalOf } from "../catalog";
import { loadPodcasts, loadShows } from "../data";
import { SearchResults } from "../SearchResults";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, hasCjk } from "../text";
import type { EpisodeIndex, ShowRecord } from "../types";

export function PodcastsPage() {
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const shows = useLoad(loadShows, "shows");
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const topic = params.get("k") ?? "";
  const view = params.get("view") === "list" ? "list" : "board";
  useTitle("深度播客 · AI 碎碎念");

  if (query.trim()) return <SearchResults query={query} />;
  if (podcasts.status === "error" || shows.status === "error") return <p className="notice">{podcasts.error || shows.error}</p>;

  function choose(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  const episodes = podcasts.status === "ready" ? podcasts.data.filter((item) => !topic || verticalOf(item.category)?.id === topic) : [];
  const visibleShows = shows.status === "ready"
    ? shows.data
        .map((show) => ({ show, episodes: episodes.filter((item) => item.showId === show.showId) }))
        .filter((row) => row.episodes.length > 0)
        .sort((a, b) => b.episodes.length - a.episodes.length || b.show.latestDate.localeCompare(a.show.latestDate))
    : [];

  return (
    <div className={view === "list" ? "journal wide" : "journal"}>
      <h1>深度播客</h1>
      <p className="deck">先按栏目和主持浏览。主题只是再筛一层，不拆开同一个栏目。</p>
      <div className="index" role="toolbar" aria-label="播客视图">
        <button type="button" aria-pressed={view === "board"} onClick={() => choose("view", "")}>栏目看板</button>
        <button type="button" aria-pressed={view === "list"} onClick={() => choose("view", "list")}>时间线列表</button>
      </div>
      <div className="index" role="toolbar" aria-label="主题">
        <button type="button" aria-pressed={!topic} onClick={() => choose("k", "")}>全部</button>
        {VERTICALS.map((vertical) => (
          <button key={vertical.id} type="button" aria-pressed={topic === vertical.id} onClick={() => choose("k", vertical.id)}>
            {vertical.long}
          </button>
        ))}
      </div>
      {podcasts.status !== "ready" || shows.status !== "ready" ? <p className="notice">正在展开栏目。</p> : null}
      {podcasts.status === "ready" && shows.status === "ready" && view === "board" ? (
        <ShowBoard rows={visibleShows} topic={topic} />
      ) : null}
      {podcasts.status === "ready" && view === "list" ? <Timeline episodes={episodes} /> : null}
    </div>
  );
}

function ShowBoard({ rows, topic }: { rows: Array<{ show: ShowRecord; episodes: EpisodeIndex[] }>; topic: string }) {
  return (
    <>
      {SHELVES.map((shelf) => {
        const group = rows.filter((row) => row.show.shelf === shelf);
        if (group.length === 0) return null;
        return (
          <section key={shelf}>
            <h2 className="shelf-name">{shelf}</h2>
            <div className="show-grid">
              {group.map(({ show, episodes }) => {
                const latest = [...episodes].sort((a, b) => b.date.localeCompare(a.date))[0];
                return (
                  <Link className="show-line" key={show.showId} to={`/podcasts/shows/${show.showId}${topic ? `?k=${encodeURIComponent(topic)}` : ""}`}>
                    <strong className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</strong>
                    <span>{[show.host, show.publisher].filter(Boolean).join(" · ")}</span>
                    <em>
                      {topic ? `${episodes.length} 期在此主题` : `${show.episodeCount} 期`}
                      {latest ? ` · ${formatDay(latest.date)}` : ""}
                      {latest ? ` · ${episodeTitle(latest)}` : ""}
                    </em>
                    {show.series?.length ? <i>{show.series.join(" · ")}</i> : null}
                  </Link>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}

function Timeline({ episodes }: { episodes: EpisodeIndex[] }) {
  const rows = [...episodes].sort((a, b) => b.date.localeCompare(a.date) || a.displayTitle.localeCompare(b.displayTitle, "zh"));
  return (
    <div className="timeline-wrap">
      <p className="count-line">{rows.length} 期</p>
      <table className="timeline">
        <thead>
          <tr>
            <th>日期</th>
            <th>栏目</th>
            <th>标题</th>
            <th>嘉宾</th>
            <th>主题</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.slug}>
              <td>{item.date.slice(5)}</td>
              <td>{item.showId ? <Link to={`/podcasts/shows/${item.showId}`}>{showOf(item)}</Link> : showOf(item)}</td>
              <td className={hasCjk(episodeTitle(item)) ? undefined : "latin"}>
                <Link to={`/podcasts/${item.slug}`}>{episodeTitle(item)}</Link>
                {item.series ? <i className="series-tag">{item.series}</i> : null}
              </td>
              <td>{item.guest}</td>
              <td>{verticalLong(item.category)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
