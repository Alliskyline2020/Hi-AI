import { useEffect, useMemo, useRef, useState } from "react";
import { Analytics } from "@vercel/analytics/react";
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { showOf } from "./catalog";
import { loadNews, loadPodcasts, loadShows } from "./data";
import { useI18n, verticalLabel } from "./i18n/context";
import { useTheme } from "./theme";
import { LogoMark } from "./LogoMark";
import { episodeHaystack, newsHaystack } from "./i18n/overlays";
import { useCatalog } from "./i18n/useCatalog";
import { HomePage } from "./pages/HomePage";
import { NewsPage } from "./pages/NewsPage";
import { IssuePage } from "./pages/IssuePage";
import { EpisodePage } from "./pages/EpisodePage";
import { PodcastsPage } from "./pages/PodcastsPage";
import { ShowPage } from "./pages/ShowPage";
import { AdminPage } from "./pages/AdminPage";
import { GITHUB_REPO_URL } from "./engage";
import { hasCjk, matchesQuery, tone } from "./text";
import type { EpisodeIndex, NewsItem, ShowRecord } from "./types";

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
          <Route path="/news/:date" element={<IssuePage />} />
          <Route path="/podcasts" element={<PodcastsPage />} />
          <Route path="/podcasts/shows/:showId" element={<ShowPage />} />
          <Route path="/podcasts/:slug" element={<EpisodePage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="*" element={<HomePage />} />
        </Routes>
      </main>
      <footer className="site-foot"><Footer /></footer>
      <Analytics />
    </div>
  );
}

function shownNewsTitle(item: NewsItem, catalog: ReturnType<typeof useCatalog>) {
  if (catalog.status !== "ready") return item.title;
  return catalog.news.find((row) => row.id === item.id)?.title ?? item.title;
}

function shownEpisodeTitle(item: EpisodeIndex, catalog: ReturnType<typeof useCatalog>) {
  if (catalog.status !== "ready") return item.displayTitle;
  return catalog.podcasts.find((row) => row.slug === item.slug)?.displayTitle ?? item.displayTitle;
}

function SunIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M9 1.6v1.8M9 14.6v1.8M1.6 9h1.8M14.6 9h1.8M3.4 3.4l1.3 1.3M13.3 13.3l1.3 1.3M14.6 3.4l-1.3 1.3M4.7 13.3l-1.3 1.3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d="M10.2 1.8a6.6 6.6 0 1 0 6 9.2 5.4 5.4 0 0 1-6-9.2Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M11.4 11.4 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function Footer() {
  const { copy } = useI18n();
  return (
    <div className="foot-inner">
      <span>{copy.footer}</span>
      <a className="foot-link" href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">
        {copy.footerGithub}
      </a>
    </div>
  );
}

function Shell() {
  const { copy, lang, setLang } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const query = params.get("q") ?? "";
  const [draft, setDraft] = useState(query);
  const [focused, setFocused] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const paramsRef = useRef(params);
  const composingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const onEpisode = /^\/podcasts\/(?!shows(?:\/|$))[^/]+$/.test(location.pathname);
  const onAdmin = location.pathname === "/admin";
  paramsRef.current = params;

  // Mobile: the search row collapses once the query is cleared.
  useEffect(() => {
    if (!query) setSearchOpen(false);
  }, [query]);

  function openSearch() {
    setSearchOpen(true);
    window.setTimeout(() => document.getElementById("site-search")?.focus(), 0);
  }

  useEffect(() => {
    if (composingRef.current || timerRef.current !== null) return;
    setDraft((current) => (current === query ? current : query));
  }, [query]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      event.preventDefault();
      setSearchOpen(true);
      window.setTimeout(() => document.getElementById("site-search")?.focus(), 0);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function commitQuery(next: string) {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const updated = new URLSearchParams(paramsRef.current);
    if ((updated.get("q") ?? "") === next) return;
    if (next) updated.set("q", next);
    else updated.delete("q");
    setParams(updated, { replace: true });
  }

  function scheduleQuery(next: string) {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      commitQuery(next);
    }, 160);
  }

  function hrefFor(path: string) {
    const next = new URLSearchParams();
    next.set("lang", lang);
    if (draft) next.set("q", draft);
    return `${path}?${next.toString()}`;
  }

  return (
    <header className="mast">
      <div className="mast-inner">
        <div className="mast-row">
          <div className="mast-brand">
            <Link className="mast-mark" to={hrefFor("/")}>
              <LogoMark size={28} />
              <span className="mast-word">{copy.brand}</span>
            </Link>
            <p className="mast-tag">{copy.subtitle}</p>
          </div>
          <div className="mast-tools">
            <nav className="mast-nav" aria-label={copy.navHome}>
              <NavLink to={hrefFor("/")} end>
                {copy.navHome}
              </NavLink>
              <NavLink to={hrefFor("/news")}>
                {copy.navNews}
              </NavLink>
              <NavLink to={hrefFor("/podcasts")}>
                {copy.navPodcasts}
              </NavLink>
            </nav>
            <div className="lang-toggle" role="group" aria-label="Language">
              <button type="button" aria-pressed={lang === "zh"} onClick={() => setLang("zh")}>中文</button>
              <span aria-hidden="true">/</span>
              <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")}>EN</button>
            </div>
            <button
              type="button"
              className="theme-toggle"
              aria-label={theme === "dark" ? copy.themeToLight : copy.themeToDark}
              onClick={toggleTheme}
            >
              {theme === "dark" ? <SunIcon /> : <MoonIcon />}
            </button>
            {onAdmin ? null : (
              <button
                type="button"
                className="mast-search-toggle"
                aria-label={copy.searchLabel}
                aria-expanded={searchOpen}
                aria-controls="site-search"
                onClick={() => (searchOpen ? setSearchOpen(false) : openSearch())}
              >
                <SearchIcon />
              </button>
            )}
          </div>
        {onAdmin ? null : <form
          className={searchOpen ? "mast-find open" : "mast-find"}
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            commitQuery(draft);
            setSearchOpen(false);
            if (onEpisode) navigate(draft ? `/?q=${encodeURIComponent(draft)}` : "/");
            document.getElementById("site-search")?.focus();
          }}
        >
          <input
            id="site-search"
            className="search"
            value={draft}
            placeholder={copy.searchPlaceholder}
            aria-label={copy.searchLabel}
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              const next = event.currentTarget.value;
              setDraft(next);
              commitQuery(next);
            }}
            onChange={(event) => {
              const next = event.target.value;
              setDraft(next);
              const native = event.nativeEvent;
              if (composingRef.current || ("isComposing" in native && native.isComposing)) return;
              scheduleQuery(next);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => window.setTimeout(() => setFocused(false), 180)}
          />
          {draft ? (
            <button
              className="mast-clear"
              type="button"
              aria-label="清空搜索"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setDraft("");
                commitQuery("");
                document.getElementById("site-search")?.focus();
              }}
            >
              {copy.searchClear}
            </button>
          ) : null}
          {onEpisode && focused && draft.trim() ? <SearchPopover query={draft} /> : null}
        </form>}
        </div>
      </div>
    </header>
  );
}

