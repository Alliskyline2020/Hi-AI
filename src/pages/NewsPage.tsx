import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { loadNews, loadPodcasts } from "../data";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, hasCjk, matchesQuery, tone } from "../text";
import { NEWS_CATEGORIES, type NewsItem } from "../types";

export function NewsPage() {
  const state = useLoad(loadNews, "news");
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const category = params.get("cat") ?? "全部";
  const date = params.get("date") ?? "";
  useTitle("每日新闻 · AI 碎碎念");

  const categories = useMemo(() => {
    const extras = state.status === "ready" ? state.data.map((item) => item.category) : [];
    return uniqueCats(NEWS_CATEGORIES, extras);
  }, [state]);

  const dates = useMemo(() => {
    if (state.status !== "ready") return [];
    return [...new Set(state.data.map((item) => item.date))].sort((a, b) => b.localeCompare(a));
  }, [state]);

  const filtered = useMemo(() => {
    if (state.status !== "ready") return [];
    return state.data.filter((item) => {
      if (category !== "全部" && item.category !== category) return false;
      if (date && item.date !== date) return false;
      return matchesQuery(query, [item.title, item.summary, item.source, item.category]);
    });
  }, [state, category, date, query]);

  const podcastHits =
    podcasts.status === "ready" && query.trim()
      ? podcasts.data.filter((item) =>
          matchesQuery(query, [item.displayTitle, item.title, item.summary, item.show, item.guest]),
        ).length
      : 0;

  function setParam(key: string, value: string, empty: string) {
    const next = new URLSearchParams(params);
    if (!value || value === empty) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  return (
    <>
      <p className="kicker">每日新闻</p>
      <h1 className="display">今天值得留下的</h1>
      <p className="deck">AI、科技、金融、军事。同一件事只留一条，点开来源会在新标签打开。</p>
      <div className="pills" role="toolbar" aria-label="新闻分类">
        {categories.map((item) => (
          <button key={item} className="pill" type="button" aria-pressed={category === item} onClick={() => setParam("cat", item, "全部")}>
            {item}
          </button>
        ))}
      </div>
      <div className="tool-row">
        <select className="select" aria-label="按日期" value={date} onChange={(event) => setParam("date", event.target.value, "")}>
          <option value="">全部日期</option>
          {dates.map((item) => (
            <option key={item} value={item}>
              {formatDay(item)}
            </option>
          ))}
        </select>
      </div>
      {state.status === "loading" ? <p className="notice">正在展开新闻。</p> : null}
      {state.status === "error" ? <p className="notice">{state.error}</p> : null}
      {state.status === "ready" ? (
        <>
          <p className="count-line">
            {filtered.length} 条
            {state.data.length !== filtered.length ? ` / 共 ${state.data.length} 条` : ""}
            {podcastHits > 0 ? (
              <>
                {" "}
                · <Link to={`/podcasts?q=${encodeURIComponent(query)}`}>播客里还有 {podcastHits} 篇</Link>
              </>
            ) : null}
          </p>
          {filtered.length === 0 ? <p className="notice">没有相符的新闻。换个词，或把筛选清掉。</p> : <NewsGroups items={filtered} />}
        </>
      ) : null}
    </>
  );
}

function NewsGroups({ items }: { items: NewsItem[] }) {
  const groups: Array<{ date: string; items: NewsItem[] }> = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (!last || last.date !== item.date) groups.push({ date: item.date, items: [item] });
    else last.items.push(item);
  }
  return (
    <>
      {groups.map((group) => (
        <section key={group.date}>
          <h2 className="day-label">{formatDay(group.date)}</h2>
          {group.items.map((item) => (
            <NewsCard key={item.id} item={item} />
          ))}
        </section>
      ))}
    </>
  );
}

function NewsCard({ item }: { item: NewsItem }) {
  const [open, setOpen] = useState(false);
  const long = item.summary.length > 180;
  return (
    <article className="item">
      <p className="item-meta">
        <span className={`cat ${tone(item.category)}`}>{item.category}</span>
        {item.source ? (
          <span className="dot">
            {item.url ? (
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                {item.source}
              </a>
            ) : (
              item.source
            )}
          </span>
        ) : null}
      </p>
      <h3 className={hasCjk(item.title) ? undefined : "latin"}>
        {item.url ? (
          <a href={item.url} target="_blank" rel="noopener noreferrer">
            {item.title}
          </a>
        ) : (
          item.title
        )}
      </h3>
      {item.summary ? <p className={long && !open ? "summary clamped" : "summary"}>{item.summary}</p> : null}
      {long ? (
        <button className="more" type="button" onClick={() => setOpen((value) => !value)}>
          {open ? "收起" : "展开摘要"}
        </button>
      ) : null}
    </article>
  );
}

function uniqueCats(base: readonly string[], extras: string[]): string[] {
  const seen = new Set(base);
  const out = [...base];
  for (const item of extras) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}
