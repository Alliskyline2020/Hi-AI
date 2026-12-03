import type { ReactNode } from "react";

const WEEKS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const WEEK_FULL = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

export function hasCjk(value: string): boolean {
  return /[\u4e00-\u9fff]/.test(value);
}

export function formatDay(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return `${Number(match[2])}月${Number(match[3])}日 ${WEEKS[date.getUTCDay()]}`;
}

export function formatWeekday(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return WEEK_FULL[date.getUTCDay()] ?? "";
}

export function formatDayLong(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`;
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
  return `${minutes}:${pad(remain)}`;
}

export function timestampHref(url: string, bvid: string | undefined, seconds?: number): string | undefined {
  if (!url && !bvid) return undefined;
  if (seconds == null) return url || undefined;
  const stamp = Math.floor(seconds);
  if (bvid) return `https://www.bilibili.com/video/${bvid}/?t=${stamp}`;
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes("youtube.com") || parsed.hostname.includes("youtu.be")) {
      parsed.searchParams.set("t", `${stamp}s`);
    } else {
      parsed.searchParams.set("t", String(stamp));
    }
    return parsed.toString();
  } catch {
    return url || undefined;
  }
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
  if (category.includes("金融")) return "tone-finance";
  if (category.includes("军事") || category.includes("地缘")) return "tone-mil";
  if (category.includes("科技")) return "tone-tech";
  return "tone-ink";
}

const ASR_HARD = /声纹分离|声纹识别|说话人分离|diariz|AI\s*字幕|字幕误差|识别误差|转写误差|勘误表|\berrata\b/i;

export function isAsrDisclaimer(text: string): boolean {
  const value = text.trim();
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
