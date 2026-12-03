import { Link, useSearchParams } from "react-router-dom";
import { loadNews, loadPodcasts } from "../data";
import { useLoad, useTitle } from "../useLibrary";
import { formatDay, formatRange, hasCjk, matchesQuery, tone } from "../text";

export function HomePage() {
  const news = useLoad(loadNews, "news");
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  useTitle(query ? `搜索「${query}」 · AI 碎碎念` : "AI 碎碎念 · 每日资讯与深度播客");

  if (news.status === "error" || podcasts.status === "error") {
    return <p className="notice">{news.error || podcasts.error}</p>;
  }
  if (news.status !== "ready" || podcasts.status !== "ready") {
    return <p className="notice">正在展开目录。</p>;
  }

  const newsRows = news.data;
  const podcastRows = podcasts.data;
  const dates = newsRows.map((item) => item.date);

  if (query.trim()) {
    const newsHits = newsRows.filter((item) => matchesQuery(query, [item.title, item.summary, item.source, item.category]));
    const podcastHits = podcastRows.filter((item) =>
      matchesQuery(query, [item.displayTitle, item.title, item.summary, item.show, item.guest, item.category]),
    );
    return (
      <>
        <p className="kicker">检索</p>
        <h1 className="display">「{query.trim()}」</h1>
        <p className="count-line">
          新闻 {newsHits.length} 条 · 播客 {podcastHits.length} 篇
        </p>
        <div className="section-head">
          <h2>每日新闻</h2>
          <Link to={`/news?q=${encodeURIComponent(query)}`}>看全部</Link>
        </div>
        {newsHits.length === 0 ? <p className="notice">新闻里没有这一条。</p> : null}
        {newsHits.slice(0, 8).map((item) => (
          <article className="item" key={item.id}>
            <p className="item-meta">
              <span className={`cat ${tone(item.category)}`}>{item.category}</span>
              <span className="dot">{formatDay(item.date)}</span>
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
            {item.summary ? <p className="summary">{item.summary}</p> : null}
          </article>
        ))}
        <div className="section-head">
          <h2>深度播客</h2>
          <Link to={`/podcasts?q=${encodeURIComponent(query)}`}>看全部</Link>
        </div>
        {podcastHits.length === 0 ? <p className="notice">播客里没有这一篇。</p> : null}
        {podcastHits.slice(0, 8).map((item) => (
          <article className="item" key={item.slug}>
            <p className="item-meta">
              <span className={`cat ${tone(item.category)}`}>{item.category}</span>
              {item.show ? <span className="dot">{item.show}</span> : null}
              {item.date ? <span className="dot">{formatDay(item.date)}</span> : null}
            </p>
            <h3 className={hasCjk(item.displayTitle) ? undefined : "latin"}>
              <Link to={`/podcasts/${item.slug}`}>{item.displayTitle}</Link>
            </h3>
            {item.summary ? <p className="summary clamped">{item.summary}</p> : null}
          </article>
        ))}
      </>
    );
  }

  const latestDate = dates[0];
  const latestNews = latestDate ? newsRows.filter((item) => item.date === latestDate).slice(0, 4) : [];
  const latestPodcasts = podcastRows.slice(0, 4);

  return (
    <>
      <p className="kicker">
        <span className="seal" aria-hidden="true">念</span>
        个人知识库
      </p>
      <h1 className="display">AI 碎碎念</h1>
      <p className="deck">每日资讯与深度播客。把一天里值得留下的消息，和聊透一件事的长访谈，收成可以慢慢读的一栏。</p>
      <p className="byline">
        黎信华
        {newsRows.length || podcastRows.length
          ? ` · 新闻 ${newsRows.length} 条 · 播客 ${podcastRows.length} 篇${dates.length ? ` · ${formatRange(dates)}` : ""}`
          : " · 目录还空着"}
      </p>

      <div className="section-head">
        <h2>每日新闻</h2>
        <Link to="/news">全部 {newsRows.length || ""}</Link>
      </div>
      {latestNews.length === 0 ? (
        <p className="notice">这一栏还空着。新的一天放进来之后，会从最近的日期开始。</p>
      ) : (
        <>
          <p className="day-label">{formatDay(latestDate ?? "")}</p>
          {latestNews.map((item) => (
            <article className="item" key={item.id}>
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
              {item.summary ? <p className="summary">{item.summary}</p> : null}
            </article>
          ))}
        </>
      )}

      <div className="section-head">
        <h2>深度播客</h2>
        <Link to="/podcasts">全部 {podcastRows.length || ""}</Link>
      </div>
      {latestPodcasts.length === 0 ? (
        <p className="notice">长访谈还没有放进来。放进来之后，从摘要读到章节，全文留在文末。</p>
      ) : (
        latestPodcasts.map((item) => (
          <article className="item" key={item.slug}>
            <p className="item-meta">
              <span className={`cat ${tone(item.category)}`}>{item.category}</span>
              {item.show ? <span className="dot">{item.show}</span> : null}
              {item.guest ? <span className="dot">{item.guest}</span> : null}
              {item.date ? <span className="dot">{formatDay(item.date)}</span> : null}
            </p>
            <h3 className={hasCjk(item.displayTitle) ? undefined : "latin"}>
              <Link to={`/podcasts/${item.slug}`}>{item.displayTitle}</Link>
            </h3>
            {item.summary ? <p className="summary clamped">{item.summary}</p> : null}
          </article>
        ))
      )}
    </>
  );
}
