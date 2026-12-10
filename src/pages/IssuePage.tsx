import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { displaySource, issueItems } from "../catalog";
import { loadPodcasts } from "../data";
import { useI18n, verticalLabel } from "../i18n/context";
import { useCatalog } from "../i18n/useCatalog";
import { SearchResults } from "../SearchResults";
import { ExportImage } from "../share/ExportImage";
import { shareFilename, shareUrl } from "../share/capture";
import { NewsDigest } from "../share/bodies";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, formatWeekday, hasCjk, tone } from "../text";
import type { IssueRecord, NewsItem } from "../types";

const DENSITY_KEY = "hi-ai-news-density";

export function IssuePage() {
  const { date = "" } = useParams();
  const { copy, lang } = useI18n();
  const catalog = useCatalog();
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const focus = params.get("k") ?? "";
  const view = params.get("view") === "board" ? "board" : "list";
  const [density, setDensity] = useState<"compact" | "full">(() => initialDensity(params.get("density")));
  useTitle(date ? `${date} · ${copy.newsTitle}` : copy.newsTitle);

  useEffect(() => {
    const fromUrl = params.get("density");
    if (fromUrl === "compact" || fromUrl === "full") setDensity(fromUrl);
  }, [params]);

  if (query.trim()) return <SearchResults query={query} />;
  if (catalog.status === "error") return <p className="notice">{catalog.error}</p>;
  if (catalog.status !== "ready") return <p className="notice">{copy.opening}</p>;

  const ordered = [...catalog.issues].sort((a, b) => a.issueNo - b.issueNo);
  const issue = ordered.find((item) => item.date === date);
  if (!issue) {
    return <p className="notice journal">{copy.missingIssue} <Link to={`/news?lang=${lang}`}>{copy.archive}</Link></p>;
  }
  const previous = ordered.find((item) => item.issueNo === issue.issueNo - 1);
  const next = ordered.find((item) => item.issueNo === issue.issueNo + 1);
  const sameDay = podcasts.status === "ready" ? podcasts.data.filter((item) => item.date === issue.date) : [];

  function chooseDensity(nextDensity: "compact" | "full") {
    setDensity(nextDensity);
    localStorage.setItem(DENSITY_KEY, nextDensity);
    const updated = new URLSearchParams(params);
    updated.set("density", nextDensity);
    updated.set("lang", lang);
    setParams(updated, { replace: true });
  }

  function chooseView(nextView: "list" | "board") {
    const updated = new URLSearchParams(params);
    if (nextView === "list") updated.delete("view");
    else updated.set("view", nextView);
    updated.set("lang", lang);
    setParams(updated, { replace: true });
  }

  const anchors = (
    <div className="index" role="toolbar" aria-label={copy.colTopic}>
      {copy.verticals.map((vertical) => (
        <a key={vertical.id} href={`#v-${vertical.id}`}>
          <span>{vertical.label}</span>
          <span>{issue.counts[vertical.id] ?? 0}</span>
        </a>
      ))}
    </div>
  );
  const switches = (
    <div className="index" role="toolbar" aria-label={copy.headlines}>
      <button type="button" aria-pressed={density === "compact"} onClick={() => chooseDensity("compact")}>{copy.headlines}</button>
      <button type="button" aria-pressed={density === "full"} onClick={() => chooseDensity("full")}>{copy.summaries}</button>
      <button type="button" aria-pressed={view === "list"} onClick={() => chooseView("list")}>{copy.listView}</button>
      <button type="button" aria-pressed={view === "board"} onClick={() => chooseView("board")}>{copy.boardView}</button>
    </div>
  );

  return (
    <div className={view === "board" ? "journal wide" : "journal"}>
      <p className="back-row"><Link to={`/news?lang=${lang}`}>{copy.newsTitle}</Link></p>
      <h1>{copy.issueHeading(issue.issueNo)}</h1>
      <p className="byline">
        {issue.date} · {formatWeekday(issue.date, lang)} · {copy.countItems(issue.itemIds.length)}
        {issue.incomplete ? ` · ${copy.trialNote}` : ""}
      </p>
      <p className="deck">{copy.deduped}</p>
      <ExportImage
        filename={shareFilename(issue.date)}
        url={shareUrl(`/news/${issue.date}?lang=${lang}`)}
        kicker={`${copy.newsTitle} · ${issue.date}`}
        title={copy.issueHeading(issue.issueNo)}
        subtitle={copy.issueLine(issue.date, formatWeekday(issue.date, lang), issue.issueNo, issue.itemIds.length, issue.incomplete)}
      >
        <NewsDigest news={issueItems(issue, catalog.news)} copy={copy} />
      </ExportImage>
      {view === "board" ? anchors : null}
      {view === "board" ? switches : null}
      {view === "list" ? (
        <div className="layout">
          <aside className="side">
            {anchors}
            {switches}
          </aside>
          <div className="main">
            <IssueBody issue={issue} news={catalog.news} density={density} view={view} focus={focus} />
          </div>
        </div>
      ) : (
        <IssueBody issue={issue} news={catalog.news} density={density} view={view} focus={focus} />
      )}
      {sameDay.length ? (
        <p className="count-line">{copy.sameDayPodcasts(sameDay.length)} · <Link to={`/podcasts?lang=${lang}&view=list`}>{copy.openTimeline}</Link></p>
      ) : null}
      <nav className="issue-nav" aria-label={copy.prevIssue}>
        {previous ? <Link to={issueHref(previous, params, lang)}>{copy.prevIssue} · {formatDay(previous.date, lang)}</Link> : <span />}
        {next ? <Link to={issueHref(next, params, lang)}>{copy.nextIssue} · {formatDay(next.date, lang)}</Link> : <span />}
      </nav>
    </div>
  );
}