function SearchPopover({ query }: { query: string }) {
  const { copy, lang } = useI18n();
  const catalog = useCatalog();
  const [news, setNews] = useState<NewsItem[]>([]);
  const [podcasts, setPodcasts] = useState<EpisodeIndex[]>([]);
  const [shows, setShows] = useState<ShowRecord[]>([]);

  useEffect(() => {
    let live = true;
    Promise.all([loadNews(), loadPodcasts(), loadShows()]).then(([newsRows, podcastRows, showRows]) => {
      if (!live) return;
      setNews(newsRows);
      setPodcasts(podcastRows);
      setShows(showRows);
    }).catch(() => {
      if (!live) return;
      setNews([]);
      setPodcasts([]);
      setShows([]);
    });
    return () => {
      live = false;
    };
  }, []);

  const showHits = useMemo(() => {
    const rows = lang === "en" && catalog.status === "ready" ? catalog.shows : shows;
    return rows.filter((item) => matchesQuery(query, [item.name, item.host, item.publisher, item.blurb])).slice(0, 3);
  }, [shows, query, lang, catalog]);
  const newsHits = useMemo(
    () =>
      news
        .filter((item) => matchesQuery(query, newsHaystack(item, catalog.status === "ready" ? catalog.newsEn?.[item.id] : undefined).concat(verticalLabel(copy, item.category))))
        .slice(0, 4),
    [news, query, catalog, copy],
  );
  const podcastHits = useMemo(
    () =>
      podcasts
        .filter((item) =>
          matchesQuery(
            query,
            episodeHaystack(item, catalog.status === "ready" ? catalog.indexEn?.[item.slug] : undefined, item.showId && catalog.status === "ready" ? catalog.showsEn?.[item.showId] : undefined),
          ),
        )
        .slice(0, 4),
    [podcasts, query, catalog],
  );

  if (newsHits.length === 0 && podcastHits.length === 0 && showHits.length === 0) {
    return <div className="popover"><p className="hit">{copy.empty}</p></div>;
  }

  return (
    <div className="popover">
      {showHits.map((item) => (
        <Link key={item.showId} to={`/podcasts/shows/${item.showId}`}>
          <span className="hit-kicker">{copy.groupShows}</span>
          <strong className={hasCjk(item.name) ? undefined : "latin"}>{item.name}</strong>
        </Link>
      ))}
      {newsHits.map((item) => {
        const body = (
          <>
            <span className={`hit-kicker ${tone(item.category)}`}>{copy.groupNews} · {verticalLabel(copy, item.category)}</span>
            <strong className={hasCjk(shownNewsTitle(item, catalog)) ? undefined : "latin"}>{shownNewsTitle(item, catalog)}</strong>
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
          <span className={`hit-kicker ${tone(item.category)}`}>{copy.groupEpisodes} · {showOf(item)}</span>
          <strong className={hasCjk(shownEpisodeTitle(item, catalog)) ? undefined : "latin"}>{shownEpisodeTitle(item, catalog)}</strong>
        </Link>
      ))}
    </div>
  );
}
