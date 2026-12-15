import type { ReactNode } from "react";

const WEEKS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const WEEK_FULL = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const WEEK_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEK_EN_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_EN_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type DayLang = "zh" | "en";

function parts(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return { year: match[1], month: Number(match[2]), day: Number(match[3]), dow: date.getUTCDay() };
}

export function hasCjk(value: string): boolean {
  return /[\u4e00-\u9fff]/.test(value);
}

export function formatDay(iso: string, lang: DayLang = "zh"): string {
  const date = parts(iso);
  if (!date) return iso;
  if (lang === "en") return `${MONTH_EN[date.month - 1]} ${date.day} · ${WEEK_EN_SHORT[date.dow]}`;
  return `${date.month}月${date.day}日 ${WEEKS[date.dow]}`;
}

export function formatWeekday(iso: string, lang: DayLang = "zh"): string {
  const date = parts(iso);
  if (!date) return "";
  return lang === "en" ? WEEK_EN[date.dow] ?? "" : WEEK_FULL[date.dow] ?? "";
}

export function formatDayLong(iso: string, lang: DayLang = "zh"): string {
  const date = parts(iso);
  if (!date) return iso;
  if (lang === "en") return `${MONTH_EN_LONG[date.month - 1]} ${date.day}, ${date.year}`;
  return `${date.year}年${date.month}月${date.day}日`;
}

export function formatMonth(iso: string, lang: DayLang = "zh"): string {
  const date = parts(`${iso.slice(0, 7)}-01`);
  if (!date) return iso;
  if (lang === "en") return `${MONTH_EN_LONG[date.month - 1]} ${date.year}`;
  return `${date.year}年${date.month}月`;
}

export function formatRange(dates: string[]): string {
  if (dates.length === 0) return "";
  const sorted = [...dates].sort();
  const start = sorted[0];
  const end = sorted[sorted.length - 1];
  if (!start || !end) return "";
  if (start === end) return formatDayLong(start);
  return `${formatDayLong(start)} – ${formatDay(end).replace(/ 周.$/, "")}`;
}

export function formatClock(seconds?: number): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remain = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(remain)}`;
  return `${pad(minutes)}:${pad(remain)}`;
}

type VideoTarget = {
  youtubeUrl?: string;
  bilibiliUrl?: string;
  bvid?: string;
  sourceUrl?: string;
};

export function timestampHref(episode: VideoTarget, seconds?: number): string | undefined {
  if (seconds == null || !Number.isFinite(seconds)) return undefined;
  const stamp = Math.floor(seconds);
  const youtube = youtubeWatch(episode.youtubeUrl);
  if (youtube) return `${youtube}${youtube.includes("?") ? "&" : "?"}t=${stamp}s`;
  const bvid = episode.bvid || bvidFrom(episode.bilibiliUrl);
  if (bvid) return `https://www.bilibili.com/video/${bvid}/?t=${stamp}`;
  if (episode.sourceUrl) return `${episode.sourceUrl.split("#")[0]}#t=${stamp}`;
  return undefined;
}

export function splitParagraphs(text: string): string[] {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n+/).filter((block) => block.length > 0);
  const pieces = blocks.flatMap((block) => splitBlock(block));
  if (pieces.join("") !== blocks.join("")) return blocks.length ? blocks : [text];
  return pieces.length ? pieces : [text];
}

export function speakerColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 33 + char.codePointAt(0)!) >>> 0;
  return `var(--speaker-${hash % 6})`;
}

function splitBlock(text: string): string[] {
  const cjk = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const limit = cjk * 2 >= text.length ? 240 : 450;
  if (text.length <= limit) return [text];
  const sentences = text.split(/(?<=[。？！])|(?<=[.!?] )/u).filter((part) => part.length > 0);
  if (sentences.length < 2 || sentences.join("") !== text) return [text];
  const groups: string[] = [];
  let buffer: string[] = [];
  let length = 0;
  const flush = () => {
    if (!buffer.length) return;
    groups.push(buffer.join(""));
    buffer = [];
    length = 0;
  };
  for (const sentence of sentences) {
    const nextLength = length + sentence.length;
    if (buffer.length >= 4 || (buffer.length >= 2 && nextLength > limit)) flush();
    buffer.push(sentence);
    length += sentence.length;
  }
  flush();
  return groups.join("") === text ? groups : [text];
}

function youtubeWatch(url?: string): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "youtu.be") {
      const id = parsed.pathname.replace(/^\//, "");
      return id ? `https://www.youtube.com/watch?v=${id}` : "";
    }
    if (parsed.hostname.endsWith("youtube.com")) {
      parsed.searchParams.delete("t");
      return parsed.toString();
    }
  } catch {
    return "";
  }
  return "";
}

function bvidFrom(url?: string): string {
  if (!url) return "";
  return /\/video\/(BV[\w]+)/.exec(url)?.[1] ?? "";
}

export function matchesQuery(query: string, parts: Array<string | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return parts
    .filter(Boolean)
    .join("\n")
    .toLowerCase()
    .includes(needle);
}

export function highlight(text: string, query: string): ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pieces = text.split(new RegExp(`(${escaped})`, "ig"));
  return pieces.map((piece, index) =>
    piece.toLowerCase() === needle.toLowerCase() ? <mark key={index}>{piece}</mark> : <span key={index}>{piece}</span>,
  );
}

export function tone(category: string): string {
  if (category.startsWith("AI")) return "tone-ai";
  const value = category.toLowerCase();
  if (category.includes("金融") || value.includes("finance")) return "tone-finance";
  if (category.includes("军事") || category.includes("地缘") || value.includes("defense") || value.includes("geo")) return "tone-mil";
  if (category.includes("科技") || value.includes("tech")) return "tone-tech";
  return "tone-ink";
}

const ASR_HARD = /声纹分离|声纹识别|说话人分离|diariz|AI\s*字幕|字幕误差|识别误差|转写误差|勘误表|\berrata\b/i;

export function isAsrDisclaimer(text: string | undefined | null): boolean {
  const value = String(text ?? "").trim();
  if (!value) return false;
  if (ASR_HARD.test(value)) return true;
  return /whisper/i.test(value) && /(转写|转录|字幕|误差|asr|识别|免责|仅供|自动生成)/i.test(value);
}

export function visibleText(text: string): string {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !isAsrDisclaimer(line))
    .join("\n");
}
