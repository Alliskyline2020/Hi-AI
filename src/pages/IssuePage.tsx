import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { displaySource, issueItems, VERTICALS, verticalLong } from "../catalog";
import { loadIssues, loadNews, loadPodcasts } from "../data";
import { SearchResults } from "../SearchResults";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, formatWeekday, hasCjk } from "../text";
import type { IssueRecord, NewsItem } from "../types";

const DENSITY_KEY = "hi-ai-news-density";

export function IssuePage() {
  const { date = "" } = useParams();
  const news = useLoad(loadNews, "news");
  const issues = useLoad(loadIssues, "issues");
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const focus = params.get("k") ?? "";
  const view = params.get("view") === "board" ? "board" : "list";
  const [density, setDensity] = useState<"compact" | "full">(() => initialDensity(params.get("density")));
  useTitle(date ? `${date} · 每日资讯` : "每日资讯");

  useEffect(() => {
    const fromUrl = params.get("density");
    if (fromUrl === "compact" || fromUrl === "full") setDensity(fromUrl);
  }, [params]);

  if (query.trim()) return <SearchResults query={query} />;
  if (news.status === "error" || issues.status === "error") return <p className="notice">{news.error || issues.error}</p>;
  if (news.status !== "ready" || issues.status !== "ready") return <p className="notice">正在展开这一期。</p>;

  const ordered = [...issues.data].sort((a, b) => a.issueNo - b.issueNo);
  const issue = ordered.find((item) => item.date === date);
  if (!issue) return <p className="notice journal">没有这一期。回到 <Link to="/news">往期目录</Link>。</p>;
  const previous = ordered.find((item) => item.issueNo === issue.issueNo - 1);
  const next = ordered.find((item) => item.issueNo === issue.issueNo + 1);
  const sameDay = podcasts.status === "ready" ? podcasts.data.filter((item) => item.date === issue.date) : [];

  function chooseDensity(nextDensity: "compact" | "full") {
    setDensity(nextDensity);
    localStorage.setItem(DENSITY_KEY, nextDensity);
    const updated = new URLSearchParams(params);
    updated.set("density", nextDensity);
    setParams(updated, { replace: true });
  }

  function chooseView(nextView: "list" | "board") {
    const updated = new URLSearchParams(params);
    if (nextView === "list") updated.delete("view");
    else updated.set("view", nextView);
    setParams(updated, { replace: true });
  }

  return (
    <div className={view === "board" ? "journal wide" : "journal"}>
      <p className="back-row">
        <Link to="/news">每日资讯</Link>
      </p>
      <h1>第 {issue.issueNo} 期</h1>
      <p className="byline">
        {issue.date} · {formatWeekday(issue.date)} · 共 {issue.itemIds.length} 条
        {issue.incomplete ? " · 试刊，条数不完整" : ""}
      </p>
      <p className="deck">同一件事只留一条。点开标题会在新标签打开来源。</p>
      <div className="index" role="toolbar" aria-label="本期板块">
        {VERTICALS.map((vertical) => (
          <a key={vertical.id} href={`#v-${vertical.id}`}>
            {vertical.long} {issue.counts[vertical.id] ?? 0}
          </a>
        ))}
      </div>
      <div className="index" role="toolbar" aria-label="阅读密度">
        <button type="button" aria-pressed={density === "compact"} onClick={() => chooseDensity("compact")}>只看标题</button>
        <button type="button" aria-pressed={density === "full"} onClick={() => chooseDensity("full")}>展开摘要</button>
        <button type="button" aria-pressed={view === "list"} onClick={() => chooseView("list")}>列表</button>
        <button type="button" aria-pressed={view === "board"} onClick={() => chooseView("board")}>看板</button>
      </div>
      <IssueBody issue={issue} news={news.data} density={density} view={view} focus={focus} />
      {sameDay.length ? (
        <p className="count-line">
          这一天还有 {sameDay.length} 期播客 · <Link to={`/podcasts?view=list`}>去时间线</Link>
        </p>
      ) : null}
      <nav className="issue-nav" aria-label="前后期">
        {previous ? <Link to={issueHref(previous, params)}>上一期 · {formatDay(previous.date)}</Link> : <span />}
        {next ? <Link to={issueHref(next, params)}>下一期 · {formatDay(next.date)}</Link> : <span />}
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
  const items = issueItems(issue, news);
  const groups = VERTICALS.map((vertical) => ({
    ...vertical,
    items: items.filter((item) => item.category === vertical.id),
  })).filter((group) => !focus || group.id === focus);

  if (view === "board") {
    return (
      <div className="board">
        {groups.map((group) => (
          <details key={group.id} id={`v-${group.id}`} open>
            <summary>
              {group.long}
              <span>{group.items.length}</span>
            </summary>
            {group.items.map((item) => (
              <NewsLine key={item.id} item={item} density="compact" />
            ))}
          </details>
        ))}
      </div>
    );
  }

  return (
    <>
      {groups.map((group) => (
        <section key={group.id} id={`v-${group.id}`}>
          <h2 className="day">{group.long} · {group.items.length}</h2>
          {group.items.map((item) => (
            <NewsLine key={item.id} item={item} density={density} />
          ))}
        </section>
      ))}
    </>
  );
}

function NewsLine({ item, density }: { item: NewsItem; density: "compact" | "full" }) {
  const source = displaySource(item.source);
  return (
    <article className="entry tight">
      <h3 className={hasCjk(item.title) ? undefined : "latin"}>
        {item.url ? (
          <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
        ) : (
          item.title
        )}
      </h3>
      <p className="meta">
        <span>{verticalLong(item.category)}</span>
        {source ? <span className="dot">{source}</span> : null}
      </p>
      {density === "full" ? <p className="sum">{item.summary.trim() || "暂无摘要"}</p> : null}
    </article>
  );
}

function issueHref(issue: IssueRecord, params: URLSearchParams) {
  const next = new URLSearchParams(params);
  next.delete("q");
  const search = next.toString();
  return search ? `/news/${issue.date}?${search}` : `/news/${issue.date}`;
}

function initialDensity(param: string | null): "compact" | "full" {
  if (param === "full" || param === "compact") return param;
  try {
    return localStorage.getItem(DENSITY_KEY) === "full" ? "full" : "compact";
  } catch {
    return "compact";
  }
}
