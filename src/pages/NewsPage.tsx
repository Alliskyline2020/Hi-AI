import { Link, useSearchParams } from "react-router-dom";
import { issueItems } from "../catalog";
import { useI18n } from "../i18n/context";
import { useCatalog } from "../i18n/useCatalog";
import { IssueBody } from "./IssuePage";
import { SearchResults } from "../SearchResults";
import { useTitle } from "../useLibrary";
import { formatMonth, formatWeekday } from "../text";
import type { IssueRecord, NewsItem } from "../types";

export function NewsPage() {
  const { copy, lang } = useI18n();
  const catalog = useCatalog();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const focus = params.get("k") ?? "";
  const view = params.get("view") === "board" ? "board" : "archive";
  useTitle(`${copy.newsTitle} · ${copy.brand}`);

  if (query.trim()) return <SearchResults query={query} />;
  if (catalog.status === "error") return <p className="notice">{catalog.error}</p>;

  function choose(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value) next.delete(key);
    else next.set(key, value);
    if (!next.get("lang")) next.set("lang", lang);
    setParams(next, { replace: true });
  }

  const latest = catalog.status === "ready" ? catalog.issues[0] : undefined;
  const topicToolbar = (
    <div className="index" role="toolbar" aria-label={copy.colTopic}>
      <button type="button" aria-pressed={!focus} onClick={() => choose("k", "")}>{copy.allTopics}</button>
      {copy.verticals.map((vertical) => (
        <button key={vertical.id} type="button" aria-pressed={focus === vertical.id} onClick={() => choose("k", vertical.id)}>
          {vertical.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className={view === "board" ? "journal wide" : "journal"}>
      <h1>{copy.newsTitle}</h1>
      <p className="deck">{copy.newsDeck}</p>
      <div className="index" role="toolbar" aria-label={copy.viewArchive}>
        <button type="button" aria-pressed={view === "archive"} onClick={() => choose("view", "")}>{copy.viewArchive}</button>
        <button type="button" aria-pressed={view === "board"} onClick={() => choose("view", "board")}>{copy.viewBoard}</button>
      </div>
      {view === "board" ? topicToolbar : null}
      {catalog.status !== "ready" ? <p className="notice">{copy.opening}</p> : null}
      {catalog.status === "ready" && view === "archive" ? (
        <div className="layout">
          <aside className="side">{topicToolbar}</aside>
          <div className="main">
            <IssueDirectory issues={catalog.issues} news={catalog.news} focus={focus} />
          </div>
        </div>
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

function IssueDirectory({ issues, news, focus }: { issues: IssueRecord[]; news: NewsItem[]; focus: string }) {
  const { copy, lang } = useI18n();
  const visible = issues.filter((issue) => !focus || (issue.counts[focus] ?? 0) > 0);
  const months: Array<{ label: string; issues: IssueRecord[] }> = [];
  for (const issue of visible) {
    const label = formatMonth(issue.date, lang);
    const last = months[months.length - 1];
    if (!last || last.label !== label) months.push({ label, issues: [issue] });
    else last.issues.push(issue);
  }
  return (
    <>
      <p className="count-line">{copy.issueCount(visible.length)}{focus ? ` · ${copy.onlyTopic(copy.verticals.find((item) => item.id === focus)?.label ?? focus)}` : ""}</p>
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
  const { copy, lang } = useI18n();
  const items = issueItems(issue, news);
  const lead = (focus ? items.filter((item) => item.category === focus) : items)[0];
  const counts = focus
    ? `${copy.verticals.find((item) => item.id === focus)?.label ?? focus} ${issue.counts[focus] ?? 0}`
    : copy.verticals.map((vertical) => `${vertical.label} ${issue.counts[vertical.id] ?? 0}`).join(" · ");
  return (
    <Link className="issue-row" to={focus ? `/news/${issue.date}?lang=${lang}&k=${encodeURIComponent(focus)}` : `/news/${issue.date}?lang=${lang}`}>
      <strong>
        {issue.date} · {formatWeekday(issue.date, lang)} · {copy.issueHeading(issue.issueNo)}
        {issue.incomplete ? ` · ${copy.trial}` : ""}
      </strong>
      <span>{counts}</span>
      {lead ? <em>{lead.title}</em> : null}
    </Link>
  );
}
