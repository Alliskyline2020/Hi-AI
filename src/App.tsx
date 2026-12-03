import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { loadNews, loadPodcasts } from "./data";
import { HomePage } from "./pages/HomePage";
import { NewsPage } from "./pages/NewsPage";
import { EpisodePage } from "./pages/EpisodePage";
import { PodcastsPage } from "./pages/PodcastsPage";
import { hasCjk, matchesQuery, tone } from "./text";
import type { EpisodeIndex, NewsItem } from "./types";

export function App() {
  const location = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="page">
      <Shell />
      <main>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/news" element={<NewsPage />} />
          <Route path="/podcasts" element={<PodcastsPage />} />
          <Route path="/podcasts/:slug" element={<EpisodePage />} />
          <Route path="*" element={<HomePage />} />
        </Routes>
      </main>
      <footer className="site-foot">AI 碎碎念 · 一份放在自己身边的阅读稿</footer>
    </div>
  );
}

function Shell() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const query = params.get("q") ?? "";
  const [focused, setFocused] = useState(false);
  const onEpisode = /^\/podcasts\/.+/.test(location.pathname);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      event.preventDefault();
      document.getElementById("site-search")?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function setQuery(next: string) {
    const updated = new URLSearchParams(params);
    if (next) updated.set("q", next);
    else updated.delete("q");
    setParams(updated, { replace: true });
  }

  function hrefFor(path: string) {
    return query ? `${path}?q=${encodeURIComponent(query)}` : path;
  }

  return (
    <header className="mast">
      <div className="mast-inner">
        <div className="mast-row">
          <Link className="mast-mark" to={hrefFor("/")}>
            碎碎念
          </Link>
          <nav className="mast-nav" aria-label="栏目">
            <NavLink to={hrefFor("/")} end>
              首页
            </NavLink>
            <NavLink to={hrefFor("/news")} end>
              新闻
            </NavLink>
            <NavLink to={hrefFor("/podcasts")}>
              播客
            </NavLink>
          </nav>
        </div>
        <form
          className="mast-find"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            if (onEpisode) navigate(query ? `/?q=${encodeURIComponent(query)}` : "/");
          }}
        >
          <input
            id="site-search"
            className="search"
            value={query}
            placeholder="搜索标题、摘要、来源、嘉宾"
            aria-label="搜索新闻和播客"
            enterKeyHint="search"
            onChange={(event) => setQuery(event.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => window.setTimeout(() => setFocused(false), 180)}
          />
          {onEpisode && focused && query.trim() ? <SearchPopover query={query} /> : null}
        </form>
      </div>
    </header>
  );
}

function SearchPopover({ query }: { query: string }) {
  const [news, setNews] = useState<NewsItem[]>([]);
  const [podcasts, setPodcasts] = useState<EpisodeIndex[]>([]);

  useEffect(() => {
    let live = true;
    Promise.all([loadNews(), loadPodcasts()]).then(([newsRows, podcastRows]) => {
      if (!live) return;
      setNews(newsRows);
      setPodcasts(podcastRows);
    }).catch(() => {
      if (!live) return;
      setNews([]);
      setPodcasts([]);
    });
    return () => {
      live = false;
    };
  }, []);

  const newsHits = useMemo(
    () => news.filter((item) => matchesQuery(query, [item.title, item.summary, item.source, item.category])).slice(0, 5),
    [news, query],
  );
  const podcastHits = useMemo(
    () =>
      podcasts
        .filter((item) => matchesQuery(query, [item.displayTitle, item.title, item.summary, item.show, item.guest, item.category]))
        .slice(0, 5),
    [podcasts, query],
  );

  if (newsHits.length === 0 && podcastHits.length === 0) {
    return <div className="popover"><p className="hit">没有相符的条目</p></div>;
  }

  return (
    <div className="popover">
      {newsHits.map((item) => {
        const body = (
          <>
            <span className={`hit-kicker ${tone(item.category)}`}>新闻 · {item.category}</span>
            <strong className={hasCjk(item.title) ? undefined : "latin"}>{item.title}</strong>
          </>
        );
        return item.url ? (
          <a key={item.id} href={item.url} target="_blank" rel="noopener noreferrer">
            {body}
          </a>
        ) : (
          <div className="hit" key={item.id}>
            {body}
          </div>
        );
      })}
      {podcastHits.map((item) => (
        <Link key={item.slug} to={`/podcasts/${item.slug}`}>
          <span className={`hit-kicker ${tone(item.category)}`}>播客 · {item.category}</span>
          <strong className={hasCjk(item.displayTitle) ? undefined : "latin"}>{item.displayTitle}</strong>
        </Link>
      ))}
    </div>
  );
}