export function IssueBody({
  issue,
  news,
  density,
  view,
  focus = "",
}: {
  issue: IssueRecord;
  news: NewsItem[];
  density: "compact" | "full";
  view: "list" | "board";
  focus?: string;
}) {
  const { copy } = useI18n();
  const items = issueItems(issue, news);
  const groups = copy.verticals
    .map((vertical) => ({ ...vertical, items: items.filter((item) => item.category === vertical.id) }))
    .filter((group) => !focus || group.id === focus);

  if (view === "board") {
    return (
      <div className="board">
        {groups.map((group) => (
          <details key={group.id} id={`v-${group.id}`} open>
            <summary>{group.label}<span>{group.items.length}</span></summary>
            {group.items.map((item) => <NewsLine key={item.id} item={item} density="compact" board />)}
          </details>
        ))}
      </div>
    );
  }

  return (
    <>
      {groups.map((group) => (
        <section key={group.id} id={`v-${group.id}`}>
          <h2 className="day">{group.label} · {group.items.length}</h2>
          {group.items.map((item) => <NewsLine key={item.id} item={item} density={density} />)}
        </section>
      ))}
    </>
  );
}

function NewsLine({ item, density, board = false }: { item: NewsItem; density: "compact" | "full"; board?: boolean }) {
  const { copy } = useI18n();
  const source = displaySource(item.source);
  const title = item.url
    ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
    : item.title;
  if (board) {
    const cover = item.cover ? (
      <a className="cover" href={item.url || item.cover} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">
        <img src={item.cover} alt="" width={1200} height={675} loading="lazy" decoding="async" />
      </a>
    ) : null;
    return (
      <article className={item.cover ? "entry tight has-cover board-cell" : "entry tight"}>
        {cover}
        <h3 className={hasCjk(item.title) ? undefined : "latin"}>{title}</h3>
        <p className="meta">
          <span>{verticalLabel(copy, item.category)}</span>
          {source ? <span className="dot">{source}</span> : null}
        </p>
      </article>
    );
  }
  return (
    <article className={item.cover ? "nf-row has-thumb" : "nf-row"}>
      <div className="nf-body">
        <div className="nf-meta">
          <span className={`nf-tag ${tone(item.category)}`}>{verticalLabel(copy, item.category)}</span>
          {source ? <span className="nf-src">{source}</span> : null}
        </div>
        <h3 className={hasCjk(item.title) ? "nf-title" : "nf-title latin"}>{title}</h3>
        {density === "full" ? <p className="nf-sum">{item.summary.trim() || copy.noSummary}</p> : null}
      </div>
      {item.cover ? (
        <a className="nf-thumb" href={item.url || item.cover} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">
          <img src={item.cover} alt="" width={224} height={126} loading="lazy" decoding="async" />
        </a>
      ) : null}
    </article>
  );
}

function issueHref(issue: IssueRecord, params: URLSearchParams, lang: string) {
  const next = new URLSearchParams(params);
  next.delete("q");
  next.set("lang", lang);
  return `/news/${issue.date}?${next.toString()}`;
}

function initialDensity(param: string | null): "compact" | "full" {
  if (param === "full" || param === "compact") return param;
  try {
    return localStorage.getItem(DENSITY_KEY) === "full" ? "full" : "compact";
  } catch {
    return "compact";
  }
}
