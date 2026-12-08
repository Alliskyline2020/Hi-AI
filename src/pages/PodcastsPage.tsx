import { Link, useSearchParams } from "react-router-dom";
import { episodeTitle, showOf, verticalOf } from "../catalog";
import { useI18n, verticalLabel } from "../i18n/context";
import { useCatalog } from "../i18n/useCatalog";
import { SearchResults } from "../SearchResults";
import { useTitle } from "../useLibrary";
import { formatDay, hasCjk } from "../text";
import type { EpisodeIndex, ShowRecord } from "../types";

export function PodcastsPage() {
  const { copy, lang } = useI18n();
  const catalog = useCatalog();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const topic = params.get("k") ?? "";
  const view = params.get("view") === "list" ? "list" : "board";
  useTitle(`${copy.podcastsTitle} · ${copy.brand}`);

  if (query.trim()) return <SearchResults query={query} />;
  if (catalog.status === "error") return <p className="notice">{catalog.error}</p>;

  function choose(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value) next.delete(key);
    else next.set(key, value);
    next.set("lang", lang);
    setParams(next, { replace: true });
  }

  const episodes = catalog.status === "ready" ? catalog.podcasts.filter((item) => !topic || verticalOf(item.category)?.id === topic) : [];
  const visibleShows = catalog.status === "ready"
    ? catalog.shows
        .map((show) => ({ show, episodes: episodes.filter((item) => item.showId === show.showId) }))
        .filter((row) => row.episodes.length > 0)
        .sort((a, b) => b.episodes.length - a.episodes.length || b.show.latestDate.localeCompare(a.show.latestDate))
    : [];

  const topicToolbar = (
    <div className="index" role="toolbar" aria-label={copy.colTopic}>
      <button type="button" aria-pressed={!topic} onClick={() => choose("k", "")}>{copy.allTopics}</button>
      {copy.verticals.map((vertical) => (
        <button key={vertical.id} type="button" aria-pressed={topic === vertical.id} onClick={() => choose("k", vertical.id)}>
          {vertical.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className={view === "list" ? "journal wide" : "journal"}>
      <h1>{copy.podcastsTitle}</h1>
      <p className="deck">{copy.podcastsDeck}</p>
      <div className="pod-bar">
        {topicToolbar}
        <div className="index view-switch" role="toolbar" aria-label={copy.showBoard}>
          <button type="button" aria-pressed={view === "board"} onClick={() => choose("view", "")}>{copy.showBoard}</button>
          <button type="button" aria-pressed={view === "list"} onClick={() => choose("view", "list")}>{copy.timeline}</button>
        </div>
      </div>
      {catalog.status !== "ready" ? <p className="notice">{copy.openingShows}</p> : null}
      {catalog.status === "ready" && view === "board" ? <ShowBoard rows={visibleShows} topic={topic} /> : null}
      {catalog.status === "ready" && view === "list" ? <Timeline episodes={episodes} /> : null}
    </div>
  );
}

function ShowBoard({ rows, topic }: { rows: Array<{ show: ShowRecord; episodes: EpisodeIndex[] }>; topic: string }) {
  const { copy, lang } = useI18n();
  return (
    <>
      {copy.shelves.map((shelf) => {
        const group = rows.filter((row) => row.show.shelf === shelf);
        if (group.length === 0) return null;
        return (
          <section key={shelf}>
            <h2 className="shelf-name">{shelf}<span>{group.length}</span></h2>
            <div className="show-tiles">
              {group.map(({ show, episodes }) => {
                const latest = [...episodes].sort((a, b) => b.date.localeCompare(a.date))[0];
                return (
                  <Link className="show-tile" key={show.showId} to={`/podcasts/shows/${show.showId}?lang=${lang}${topic ? `&k=${encodeURIComponent(topic)}` : ""}`}>
                    <span className="st-head">
                      <strong className={hasCjk(show.name) ? undefined : "latin"}>{show.name}</strong>
                      <b>{copy.countEpisodes(topic ? episodes.length : show.episodeCount)}</b>
                    </span>
                    <span className="st-host">{[show.host, show.publisher].filter((v, i, arr) => v && arr.indexOf(v) === i).join(" · ")}</span>
                    {latest ? (
                      <span className="st-latest">
                        <small>{copy.latestLabel} · {formatDay(latest.date, lang)}</small>
                        <em>{episodeTitle(latest)}</em>
                      </span>
                    ) : null}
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
  const { copy, lang } = useI18n();
  const rows = [...episodes].sort((a, b) => b.date.localeCompare(a.date) || a.displayTitle.localeCompare(b.displayTitle, lang === "en" ? "en" : "zh"));
  return (
    <div className="timeline-wrap">
      <p className="count-line">{copy.countEpisodes(rows.length)}</p>
      <table className="timeline">
        <thead>
          <tr>
            <th>{copy.colDate}</th>
            <th>{copy.colShow}</th>
            <th>{copy.colTitle}</th>
            <th>{copy.colGuest}</th>
            <th>{copy.colTopic}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.slug}>
              <td>{item.date.slice(5)}</td>
              <td>{item.showId ? <Link to={`/podcasts/shows/${item.showId}?lang=${lang}`}>{showOf(item)}</Link> : showOf(item)}</td>
              <td className={hasCjk(episodeTitle(item)) ? undefined : "latin"}>
                <Link to={`/podcasts/${item.slug}?lang=${lang}`}>{episodeTitle(item)}</Link>
                {item.series ? <i className="series-tag">{item.series}</i> : null}
              </td>
              <td>{item.guest}</td>
              <td>{verticalLabel(copy, item.category)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
