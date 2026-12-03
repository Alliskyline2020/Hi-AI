import { loadIndexEn, loadIssues, loadNews, loadNewsEn, loadPodcasts, loadShows, loadShowsEn } from "../data";
import { useLoad } from "../useLibrary";
import type { EpisodeIndex, IssueRecord, NewsItem, ShowRecord } from "../types";
import { useI18n } from "./context";
import { episodeHaystack, localizeEpisodeIndex, localizeNews, localizeShow, newsHaystack, type IndexEn, type NewsEn, type ShowEn } from "./overlays";

type Ready = {
  status: "ready";
  news: NewsItem[];
  podcasts: EpisodeIndex[];
  shows: ShowRecord[];
  issues: IssueRecord[];
  newsRaw: NewsItem[];
  podcastsRaw: EpisodeIndex[];
  newsEn: Record<string, NewsEn> | null;
  indexEn: Record<string, IndexEn> | null;
  showsEn: Record<string, ShowEn> | null;
};

type Catalog = { status: "loading" } | { status: "error"; error: string } | Ready;

export function useCatalog(): Catalog {
  const { lang } = useI18n();
  const news = useLoad(loadNews, "news");
  const podcasts = useLoad(loadPodcasts, "podcasts");
  const shows = useLoad(loadShows, "shows");
  const issues = useLoad(loadIssues, "issues");
  const newsEn = useLoad(() => (lang === "en" ? loadNewsEn() : Promise.resolve(null)), `news-en:${lang}`);
  const indexEn = useLoad(() => (lang === "en" ? loadIndexEn() : Promise.resolve(null)), `index-en:${lang}`);
  const showsEn = useLoad(() => (lang === "en" ? loadShowsEn() : Promise.resolve(null)), `shows-en:${lang}`);
  const states = [news, podcasts, shows, issues, newsEn, indexEn, showsEn];
  const failed = states.find((item) => item.status === "error");
  if (failed?.status === "error") return { status: "error", error: failed.error };
  if (states.some((item) => item.status !== "ready")) return { status: "loading" };
  if (news.status !== "ready" || podcasts.status !== "ready" || shows.status !== "ready" || issues.status !== "ready") {
    return { status: "loading" };
  }
  const newsMap = newsEn.status === "ready" ? newsEn.data : null;
  const indexMap = indexEn.status === "ready" ? indexEn.data : null;
  const showMap = showsEn.status === "ready" ? showsEn.data : null;
  return {
    status: "ready",
    newsRaw: news.data,
    podcastsRaw: podcasts.data,
    news: news.data.map((item) => localizeNews(item, newsMap?.[item.id], lang)),
    podcasts: podcasts.data.map((item) => localizeEpisodeIndex(item, indexMap?.[item.slug], item.showId ? showMap?.[item.showId] : undefined, lang)),
    shows: shows.data.map((item) => localizeShow(item, showMap?.[item.showId], lang)),
    issues: issues.data,
    newsEn: newsMap,
    indexEn: indexMap,
    showsEn: showMap,
  };
}

export function searchNews(item: NewsItem, map: Record<string, NewsEn> | null) {
  return newsHaystack(item, map?.[item.id]);
}

export function searchEpisode(item: EpisodeIndex, indexMap: Record<string, IndexEn> | null, showMap: Record<string, ShowEn> | null) {
  return episodeHaystack(item, indexMap?.[item.slug], item.showId ? showMap?.[item.showId] : undefined);
}
