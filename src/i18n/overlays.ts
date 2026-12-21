import type { Episode, EpisodeIndex, InsightItem, InsightSection, NewsItem, ShowRecord } from "../types";
import type { Lang } from "./copy";

export type NewsEn = { title?: string; summary?: string; category?: string };
export type ShowEn = { name?: string; host?: string; publisher?: string; shelf?: string; blurb?: string };
export type IndexEn = { englishTitle?: string; summary?: string; category?: string; guest?: string; show?: string };
export type EpisodeEn = { title?: string; summary?: string; guest?: string; sections?: InsightSection[] };

export const MANUS_SLUG = "2026-11-22-manus-zhangtao-pku-ai-course";

const SHELF_EN: Record<string, string> = {
  "AI 访谈与研究": "AI Interviews & Research",
  "科技媒体与长访谈": "Tech Media & Longform",
  "创投与宏观": "Venture & Macro",
  "军事与地缘": "Defense & Geopolitics",
  "产品发布会": "Product Launches",
  "专业课程": "Professional Courses",
  "其他播客": "Other Podcasts",
  "独立讲座 / 公开课": "Professional Courses",
  "单场演讲与公开课": "Professional Courses",
};

const SECTION_TITLE_ZH: Record<string, string> = {
  hotTakes: "暴论 · 犀利判断",
  stories: "故事与案例",
  heuristics: "实战经验与方法论",
  chapters: "核心脉络",
};

const SECTION_TITLE_EN: Record<string, string> = {
  summary: "Overview",
  quotes: "Pull Quotes",
  contrarian: "Contrarian",
  hotTakes: "Sharp Takes",
  stories: "Stories",
  heuristics: "Playbook",
  chapters: "Chapters",
  viewpoints: "Key Viewpoints",
  takeaways: "Takeaways",
};

function text(en: string | undefined, zh: string): string {
  const value = en?.trim();
  return value ? value : zh;
}

export function localizeNews(item: NewsItem, en: NewsEn | undefined, lang: Lang): NewsItem {
  if (lang !== "en" || !en) return item;
  return { ...item, title: text(en.title, item.title), summary: text(en.summary, item.summary) };
}

export function localizeShow(show: ShowRecord, en: ShowEn | undefined, lang: Lang): ShowRecord {
  if (lang !== "en") return show;
  const shelf = text(en?.shelf, SHELF_EN[show.shelf] ?? show.shelf);
  if (!en) return { ...show, shelf };
  return {
    ...show,
    name: text(en.name, show.name),
    host: text(en.host, show.host),
    publisher: text(en.publisher, show.publisher),
    shelf,
    blurb: text(en.blurb, show.blurb),
  };
}

export function localizeEpisodeIndex(item: EpisodeIndex, en: IndexEn | undefined, show: ShowEn | undefined, lang: Lang): EpisodeIndex {
  if (lang !== "en") return item;
  const fallbackTitle = text(item.englishTitle, item.displayTitle);
  const title = text(en?.englishTitle, fallbackTitle);
  return {
    ...item,
    displayTitle: title,
    title: text(en?.englishTitle, text(item.englishTitle, item.title)),
    summary: text(en?.summary, item.summary),
    guest: text(en?.guest, item.guest),
    showName: text(show?.name, text(en?.show, item.showName || item.show)),
    host: text(show?.host, item.host || ""),
  };
}

export function localizeEpisode(episode: Episode, en: EpisodeEn | null | undefined, lang: Lang): Episode {
  if (lang !== "en") {
    return {
      ...episode,
      sections: episode.sections.map((section) => ({
        ...section,
        title: SECTION_TITLE_ZH[section.kind] ?? section.title,
      })),
    };
  }
  const fallbackTitle = text(episode.englishTitle, episode.displayTitle);
  const baseSections = episode.sections.map((section) => ({
    ...section,
    title: SECTION_TITLE_EN[section.kind] ?? section.title,
  }));
  if (!en) {
    return {
      ...episode,
      displayTitle: fallbackTitle,
      title: text(episode.englishTitle, episode.title),
      sections: baseSections,
    };
  }
  return {
    ...episode,
    displayTitle: text(en.title, fallbackTitle),
    title: text(en.title, text(episode.englishTitle, episode.title)),
    summary: text(en.summary, episode.summary),
    guest: text(en.guest, episode.guest),
    sections: mergeSections(baseSections, en.sections),
  };
}

export function newsHaystack(item: NewsItem, en?: NewsEn): Array<string | undefined> {
  return [item.title, item.summary, item.source, item.category, en?.title, en?.summary, en?.category];
}

export function episodeHaystack(item: EpisodeIndex, en?: IndexEn, show?: ShowEn): Array<string | undefined> {
  return [item.displayTitle, item.title, item.summary, item.guest, item.show, item.showName, item.host, item.category, en?.englishTitle, en?.summary, en?.guest, en?.show, show?.name, show?.host, show?.blurb];
}

function mergeSections(base: InsightSection[], overlay?: InsightSection[]): InsightSection[] {
  if (!overlay?.length) return base;
  const used = new Set<number>();
  const merged = base.map((section) => {
    const index = overlay.findIndex((item, i) => !used.has(i) && item.kind === section.kind);
    if (index < 0) return section;
    used.add(index);
    const next = overlay[index];
    if (!next) return section;
    return {
      ...section,
      title: text(next.title, section.title),
      paragraphs: next.paragraphs?.length ? next.paragraphs : section.paragraphs,
      items: mergeItems(section.items, next.items),
    };
  });
  overlay.forEach((section, index) => {
    if (!used.has(index) && !merged.some((item) => item.kind === section.kind)) merged.push(section);
  });
  return merged;
}

function mergeItems(base?: InsightItem[], overlay?: InsightItem[]): InsightItem[] | undefined {
  if (!overlay?.length) return base;
  if (!base?.length) return overlay;
  const length = Math.max(base.length, overlay.length);
  const items: InsightItem[] = [];
  for (let index = 0; index < length; index += 1) {
    const zh = base[index];
    const en = overlay[index];
    if (!en) {
      if (zh) items.push(zh);
      continue;
    }
    if (!zh) {
      items.push(en);
      continue;
    }
    items.push({
      ...zh,
      ...en,
      timestamp: en.timestamp ?? zh.timestamp,
      timestampLabel: en.timestampLabel || zh.timestampLabel,
    });
  }
  return items;
}
