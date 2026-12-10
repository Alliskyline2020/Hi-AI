import type { EpisodeIndex, IssueRecord, NewsItem, ShowRecord } from "./types";

export const VERTICALS = [
  { id: "AI", long: "AI 前沿" },
  { id: "科技", long: "科技与产品" },
  { id: "金融", long: "金融与宏观" },
  { id: "军事", long: "军事与地缘" },
] as const;

export const SHELVES = ["AI 访谈与研究", "科技媒体与长访谈", "创投与宏观", "军事与地缘", "产品发布会", "专业课程", "其他播客"] as const;

const SOURCE_ALIASES: Record<string, string> = {
  "BBC News": "BBC",
  BBC: "BBC",
  "The Kyiv Independent": "Kyiv Independent",
  "Kyiv Independent": "Kyiv Independent",
  "Politico Europe": "POLITICO",
  POLITICO: "POLITICO",
  "AP News": "AP",
  AP: "AP",
  "Anthropic / Claude": "Anthropic",
  Anthropic: "Anthropic",
  "Defense News（路透）": "Defense News",
  "Defense News": "Defense News",
};

export function verticalOf(category: string): (typeof VERTICALS)[number] | undefined {
  return VERTICALS.find((item) => item.id === category || item.long === category);
}

export function verticalLong(category: string): string {
  return verticalOf(category)?.long ?? category;
}

export function displaySource(source: string): string {
  const trimmed = source.trim();
  if (SOURCE_ALIASES[trimmed]) return SOURCE_ALIASES[trimmed];
  const [primary = trimmed] = trimmed.split(/\s*\/\s*/);
  return SOURCE_ALIASES[primary] ?? primary;
}

export function episodeTitle(episode: Pick<EpisodeIndex, "displayTitle" | "showName" | "showRaw" | "show">): string {
  const labels = [episode.showRaw, episode.show, episode.showName].filter((item): item is string => Boolean(item));
  const unique = [...new Set(labels)].sort((a, b) => b.length - a.length);
  const title = episode.displayTitle.trim();
  for (const name of unique) {
    const pattern = new RegExp(
      `^${escapeRegExp(name)}(?:\\s*[（(][^）)]*[）)])?(?:\\s*第\\s*\\d+\\s*期)?\\s*[：:·|×]\\s*`,
    );
    const next = title.replace(pattern, "").trim();
    if (next && next !== title) return next;
  }
  return title;
}

export function showOf(episode: EpisodeIndex): string {
  return episode.showName || episode.show;
}

export function addDays(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function pickFeatured(episodes: EpisodeIndex[], count = 3): EpisodeIndex[] {
  const latest = episodes.map((item) => item.date).filter(Boolean).sort().at(-1);
  if (!latest) return [];
  const start = addDays(latest, -13);
  const counts = new Map<string, number>();
  for (const episode of episodes) {
    const key = episode.showId || episode.show;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const recent = episodes
    .filter((item) => item.date >= start && item.date <= latest)
    .sort((a, b) => b.date.localeCompare(a.date) || (counts.get(b.showId || b.show) ?? 0) - (counts.get(a.showId || a.show) ?? 0));
  const seen = new Set<string>();
  const picks: EpisodeIndex[] = [];
  for (const episode of recent) {
    const key = episode.showId || episode.show;
    if (seen.has(key)) continue;
    seen.add(key);
    picks.push(episode);
    if (picks.length === count) break;
  }
  return picks;
}

export function topShows(shows: ShowRecord[], count = 8): ShowRecord[] {
  return [...shows].sort((a, b) => b.episodeCount - a.episodeCount || b.latestDate.localeCompare(a.latestDate)).slice(0, count);
}

export function issueItems(issue: IssueRecord, news: NewsItem[]): NewsItem[] {
  const byId = new Map(news.map((item) => [item.id, item]));
  return issue.itemIds.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
}

export function monthLabel(iso: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(iso);
  if (!match) return iso;
  return `${match[1]}年${Number(match[2])}月`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
