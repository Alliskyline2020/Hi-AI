import type { Episode, EpisodeIndex, NewsItem } from "./types";

let newsPromise: Promise<NewsItem[]> | null = null;
let podcastPromise: Promise<EpisodeIndex[]> | null = null;
const episodeCache = new Map<string, Promise<Episode>>();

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

export function loadEpisode(slug: string): Promise<Episode> {
  const cached = episodeCache.get(slug);
  if (cached) return cached;
  const pending = readJson<Episode>(`/data/podcasts/${encodeURIComponent(slug)}.json`, "这篇播客").catch((error: unknown) => {
    episodeCache.delete(slug);
    throw error;
  });
  episodeCache.set(slug, pending);
  return pending;
}

export function resetLoads(): void {
  newsPromise = null;
  podcastPromise = null;
  episodeCache.clear();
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
