import { Link, useSearchParams } from "react-router-dom";
import { issueItems, monthLabel, VERTICALS, verticalLong } from "../catalog";
import { loadIssues, loadNews } from "../data";
import { IssueBody } from "./IssuePage";
import { SearchResults } from "../SearchResults";
import { useLoad, useTitle } from "../useLibrary";
import { formatWeekday } from "../text";
import type { IssueRecord, NewsItem } from "../types";

export function NewsPage() {
  const news = useLoad(loadNews, "news");
  const issues = useLoad(loadIssues, "issues");
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const focus = params.get("k") ?? "";
  const view = params.get("view") === "board" ? "board" : "archive";
  useTitle("每日资讯 · AI 碎碎念");

  if (query.trim()) return <SearchResults query={query} />;
  if (news.status === "error" || issues.status === "error") return <p className="notice">{news.error || issues.error}</p>;

  function choose(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  const latest = issues.status === "ready" ? issues.data[0] : undefined;

  return (
    <div className={view === "board" ? "journal wide" : "journal"}>
      <h1>每日资讯</h1>
      <p className="deck">按期归档。每天是同一份早报，四个板块的顺序不变。</p>
      <div className="index" role="toolbar" aria-label="目录视图">
        <button type="button" aria-pressed={view === "archive"} onClick={() => choose("view", "")}>期次目录</button>
        <button type="button" aria-pressed={view === "board"} onClick={() => choose("view", "board")}>四列看板</button>
      </div>
      <div className="index" role="toolbar" aria-label="垂类">
        <button type="button" aria-pressed={!focus} onClick={() => choose("k", "")}>全部</button>
        {VERTICALS.map((vertical) => (
          <button key={vertical.id} type="button" aria-pressed={focus === vertical.id} onClick={() => choose("k", vertical.id)}>
            {vertical.long}
          </button>
        ))}
      </div>
      {news.status !== "ready" || issues.status !== "ready" ? <p className="notice">正在展开早报。</p> : null}
      {news.status === "ready" && issues.status === "ready" && view === "archive" ? (
        <IssueDirectory issues={issues.data} news={news.data} focus={focus} />
      ) : null}
      {news.status === "ready" && latest && view === "board" ? (
        <>
          <p className="byline">
            看板上是最新一期 · <Link to={`/news/${latest.date}`}>第 {latest.issueNo} 期 {latest.date}</Link>
          </p>
          <IssueBody issue={latest} news={news.data} density="compact" view="board" focus={focus} />
        </>
      ) : null}
    </div>
  );
}

function IssueDirectory({ issues, news, focus }: { issues: IssueRecord[]; news: NewsItem[]; focus: string }) {
  const visible = issues.filter((issue) => !focus || (issue.counts[focus] ?? 0) > 0);
  const months: Array<{ label: string; issues: IssueRecord[] }> = [];
  for (const issue of visible) {
    const label = monthLabel(issue.date);
    const last = months[months.length - 1];
    if (!last || last.label !== label) months.push({ label, issues: [issue] });
    else last.issues.push(issue);
  }
  return (
    <>
      <p className="count-line">{visible.length} 期{focus ? ` · 只看${verticalLong(focus)}` : ""}</p>
      {months.map((month) => (
        <section key={month.label}>
          <h2 className="day">{month.label}</h2>
          {month.issues.map((issue) => (
            <IssueRow key={issue.date} issue={issue} news={news} focus={focus} />
          ))}
        </section>
      ))}
    </>
  );
}

function IssueRow({ issue, news, focus }: { issue: IssueRecord; news: NewsItem[]; focus: string }) {
  const items = issueItems(issue, news);
  const leads = (focus ? items.filter((item) => item.category === focus) : items).slice(0, 1);
  const counts = focus
    ? `${verticalLong(focus)} ${issue.counts[focus] ?? 0}`
    : VERTICALS.map((vertical) => `${vertical.long} ${issue.counts[vertical.id] ?? 0}`).join(" · ");
  return (
    <Link className="issue-row" to={focus ? `/news/${issue.date}?k=${encodeURIComponent(focus)}` : `/news/${issue.date}`}>
      <strong>
        {issue.date} · {formatWeekday(issue.date)} · 第 {issue.issueNo} 期
        {issue.incomplete ? " · 试刊" : ""}
      </strong>
      <span>{counts}</span>
      {leads[0] ? <em>{leads.map((item) => item.title).join(" / ")}</em> : null}
    </Link>
  );
}
