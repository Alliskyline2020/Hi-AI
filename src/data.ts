import type { EpisodeEn, IndexEn, NewsEn, ShowEn } from "./i18n/overlays";
import type { Episode, EpisodeIndex, IssueRecord, NewsItem, ShowRecord } from "./types";

let newsPromise: Promise<NewsItem[]> | null = null;
let podcastPromise: Promise<EpisodeIndex[]> | null = null;
let showPromise: Promise<ShowRecord[]> | null = null;
let issuePromise: Promise<IssueRecord[]> | null = null;
let newsEnPromise: Promise<Record<string, NewsEn>> | null = null;
let indexEnPromise: Promise<Record<string, IndexEn>> | null = null;
let showsEnPromise: Promise<Record<string, ShowEn>> | null = null;
const episodeEnCache = new Map<string, Promise<EpisodeEn | null>>();
const episodeCache = new Map<string, Promise<Episode>>();
let videoPromise: Promise<Record<string, string>> | null = null;

async function readJson<T>(url: string, label: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${label}没有读到`);
  return (await response.json()) as T;
}

export function loadNews(): Promise<NewsItem[]> {
  newsPromise ??= readJson<NewsItem[]>("/data/news.json", "新闻目录").then((rows) => {
    if (!Array.isArray(rows)) throw new Error("新闻目录格式不对");
    return dedupeNews(rows);
  });
  return newsPromise;
}

export function loadPodcasts(): Promise<EpisodeIndex[]> {
  podcastPromise ??= readJson<EpisodeIndex[]>("/data/podcasts/index.json", "播客目录").then((rows) => {
    if (!Array.isArray(rows)) throw new Error("播客目录格式不对");
    return dedupePodcasts(rows);
  });
  return podcastPromise;
}

export function loadShows(): Promise<ShowRecord[]> {
  showPromise ??= readJson<ShowRecord[]>("/data/podcasts/shows.json", "栏目目录").then((rows) => {
    if (!Array.isArray(rows)) throw new Error("栏目目录格式不对");
    return rows;
  });
  return showPromise;
}

export function loadIssues(): Promise<IssueRecord[]> {
  issuePromise ??= readJson<IssueRecord[]>("/data/issues.json", "早报目录").then((rows) => {
    if (!Array.isArray(rows)) throw new Error("早报目录格式不对");
    return [...rows].sort((a, b) => b.date.localeCompare(a.date));
  });
  return issuePromise;
}

export function loadNewsEn(): Promise<Record<string, NewsEn>> {
  newsEnPromise ??= readJson<Record<string, NewsEn>>("/data/news.en.json", "English news");
  return newsEnPromise;
}

export function loadIndexEn(): Promise<Record<string, IndexEn>> {
  indexEnPromise ??= readJson<Record<string, IndexEn>>("/data/podcasts/index.en.json", "English podcast index");
  return indexEnPromise;
}

export function loadShowsEn(): Promise<Record<string, ShowEn>> {
  showsEnPromise ??= readJson<Record<string, ShowEn>>("/data/podcasts/shows.en.json", "English shows");
  return showsEnPromise;
}

export function loadEpisodeEn(slug: string): Promise<EpisodeEn | null> {
  const cached = episodeEnCache.get(slug);
  if (cached) return cached;
  const pending = readJson<EpisodeEn>(`/data/podcasts/en/${encodeURIComponent(slug)}.json`, "English episode").catch(() => null);
  episodeEnCache.set(slug, pending);
  return pending;
}

/** YouTube upload per episode, kept out of the (large) episode files. */
function loadVideoLinks(): Promise<Record<string, string>> {
  videoPromise ??= readJson<Record<string, string>>("/data/podcasts/youtube.json", "视频链接").catch(() => ({}));
  return videoPromise;
}

export function loadEpisode(slug: string): Promise<Episode> {
  const cached = episodeCache.get(slug);
  if (cached) return cached;
  const pending = Promise.all([
    readJson<Episode>(`/data/podcasts/${encodeURIComponent(slug)}.json`, "这篇播客"),
    loadVideoLinks(),
  ])
    .then(([episode, videos]) => {
      const url = episode.youtubeUrl || videos[slug];
      return url ? { ...episode, youtubeUrl: url } : episode;
    })
    .catch((error: unknown) => {
      episodeCache.delete(slug);
      throw error;
    });
  episodeCache.set(slug, pending);
  return pending;
}

export function resetLoads(): void {
  newsPromise = null;
  podcastPromise = null;
  showPromise = null;
  issuePromise = null;
  newsEnPromise = null;
  indexEnPromise = null;
  showsEnPromise = null;
  episodeCache.clear();
  episodeEnCache.clear();
  videoPromise = null;
}

function dedupeNews(items: NewsItem[]): NewsItem[] {
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const item of items) {
    const key = `${item.date}|${item.title.trim()}|${item.url.trim()}`;
    if (seen.has(item.id) || seen.has(key)) continue;
    seen.add(item.id);
    seen.add(key);
    out.push(item);
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, "zh"));
}

function dedupePodcasts(items: EpisodeIndex[]): EpisodeIndex[] {
  const seen = new Set<string>();
  const out: EpisodeIndex[] = [];
  for (const item of items) {
    const key = item.bvid || item.sourceUrl || `${item.date}|${item.displayTitle}`;
    if (seen.has(item.slug) || seen.has(key)) continue;
    seen.add(item.slug);
    seen.add(key);
    out.push(item);
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.displayTitle.localeCompare(b.displayTitle, "zh"));
}
