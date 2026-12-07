export type NewsItem = {
  id: string;
  date: string;
  category: string;
  title: string;
  summary: string;
  source: string;
  url: string;
  /** 16:9 OG / editorial cover, served from /covers/<id>.jpg (optional) */
  cover?: string;
};

export type InsightItem = {
  text: string;
  detail?: string;
  timestamp?: number;
  timestampLabel?: string;
};

export type InsightSection = {
  id: string;
  title: string;
  kind:
    | "summary"
    | "viewpoints"
    | "takeaways"
    | "quotes"
    | "contrarian"
    | "hotTakes"
    | "stories"
    | "heuristics"
    | "chapters"
    | "notes";
  paragraphs?: string[];
  items?: InsightItem[];
};

export type TranscriptSegment = {
  speaker?: string;
  text: string;
  original?: string;
  timestamp?: number;
};

export type EpisodeIndex = {
  slug: string;
  title: string;
  displayTitle: string;
  englishTitle?: string;
  show: string;
  guest: string;
  date: string;
  category: string;
  summary: string;
  sourceUrl: string;
  sourceLabel: string;
  bvid?: string;
  youtubeUrl?: string;
  bilibiliUrl?: string;
  showId?: string;
  showName?: string;
  host?: string;
  publisher?: string;
  series?: string;
  shelf?: string;
  showRaw?: string;
  /** episode art, served from /covers/pod-<slug>.jpg (optional) */
  cover?: string;
};

export type ShowRecord = {
  showId: string;
  name: string;
  host: string;
  publisher: string;
  shelf: string;
  blurb: string;
  episodeCount: number;
  latestDate: string;
  relatedShowIds: string[];
  series?: string[];
};

export type IssueRecord = {
  date: string;
  issueNo: number;
  incomplete: boolean;
  counts: Record<string, number>;
  itemIds: string[];
};

export type Episode = EpisodeIndex & {
  sections: InsightSection[];
  transcript: TranscriptSegment[];
};

export const NEWS_CATEGORIES = ["全部", "AI", "科技", "金融", "军事"] as const;
export const PODCAST_CATEGORIES = ["全部", "AI 前沿", "科技与产品", "金融与宏观", "军事与地缘"] as const;
