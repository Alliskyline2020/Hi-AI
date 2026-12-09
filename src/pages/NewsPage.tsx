import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { displaySource, issueItems } from "../catalog";
import { useI18n, verticalLabel } from "../i18n/context";
import { useCatalog } from "../i18n/useCatalog";
import { IssueBody } from "./IssuePage";
import { SearchResults } from "../SearchResults";
import { useTitle } from "../useLibrary";
import { formatDay, formatWeekday, hasCjk, tone } from "../text";
import type { IssueRecord, NewsItem } from "../types";

const DENSITY_KEY = "hi-ai-news-feed-density";
const INITIAL_DAYS = 14;

export function NewsPage() {
  const { copy, lang } = useI18n();
  const catalog = useCatalog();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const focus = params.get("k") ?? "";
  const view = params.get("view") === "board" ? "board" : "feed";
  const [density, setDensity] = useState<"compact" | "full">(() => {
    try {
      return localStorage.getItem(DENSITY_KEY) === "compact" ? "compact" : "full";
    } catch {
      return "full";
    }
  });
  const [showAllDays, setShowAllDays] = useState(false);
  useTitle(`${copy.newsTitle} · ${copy.brand}`);

  if (query.trim()) return <SearchResults query={query} />;
  if (catalog.status === "error") return <p className="notice">{catalog.error}</p>;

  function choose(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value) next.delete(key);
    else next.set(key, value);
    next.set("lang", lang);
    setParams(next, { replace: true });
  }

  function chooseDensity(next: "compact" | "full") {
    setDensity(next);
    try {
      localStorage.setItem(DENSITY_KEY, next);
    } catch {
      /* ignore */
    }
  }

  const latest = catalog.status === "ready" ? catalog.issues[0] : undefined;

  return (
    <div className={view === "board" ? "journal wide" : "journal"}>
      <h1>{copy.newsTitle}</h1>
      <p className="deck">{copy.newsDeck}</p>
      <div className="pod-bar news-bar">
        <div className="index" role="toolbar" aria-label={copy.colTopic}>
          <button type="button" aria-pressed={!focus} onClick={() => choose("k", "")}>{copy.allTopics}</button>
          {copy.verticals.map((vertical) => (
            <button key={vertical.id} type="button" aria-pressed={focus === vertical.id} onClick={() => choose("k", vertical.id)}>
              {vertical.label}
            </button>
          ))}
        </div>
        <div className="index view-switch" role="toolbar" aria-label={copy.viewArchive}>
          {view === "feed" ? (
            <>
              <button type="button" aria-pressed={density === "compact"} onClick={() => chooseDensity("compact")}>{copy.headlines}</button>
              <button type="button" aria-pressed={density === "full"} onClick={() => chooseDensity("full")}>{copy.summaries}</button>
            </>
          ) : null}
          <button type="button" aria-pressed={view === "feed"} onClick={() => choose("view", "")}>{copy.listView}</button>
          <button type="button" aria-pressed={view === "board"} onClick={() => choose("view", "board")}>{copy.viewBoard}</button>
        </div>
      </div>

      {catalog.status !== "ready" ? <p className="notice">{copy.opening}</p> : null}

      {catalog.status === "ready" && view === "feed" ? (
        <DailyFeed
          issues={catalog.issues}
          news={catalog.news}
          focus={focus}
          density={density}
          showAllDays={showAllDays}
          onShowAll={() => setShowAllDays(true)}
        />
      ) : null}

      {catalog.status === "ready" && latest && view === "board" ? (
        <>
          <p className="byline">
            {copy.boardLatest} · <Link to={`/news/${latest.date}?lang=${lang}`}>{copy.issueHeading(latest.issueNo)} {latest.date}</Link>
          </p>
          <IssueBody issue={latest} news={catalog.news} density="compact" view="board" focus={focus} />
        </>
      ) : null}
    </div>
  );
}

const VERTICAL_ORDER: Record<string, number> = { AI: 0, 科技: 1, 金融: 2, 军事: 3 };

function DailyFeed({
  issues,
  news,
  focus,
  density,
  showAllDays,
  onShowAll,
}: {
  issues: IssueRecord[];
  news: NewsItem[];
  focus: string;
  density: "compact" | "full";
  showAllDays: boolean;
  onShowAll: () => void;
}) {
  const { copy, lang } = useI18n();
  const sortedIssues = [...issues].sort((a, b) => b.date.localeCompare(a.date));
  const dayBlocks = sortedIssues
    .map((issue) => {
      const items = issueItems(issue, news)
        .filter((item) => !focus || item.category === focus)
        .sort((a, b) => (VERTICAL_ORDER[a.category] ?? 9) - (VERTICAL_ORDER[b.category] ?? 9));
      return { issue, items };
    })
    .filter((block) => block.items.length > 0);

  const visibleBlocks = showAllDays ? dayBlocks : dayBlocks.slice(0, INITIAL_DAYS);
  const hiddenCount = dayBlocks.length - visibleBlocks.length;

  return (
    <div className="news-feed">
      <p className="count-line">
        {copy.issueCount(dayBlocks.length)}
        {focus ? ` · ${copy.onlyTopic(copy.verticals.find((item) => item.id === focus)?.label ?? focus)}` : ""}
      </p>
      {visibleBlocks.map(({ issue, items }) => (
        <section className="news-day" key={issue.date}>
          <header className="news-day-head">
            <h2>
              <time dateTime={issue.date}>{formatDay(issue.date, lang)}</time>
              <span className="news-day-sub">
                {formatWeekday(issue.date, lang)} · {copy.countItems(items.length)}
              </span>
            </h2>
            <Link className="news-day-link" to={`/news/${issue.date}?lang=${lang}`}>
              {copy.issueHeading(issue.issueNo)} →
            </Link>
          </header>
          <div className="news-day-list">
            {items.map((item) => (
              <NewsFeedRow key={item.id} item={item} density={density} />
            ))}
          </div>
        </section>
      ))}
      {hiddenCount > 0 ? (
        <button type="button" className="news-more-btn" onClick={onShowAll}>
          {lang === "en" ? `Show ${hiddenCount} earlier days` : `展开更早的 ${hiddenCount} 天`}
        </button>
      ) : null}
    </div>
  );
}

function NewsFeedRow({ item, density }: { item: NewsItem; density: "compact" | "full" }) {
  const { copy } = useI18n();
  const source = displaySource(item.source);
  const vLabel = verticalLabel(copy, item.category);
  const vTone = tone(item.category);
  const headline = item.url ? (
    <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
  ) : (
    item.title
  );

  return (
    <article className={item.cover ? "nf-row has-thumb" : "nf-row"}>
      <div className="nf-body">
        <div className="nf-meta">
          <span className={`nf-tag ${vTone}`}>{vLabel}</span>
          {source ? <span className="nf-src">{source}</span> : null}
        </div>
        <h3 className={hasCjk(item.title) ? "nf-title" : "nf-title latin"}>{headline}</h3>
        {density === "full" && item.summary?.trim() ? <p className="nf-sum">{item.summary.trim()}</p> : null}
      </div>
      {item.cover ? (
        <a className="nf-thumb" href={item.url || item.cover} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">
          <img src={item.cover} alt="" width={224} height={126} loading="lazy" decoding="async" />
        </a>
      ) : null}
    </article>
  );
}
