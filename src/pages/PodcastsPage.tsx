import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { loadNews, loadPodcasts } from "../data";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, hasCjk, matchesQuery, tone } from "../text";
import { PODCAST_CATEGORIES } from "../types";

export function PodcastsPage() {
  const state = useLoad(loadPodcasts, "podcasts");
  const news = useLoad(loadNews, "news");
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const category = params.get("cat") ?? "全部";
  const show = params.get("show") ?? "";
  useTitle("深度播客 · AI 碎碎念");

  const categories = useMemo(() => {
    const extras = state.status === "ready" ? state.data.map((item) => item.category) : [];
    const seen = new Set<string>(PODCAST_CATEGORIES);
    const out: string[] = [...PODCAST_CATEGORIES];
    for (const item of extras) {
      if (!item || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  }, [state]);

  const shows = useMemo(() => {
    if (state.status !== "ready") return [];
    return [...new Set(state.data.map((item) => item.show).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh"));
  }, [state]);

  const filtered = useMemo(() => {
    if (state.status !== "ready") return [];
    return state.data.filter((item) => {
      if (category !== "全部" && item.category !== category) return false;
      if (show && item.show !== show) return false;
      return matchesQuery(query, [item.displayTitle, item.title, item.englishTitle, item.summary, item.show, item.guest, item.category]);
    });
  }, [state, category, show, query]);

  const newsHits =
    news.status === "ready" && query.trim()
      ? news.data.filter((item) => matchesQuery(query, [item.title, item.summary, item.source])).length
      : 0;

  function setParam(key: string, value: string, empty: string) {
    const next = new URLSearchParams(params);
    if (!value || value === empty) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  return (
    <>
      <p className="kicker">深度播客</p>
      <h1 className="display">把一场长谈读完</h1>
      <p className="deck">先读摘要和判断，章节可以跳回原片。全文逐字稿折在文末，需要时再打开。</p>
      <div className="pills" role="toolbar" aria-label="播客分类">
        {categories.map((item) => (
          <button key={item} className="pill" type="button" aria-pressed={category === item} onClick={() => setParam("cat", item, "全部")}>
            {item}
          </button>
        ))}
      </div>
      <div className="tool-row">
        <select className="select" aria-label="按节目" value={show} onChange={(event) => setParam("show", event.target.value, "")}>
          <option value="">全部节目</option>
          {shows.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </div>
      {state.status === "loading" ? <p className="notice">正在展开播客。</p> : null}
      {state.status === "error" ? <p className="notice">{state.error}</p> : null}
      {state.status === "ready" ? (
        <>
          <p className="count-line">
            {filtered.length} 篇
            {state.data.length !== filtered.length ? ` / 共 ${state.data.length} 篇` : ""}
            {newsHits > 0 ? (
              <>
                {" "}
                · <Link to={`/news?q=${encodeURIComponent(query)}`}>新闻里还有 {newsHits} 条</Link>
              </>
            ) : null}
          </p>
          {filtered.length === 0 ? <p className="notice">没有相符的播客。换个词，或把筛选清掉。</p> : null}
          {filtered.map((item) => (
            <article className="item" key={item.slug}>
              <p className="item-meta">
                <span className={`cat ${tone(item.category)}`}>{item.category}</span>
                {item.show ? <span className="dot">{item.show}</span> : null}
                {item.guest ? <span className="dot">{item.guest}</span> : null}
                {item.date ? <span className="dot">{formatDay(item.date)}</span> : null}
              </p>
              <h3 className={hasCjk(item.displayTitle) ? undefined : "latin"}>
                <Link to={`/podcasts/${item.slug}${query ? `?q=${encodeURIComponent(query)}` : ""}`}>{item.displayTitle}</Link>
              </h3>
              {item.englishTitle && item.englishTitle !== item.displayTitle ? <p className="english-title">{item.englishTitle}</p> : null}
              {item.summary ? <p className="summary clamped">{item.summary}</p> : null}
            </article>
          ))}
        </>
      ) : null}
    </>
  );
}
