import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { applyTaxonomy } from "./taxonomy.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(root, "data");

const NEWS_CATS = new Set(["AI", "科技", "金融", "军事"]);
const SECTION_TITLES = {
  summary: "核心摘要",
  viewpoints: "核心观点",
  quotes: "金句",
  contrarian: "非共识",
  hotTakes: "暴论",
  stories: "实战故事",
  heuristics: "经验法则",
  chapters: "章节脉络",
  takeaways: "关键收获",
  notes: "笔记",
};
const SECTION_ORDER = ["summary", "viewpoints", "quotes", "contrarian", "hotTakes", "stories", "heuristics", "chapters", "takeaways", "notes"];

const DEFAULT_ARCHIVES = [
  "/agent/uploads/site-seed-bundle.tar_1418.gz",
  "/agent/uploads/site-seed-bundle.tar.gz",
  path.join(root, "seed", "site-seed-bundle.tar.gz"),
];

export function isDisclaimer(text) {
  const value = String(text ?? "").trim();
  if (!value) return false;
  if (/声纹|diariz|pyannote|faster-whisper|whisperx|字幕误差|转写误差|识别误差|勘误表|\berrata\b|说话人分离|机器转写|转写说明|逐字稿来源/i.test(value)) return true;
  return /whisper/i.test(value) && /(转写|转录|字幕|误差|asr|识别|对齐|免责|仅供|自动生成)/i.test(value);
}

export function scrub(text) {
  return String(text ?? "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !isDisclaimer(line))
    .join("\n")
    .trim();
}

function ruleList(value, mode = "literal") {
  const rules = [];
  const add = (from, to, itemMode, flags) => {
    const source = String(from ?? "");
    const target = to == null ? "" : String(to);
    if (!source || source === target || source.length < 2) return;
    rules.push({ from: source, to: target, mode: itemMode || mode, flags: flags || "" });
  };
  const absorb = (entry) => {
    if (!entry) return;
    if (Array.isArray(entry)) {
      for (const item of entry) {
        if (Array.isArray(item) && item.length >= 2) add(item[0], item[1], "literal", "");
        else if (item && typeof item === "object") {
          const froms = item.from ?? item.source ?? item.pattern ?? item.wrong ?? item.find ?? item.src;
          const to = item.to ?? item.target ?? item.replacement ?? item.right ?? item.replace ?? item.dst ?? item.value;
          for (const from of Array.isArray(froms) ? froms : froms ? [froms] : []) add(from, to, item.mode, item.flags || "");
        }
      }
      return;
    }
    if (typeof entry === "object") {
      for (const [key, child] of Object.entries(entry)) {
        if (typeof child === "string") add(key, child, "literal", "");
      }
    }
  };
  absorb(value);
  return rules.sort((a, b) => b.from.length - a.from.length);
}

export function compileGlossary(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return { global: ruleList(json), byEpisode: {} };
  const global = ruleList(json.rules || json.corrections || json.replacements || json.glossary || json.terms || json);
  const byEpisode = {};
  for (const [key, value] of Object.entries(json.episode_rules || {})) byEpisode[key] = ruleList(value);
  return { global, byEpisode };
}

function glossaryRules(glossary, bvid) {
  if (Array.isArray(glossary)) return glossary.map(([from, to]) => ({ from, to, mode: "literal", flags: "" }));
  return [...(glossary?.global || []), ...((bvid && glossary?.byEpisode?.[bvid]) || [])];
}

export function applyGlossary(text, glossary, bvid = "") {
  let out = String(text ?? "");
  for (const rule of glossaryRules(glossary, bvid)) {
    const escaped = rule.from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = rule.mode === "words" ? `(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])` : escaped;
    out = out.replace(new RegExp(pattern, rule.flags?.includes("i") ? "gi" : "g"), rule.to);
  }
  return out;
}

export function parseDate(value) {
  if (value == null || value === "") return "";
  if (typeof value === "number") {
    const ms = value > 10_000_000_000 ? value : value * 1000;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return "";
    return date.toISOString().slice(0, 10);
  }
  const text = String(value).trim();
  const iso = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const compact = text.match(/^(20\d{2})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  return "";
}

export function findBvid(value) {
  const match = String(value ?? "").match(/BV[0-9A-Za-z]{10}/);
  return match ? match[0] : "";
}

export function findTimestamp(value) {
  const text = String(value ?? "");
  const param = text.match(/[?&]t=(\d+)/i);
  if (param) return Number(param[1]);
  const clock = text.match(/\b(\d{1,2}):(\d{2}):(\d{2})\b/);
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const short = text.match(/\b(\d{1,2}):(\d{2})\b/);
  if (short) return Number(short[1]) * 60 + Number(short[2]);
  return undefined;
}

export function formatClock(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remain = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(remain)}` : `${minutes}:${pad(remain)}`;
}

function decode(text) {
  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function stripTags(html) {
  return decode(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h\d|blockquote|tr|section)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  );
}

function cleanText(html) {
  return scrub(stripTags(html).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
}

function stripTimePrefix(text) {
  return text.replace(/^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}\s*/, "").trim();
}

function hasCjk(text) {
  return /[\u4e00-\u9fff]/.test(text);
}

function mostlyLatin(text) {
  const compact = text.replace(/\s/g, "");
  if (!compact) return false;
  const latin = compact.match(/[A-Za-z]/g)?.length ?? 0;
  const cjk = compact.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  return latin > 24 && latin > cjk * 2;
}

function field(obj, keys) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function asList(json) {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== "object") return [];
  for (const key of ["items", "news", "episodes", "docs", "podcasts", "list", "data", "records"]) {
    if (Array.isArray(json[key])) return json[key];
  }
  const dated = Object.entries(json).filter(([key, value]) => /^\d{4}-\d{2}-\d{2}/.test(key) && Array.isArray(value));
  if (dated.length) return dated.flatMap(([date, rows]) => rows.map((row) => ({ ...row, date: row.date || date })));
  return [];
}

function newsCategory(raw) {
  const text = String(raw ?? "").trim();
  if (NEWS_CATS.has(text)) return text;
  const compact = text.replace(/\s/g, "");
  if (/^AI$/i.test(compact) || compact === "人工智能") return "AI";
  if (compact.includes("军事") || compact.includes("国防")) return "军事";
  if (compact.includes("金融") || compact.includes("宏观")) return "金融";
  if (compact.includes("科技")) return "科技";
  return text || "科技";
}

function podcastCategory(raw) {
  const text = String(raw ?? "").trim();
  const compact = text.replace(/\s/g, "");
  if (compact.includes("军事") || compact.includes("地缘")) return "军事与地缘";
  if (compact.includes("金融") || compact.includes("宏观")) return "金融与宏观";
  if (compact.includes("科技") || compact.includes("产品")) return "科技与产品";
  if (compact.includes("AI") || compact.includes("人工智能") || compact.includes("前沿")) return "AI 前沿";
  return text || "AI 前沿";
}

function kindFromHeading(title) {
  const compact = title.replace(/\s/g, "");
  if (/勘误|errata|免责声明|名词对照/i.test(compact)) return "drop";
  if (/逐字稿|转录稿|全文稿|transcript/i.test(compact)) return "transcript";
  if (/核心摘要|^摘要$|内容摘要|内容概览|summary/i.test(compact)) return "summary";
  if (/核心观点|主要观点|^观点$/.test(compact)) return "viewpoints";
  if (/原话|金句/.test(compact)) return "quotes";
  if (/非共识/.test(compact)) return "contrarian";
  if (/暴论/.test(compact)) return "hotTakes";
  if (/经验|方法论|playbook/i.test(compact)) return "heuristics";
  if (/故事/.test(compact)) return "stories";
  if (/章节|脉络|时间轴/.test(compact)) return "chapters";
  if (/要点|收获|takeaway|关键结论/i.test(compact)) return "takeaways";
  return "notes";
}

function hashId(value) {
  return createHash("sha1").update(value).digest("hex").slice(0, 12);
}

function sourceLabel(url) {
  if (!url) return "";
  if (/bilibili\.com/i.test(url)) return "Bilibili";
  if (/xiaoyuzhoufm\.com/i.test(url)) return "小宇宙";
  if (/youtube\.com|youtu\.be/i.test(url)) return "YouTube";
  if (/podcasts\.apple\.com/i.test(url)) return "Apple Podcasts";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "原文";
  }
}

function titlesOf(record) {
  const title = field(record, ["title", "name", "标题", "headline"]).replace(/\s+/g, " ").trim();
  const zh = field(record, ["displayTitle", "title_zh", "zh_title", "chineseTitle", "中文标题", "标题中文"]);
  if (hasCjk(title)) return { title, displayTitle: title, englishTitle: hasCjk(zh) ? "" : zh };
  const cleaned = title.length > 8 && title === title.toUpperCase()
    ? title.toLowerCase().replace(/(^|\s)([a-z])/g, (all, space, char) => `${space}${char.toUpperCase()}`)
    : title;
  if (zh && hasCjk(zh)) return { title: cleaned || zh, displayTitle: zh, englishTitle: cleaned };
  return { title: cleaned, displayTitle: cleaned, englishTitle: "" };
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function readJson(file) {
  const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  if (file.endsWith(".jsonl")) return text.split(/\n/).filter(Boolean).map((line) => JSON.parse(line));
  return JSON.parse(text);
}

function extractItems(html) {
  const lists = html.match(/<li\b[^>]*>[\s\S]*?<\/li>/gi) || [];
  const quotes = html.match(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/gi) || [];
  const paragraphs = html.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [];
  const chunks = lists.length ? lists : quotes.length ? quotes : paragraphs;
  const items = [];
  for (const chunk of chunks) {
    const timestamp = findTimestamp(chunk);
    const text = stripTimePrefix(cleanText(chunk));
    if (!text || isDisclaimer(text)) continue;
    items.push({
      text,
      timestamp,
      timestampLabel: timestamp != null ? formatClock(timestamp) : undefined,
    });
  }
  if (items.length) return items;
  return cleanText(html)
    .split(/\n+/)
    .map((line) => stripTimePrefix(line))
    .filter((line) => line && !isDisclaimer(line))
    .map((line) => {
      const timestamp = findTimestamp(line);
      return { text: stripTimePrefix(line), timestamp, timestampLabel: timestamp != null ? formatClock(timestamp) : undefined };
    });
}

function parseTranscriptHtml(html) {
  const blocks = html.match(/<(p|li|div|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi) || [];
  const segments = [];
  const source = blocks.length ? blocks : cleanText(html).split(/\n+/);
  for (const block of source) {
    const raw = typeof block === "string" && block.startsWith("<") ? block : "";
    const text = stripTimePrefix(raw ? cleanText(raw) : String(block));
    if (!text || isDisclaimer(text)) continue;
    const speakerMatch = raw.match(/data-speaker="([^"]+)"/i) || text.match(/^([^：:\n]{1,16})[：:]\s*([\s\S]+)$/);
    let speaker = "";
    let body = text;
    if (raw && /data-speaker=/i.test(raw)) speaker = speakerMatch?.[1]?.trim() || "";
    else if (!raw && speakerMatch && !/^https?/.test(speakerMatch[1])) {
      speaker = speakerMatch[1].trim();
      body = speakerMatch[2].trim();
    }
    if (mostlyLatin(body) && segments.length && !segments[segments.length - 1].original && !mostlyLatin(segments[segments.length - 1].text)) {
      segments[segments.length - 1].original = body;
      continue;
    }
    segments.push({
      speaker: speaker || undefined,
      text: body,
      timestamp: findTimestamp(raw || text),
    });
  }
  return segments.filter((segment) => segment.text && !isDisclaimer(segment.text));
}

function htmlSections(html) {
  const without = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");
  const parts = without.split(/(?=<h[1-3]\b)/i);
  const blocks = [];
  for (const part of parts) {
    const heading = part.match(/^<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/i);
    if (!heading) {
      blocks.push({ heading: "", html: part });
      continue;
    }
    blocks.push({ heading: cleanText(heading[2]), html: part.slice(heading[0].length) });
  }
  return blocks;
}

function metaFromPreamble(text) {
  const pick = (label) => {
    const match = text.match(new RegExp(`${label}\\s*[:：]\\s*([^\\n]+)`));
    return match ? match[1].trim() : "";
  };
  return {
    show: pick("节目") || pick("播客") || pick("栏目"),
    guest: pick("嘉宾") || pick("主讲") || pick("对谈"),
    date: parseDate(pick("日期") || pick("时间") || text),
    sourceUrl: (text.match(/https?:\/\/[^\s<"]+/) || [""])[0],
  };
}

function textOf(html) {
  return cleanText(html).replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim();
}

function stamp(card) {
  const value = Number((card.match(/data-t="(\d+)"/) || card.match(/[?&]t=(\d+)/) || [])[1]);
  return Number.isFinite(value) ? { timestamp: value, timestampLabel: formatClock(value) } : {};
}

function episodeFromRichHtml(html, file = "") {
  const h1 = textOf((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
  const byline = (html.match(/<div class="byline">([\s\S]*?)<\/div>/i) || [])[1] || "";
  const guest = textOf((byline.match(/<b>([\s\S]*?)<\/b>/) || [])[1] || "") || "张涛";
  const date = (html.match(/发布日期<\/span>\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/) || [])[1] || "";
  const bvid = findBvid(html) || findBvid(file);
  const sumHtml = (html.match(/<div class="sum">([\s\S]*?)<\/div>/i) || [])[1] || "";
  const paragraphs = [...sumHtml.matchAll(/<p>([\s\S]*?)<\/p>/gi)].map((match) => textOf(match[1])).filter(Boolean);
  const sections = [];
  if (paragraphs.length) sections.push({ id: "summary", title: "核心摘要", kind: "summary", paragraphs });

  const quotes = [...html.matchAll(/<figure class="quote card"[\s\S]*?<\/figure>/gi)].map((match) => {
    const card = match[0];
    return {
      text: textOf((card.match(/<blockquote>([\s\S]*?)<\/blockquote>/) || [])[1] || ""),
      detail: textOf((card.match(/<span class="ctx">([\s\S]*?)<\/span>/) || [])[1] || "") || undefined,
      ...stamp(card),
    };
  }).filter((item) => item.text);
  if (quotes.length) sections.push({ id: "quotes", title: "金句", kind: "quotes", items: quotes });

  const contrarian = [...html.matchAll(/<article class="contra card">[\s\S]*?<\/article>/gi)].map((match) => {
    const card = match[0];
    const views = [...card.matchAll(/<p>([\s\S]*?)<\/p>/gi)].map((item) => textOf(item[1]));
    return {
      text: views[1] || views[0] || "",
      detail: views[1] ? `常见看法：${views[0]}` : undefined,
      ...stamp(card),
    };
  }).filter((item) => item.text);
  if (contrarian.length) sections.push({ id: "contrarian", title: "非共识", kind: "contrarian", items: contrarian });

  const hotTakes = [...html.matchAll(/<article class="sharp card">[\s\S]*?<\/article>/gi)].map((match) => {
    const card = match[0];
    return {
      text: textOf((card.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || ""),
      detail: textOf((card.match(/<p>([\s\S]*?)<\/p>/i) || [])[1] || "") || undefined,
      ...stamp(card),
    };
  }).filter((item) => item.text);
  if (hotTakes.length) sections.push({ id: "hotTakes", title: "暴论", kind: "hotTakes", items: hotTakes });

  const stories = [...html.matchAll(/<article class="story card"[\s\S]*?<\/article>/gi)].map((match) => {
    const card = match[0];
    const body = textOf((card.match(/<div class="s-body">[\s\S]*?<p>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const lesson = textOf((card.match(/<div class="s-lesson">[\s\S]*?<p>([\s\S]*?)<\/p>/i) || [])[1] || "");
    return {
      text: textOf((card.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || ""),
      detail: [body, lesson ? `启示：${lesson}` : ""].filter(Boolean).join("\n"),
      ...stamp(card),
    };
  }).filter((item) => item.text);
  if (stories.length) sections.push({ id: "stories", title: "实战故事", kind: "stories", items: stories });

  const heuristics = [...html.matchAll(/<article class="pb card"[\s\S]*?<\/article>/gi)].map((match) => {
    const card = match[0];
    return {
      text: textOf((card.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || ""),
      detail: textOf((card.match(/<p>([\s\S]*?)<\/p>/i) || [])[1] || "") || undefined,
      ...stamp(card),
    };
  }).filter((item) => item.text);
  if (heuristics.length) sections.push({ id: "heuristics", title: "经验法则", kind: "heuristics", items: heuristics });

  const chapters = [...html.matchAll(/<li class="ch[^"]*"[\s\S]*?<\/li>/gi)].map((match) => {
    const card = match[0];
    return {
      text: textOf((card.match(/<span class="ch-name">([\s\S]*?)<\/span>/) || [])[1] || ""),
      detail: textOf((card.match(/<span class="ch-kind">([\s\S]*?)<\/span>/) || [])[1] || "") || undefined,
      ...stamp(card),
    };
  }).filter((item) => item.text);
  if (chapters.length) sections.push({ id: "chapters", title: "章节脉络", kind: "chapters", items: chapters });

  const transcript = [...html.matchAll(/<div class="tp"[^>]*>[\s\S]*?<\/div>/gi)].map((match) => {
    const card = match[0];
    const text = textOf((card.match(/<p>([\s\S]*?)<\/p>/i) || [])[1] || "");
    return { text, ...stamp(card) };
  }).filter((segment) => segment.text && !isDisclaimer(segment.text));

  return finishEpisode({
    title: h1,
    displayTitle: h1,
    guest,
    date,
    bvid,
    sourceUrl: bvid ? `https://www.bilibili.com/video/${bvid}/` : "",
    summary: paragraphs.join("\n\n"),
    sections,
    transcript,
    file,
  });
}

export function episodeFromHtml(html, file = "") {
  if (/class="quote card"|class="tx"/.test(html)) return episodeFromRichHtml(html, file);
  const blocks = htmlSections(html);
  const h1 = blocks.find((block) => /<h1\b/i.test(html) && block.heading && blocks.indexOf(block) === blocks.findIndex((item) => item.heading));
  const titleTag = html.match(/<title>([\s\S]*?)<\/title>/i);
  const preamble = cleanText(blocks.find((block) => !block.heading)?.html || "");
  const meta = metaFromPreamble(`${preamble}\n${cleanText(html.slice(0, 1500))}`);
  const record = {
    title: h1?.heading || cleanText(titleTag?.[1] || "") || path.basename(file, path.extname(file)),
    ...meta,
    bvid: findBvid(html) || findBvid(file),
  };
  const sections = [];
  let transcript = [];
  for (const block of blocks) {
    if (!block.heading) continue;
    const kind = kindFromHeading(block.heading);
    if (kind === "drop") continue;
    if (kind === "transcript") {
      transcript = parseTranscriptHtml(block.html);
      continue;
    }
    const items = extractItems(block.html);
    if (!items.length) continue;
    if (kind === "summary") {
      sections.push({ id: "summary", title: SECTION_TITLES.summary, kind, paragraphs: items.map((item) => item.text) });
    } else {
      sections.push({ id: kind, title: SECTION_TITLES[kind] || block.heading, kind, items });
    }
  }
  sections.sort((a, b) => SECTION_ORDER.indexOf(a.kind) - SECTION_ORDER.indexOf(b.kind));
  const summary = sections.find((section) => section.kind === "summary")?.paragraphs?.join("\n") || "";
  return finishEpisode({ ...record, summary, sections, transcript, file });
}

function plainInline(text) {
  return String(text ?? "")
    .replace(/\*\*/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function clockToSeconds(value) {
  const parts = String(value).split(":").map((part) => Number(part));
  if (parts.some((part) => Number.isNaN(part))) return undefined;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return undefined;
}

function cleanGuest(value) {
  return String(value ?? "")
    .replace(/（[^）]*(字幕|未核实|声纹|Whisper|whisper)[^）]*）/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[、；;]\s*$/, "");
}

function bulletMeta(text) {
  const pick = (label) => {
    const match = text.match(new RegExp(`^\\s*[-*]\\s*${label}\\s*[:：]\\s*(.+)$`, "m"));
    return match ? match[1].trim() : "";
  };
  const dateLine = pick("日期");
  const episodeDate = dateLine.match(/节目日期\s*(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2})/);
  const links = [...text.matchAll(/\((https?:\/\/[^)\s]+)\)/g)].map((match) => match[1]);
  const notedGuest = text.match(/嘉宾为\s*([^，。；\n]+)/);
  return {
    show: pick("节目"),
    guest: cleanGuest(pick("嘉宾") || notedGuest?.[1] || ""),
    date: parseDate(episodeDate?.[1] || dateLine),
    category: pick("分类"),
    sourceUrl: links.find((link) => /bilibili\.com|youtube\.com|youtu\.be|xiaoyuzhoufm\.com|podcasts\.apple\.com/i.test(link)) || links[0] || "",
  };
}

function headingMeta(heading) {
  const time = heading.match(/(\d{1,2}:\d{2}:\d{2}|\d{1,2}:\d{2})/);
  const timestamp = time ? clockToSeconds(time[1]) : undefined;
  const speaker = heading
    .replace(/\d{1,2}:\d{2}(?::\d{2})?(?:\s*[–—-]\s*\d{1,2}:\d{2}(?::\d{2})?)?/g, " ")
    .replace(/[·•|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { timestamp, speaker: speaker || undefined };
}

function parseLooseTranscript(body) {
  const segments = [];
  for (const block of body.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean)) {
    if (isDisclaimer(block)) continue;
    const zh = [];
    const en = [];
    for (const line of block.split("\n")) {
      if (/^\s*>/.test(line)) en.push(line.replace(/^\s*>\s?/, ""));
      else zh.push(line);
    }
    const text = scrub(zh.join("\n"));
    const original = scrub(en.join("\n"));
    if (!text || isDisclaimer(text)) continue;
    const speakerMatch = text.match(/^([^：:\n]{1,16})[：:]\s*([\s\S]+)$/);
    const named = speakerMatch && !/^https?/.test(speakerMatch[1]);
    segments.push({
      speaker: named ? speakerMatch[1].trim() : undefined,
      text: named ? speakerMatch[2].trim() : text,
      original: original || undefined,
    });
  }
  return segments;
}

function parseTranscriptMarkdown(body) {
  const chunks = String(body).split(/\n(?=###\s+)/);
  const segments = [];
  for (const chunk of chunks) {
    if (!chunk.startsWith("###")) continue;
    const match = chunk.match(/^###\s+(?:\d+\s*[·.]\s*)?([^\n]*)\n([\s\S]*)$/);
    const rest = match?.[2] ?? "";
    if (isDisclaimer(rest) && rest.trim().length < 500) continue;
    const { timestamp, speaker } = headingMeta(match?.[1] || "");
    const zh = [];
    const en = [];
    let quoting = false;
    for (const line of rest.split("\n")) {
      if (/^\s*>/.test(line)) {
        quoting = true;
        en.push(line.replace(/^\s*>\s?/, ""));
      } else if (!line.trim()) {
        (quoting ? en : zh).push("");
      } else {
        quoting = false;
        zh.push(line);
      }
    }
    const text = scrub(zh.join("\n"));
    const original = scrub(en.join("\n"));
    if (!text || isDisclaimer(text)) continue;
    segments.push({
      speaker,
      text,
      original: original && !isDisclaimer(original) ? original : undefined,
      timestamp,
    });
  }
  return segments.length ? segments : parseLooseTranscript(body);
}

function bulletItems(body) {
  const items = [];
  for (const line of String(body).split("\n")) {
    if (!/^\s*[-*]\s+/.test(line)) continue;
    const raw = line.replace(/^\s*[-*]\s+/, "").trim();
    if (!raw || isDisclaimer(raw)) continue;
    const labeled = raw.match(/^\*\*([^*]+)\*\*\s*[：:]\s*(.+)$/);
    items.push(labeled
      ? { text: plainInline(labeled[1]), detail: plainInline(labeled[2]) }
      : { text: plainInline(raw) });
  }
  return items.filter((item) => item.text);
}

function paragraphList(body) {
  return String(body)
    .split(/\n\s*\n/)
    .map((part) => plainInline(part.replace(/\n/g, " ")))
    .filter((part) => part && !isDisclaimer(part) && !part.startsWith("#"));
}

function splitH3(body) {
  const parts = String(body).split(/\n(?=###\s+)/);
  return {
    main: parts[0] || "",
    subs: parts.slice(1).map((part) => {
      const match = part.match(/^###\s+([^\n]+)\n([\s\S]*)$/);
      return { heading: match?.[1]?.trim() || "", body: match?.[2] || "" };
    }),
  };
}

function parseAttributedQuotes(body) {
  const items = [];
  for (const chunk of String(body).split(/\n\s*\n/)) {
    const lines = chunk.split("\n").map((line) => line.trim()).filter(Boolean);
    const quoted = lines.filter((line) => line.startsWith(">")).map((line) => line.replace(/^>\s?/, ""));
    if (!quoted.length) continue;
    const zh = quoted.filter((line) => /[\u4e00-\u9fff]/.test(line)).join("");
    const en = quoted.filter((line) => !/[\u4e00-\u9fff]/.test(line)).join(" ");
    const attr = lines.find((line) => /^[—–]/.test(line));
    const text = plainInline(zh || quoted[0]);
    if (!text || isDisclaimer(text)) continue;
    const detail = [en, attr?.replace(/^[—–]\s*/, "")].filter(Boolean).join(" · ");
    items.push({ text, detail: detail || undefined });
  }
  return items;
}

function markdownSections(markdown) {
  const lines = String(markdown).replace(/^\uFEFF/, "").split(/\r?\n/);
  let front = "";
  let body = lines;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (end > 0) {
      front = lines.slice(1, end).join("\n");
      body = lines.slice(end + 1);
    }
  }
  const sections = [{ heading: "", lines: [] }];
  let h1 = "";
  for (const line of body) {
    if (/^#\s+/.test(line) && !/^##/.test(line)) {
      h1 = line.replace(/^#\s+/, "").trim();
      continue;
    }
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) sections.push({ heading: heading[1].trim(), lines: [] });
    else sections[sections.length - 1].lines.push(line);
  }
  const meta = {};
  for (const line of front.split(/\n/)) {
    const match = /^([A-Za-z0-9_\u4e00-\u9fff]+)\s*:\s*(.*)$/.exec(line.trim());
    if (match) meta[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, sections, h1 };
}

function inferShow(title) {
  const match = String(title).match(/^([^：:]{2,48})[：:]/);
  return match ? match[1].trim() : "";
}

function inferGuest(title, preamble) {
  const noted = preamble.match(/嘉宾为\s*([^，。；\n]+)/);
  if (noted) return noted[1].trim();
  const founder = title.match(/创始人\s+([A-Z][\w'.-]+(?:\s+[A-Z][\w'.-]+){0,2})/);
  if (founder) return founder[1].trim();
  const named = title.match(/的\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)/);
  return named ? named[1].trim() : "";
}

export function episodeFromMarkdown(markdown, file = "") {
  const { meta, sections, h1 } = markdownSections(markdown);
  const preamble = sections.find((section) => !section.heading)?.lines.join("\n") || "";
  const inline = { ...metaFromPreamble(preamble), ...Object.fromEntries(Object.entries(bulletMeta(preamble)).filter(([, value]) => value)) };
  const built = [];
  let transcript = [];
  for (const section of sections) {
    if (!section.heading) continue;
    const kind = kindFromHeading(section.heading);
    const text = section.lines.join("\n");
    if (kind === "drop") continue;
    if (kind === "transcript") {
      transcript = parseTranscriptMarkdown(text);
      continue;
    }
    if (kind === "summary") {
      const paragraphs = paragraphList(text);
      if (paragraphs.length) built.push({ id: "summary", title: SECTION_TITLES.summary, kind, paragraphs });
      continue;
    }
    if (kind === "viewpoints") {
      const { main, subs } = splitH3(text);
      const views = bulletItems(main);
      if (views.length) built.push({ id: "viewpoints", title: SECTION_TITLES.viewpoints, kind, items: views });
      else {
        const paragraphs = paragraphList(main);
        if (paragraphs.length) built.push({ id: "viewpoints", title: SECTION_TITLES.viewpoints, kind, items: paragraphs.map((item) => ({ text: item })) });
      }
      for (const sub of subs) {
        const subKind = kindFromHeading(sub.heading);
        if (subKind === "takeaways") {
          const items = bulletItems(sub.body);
          if (items.length) built.push({ id: "takeaways", title: SECTION_TITLES.takeaways, kind: "takeaways", items });
        } else if (subKind === "quotes") {
          const items = parseAttributedQuotes(sub.body);
          if (items.length) built.push({ id: "quotes", title: "原话", kind: "quotes", items });
        }
      }
      continue;
    }
    if (kind === "quotes") {
      const items = parseAttributedQuotes(text);
      if (items.length) built.push({ id: "quotes", title: SECTION_TITLES.quotes, kind, items });
      continue;
    }
    const items = bulletItems(text);
    const fallback = items.length ? items : paragraphList(text).map((item) => ({ text: item }));
    if (fallback.length) built.push({ id: kind, title: SECTION_TITLES[kind] || section.heading, kind, items: fallback });
  }
  built.sort((a, b) => SECTION_ORDER.indexOf(a.kind) - SECTION_ORDER.indexOf(b.kind));
  const title = meta.title || meta["标题"] || h1 || path.basename(file, path.extname(file));
  const summary = built.find((section) => section.kind === "summary")?.paragraphs?.join("\n\n")
    || built.find((section) => section.kind === "viewpoints")?.items?.slice(0, 2).map((item) => item.text).join(" ")
    || "";
  return finishEpisode({
    title,
    show: meta.show || meta["节目"] || inline.show || inferShow(title),
    guest: cleanGuest(meta.guest || meta["嘉宾"] || inline.guest || inferGuest(title, preamble)),
    date: parseDate(meta.date || meta["日期"] || inline.date),
    category: meta.category || meta["分类"] || inline.category || "",
    sourceUrl: meta.url || meta.link || meta["链接"] || inline.sourceUrl,
    bvid: findBvid(meta.bvid || meta.url || inline.sourceUrl || file),
    summary,
    sections: built,
    transcript,
    file,
  });
}

function finishEpisode(record) {
  const titles = titlesOf(record);
  const bvid = record.bvid || findBvid(record.sourceUrl) || findBvid(record.file) || findBvid(record.title);
  const sourceUrl = record.sourceUrl || (bvid ? `https://www.bilibili.com/video/${bvid}/` : "");
  const explicit = record.id && /^[A-Za-z0-9_-]{4,140}$/.test(String(record.id)) ? String(record.id) : "";
  const slug = explicit || bvid || `p-${hashId(`${record.date}|${titles.title}`)}`;
  const summary = scrub(record.summary || record.sections?.find((section) => section.kind === "summary")?.paragraphs?.join("\n") || "");
  return {
    slug,
    title: titles.title,
    displayTitle: titles.displayTitle || titles.title,
    englishTitle: titles.englishTitle || "",
    show: record.show || "",
    guest: cleanGuest(record.guest || ""),
    date: parseDate(record.date) || "",
    category: podcastCategory(record.category || ""),
    summary,
    sourceUrl,
    sourceLabel: sourceLabel(sourceUrl),
    bvid: bvid || undefined,
    sections: (record.sections || []).map((section, index) => ({
      ...section,
      id: `${section.kind || "notes"}-${index}`,
    })),
    transcript: (record.transcript || []).filter((segment) => segment.text && !isDisclaimer(segment.text)),
  };
}

function applyPairs(episode, pairs) {
  const text = (value) => applyGlossary(scrub(value || ""), pairs, episode.bvid);
  return {
    ...episode,
    title: text(episode.title),
    displayTitle: text(episode.displayTitle),
    englishTitle: episode.englishTitle ? applyGlossary(episode.englishTitle, pairs, episode.bvid) : "",
    show: text(episode.show),
    guest: text(episode.guest),
    summary: text(episode.summary),
    sections: episode.sections.map((section) => ({
      ...section,
      title: text(section.title) || section.title,
      paragraphs: section.paragraphs?.map(text).filter(Boolean),
      items: section.items?.map((item) => ({ ...item, text: text(item.text), detail: item.detail ? text(item.detail) : undefined })).filter((item) => item.text),
    })),
    transcript: episode.transcript
      .map((segment) => ({
        ...segment,
        speaker: segment.speaker ? text(segment.speaker) : undefined,
        text: text(segment.text),
        original: segment.original && !isDisclaimer(segment.original) ? applyGlossary(segment.original, pairs, episode.bvid) : undefined,
      }))
      .filter((segment) => segment.text && !isDisclaimer(segment.text)),
  };
}

function newsFromRecords(records, pairs) {
  const seen = new Set();
  const items = [];
  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    const title = applyGlossary(scrub(field(record, ["title", "name", "headline", "标题"])), pairs);
    const summary = applyGlossary(scrub(field(record, ["summary", "abstract", "description", "desc", "content", "摘要", "简介", "概述"])), pairs);
    const source = applyGlossary(field(record, ["source", "source_name", "publisher", "site", "media", "来源", "媒体"]), pairs);
    const url = field(record, ["url", "link", "href", "source_url", "原文链接", "链接"]);
    const date = parseDate(field(record, ["date", "day", "published_at", "publish_date", "published", "日期", "时间"]) || record.date);
    const category = newsCategory(field(record, ["domain", "category", "cat", "type", "分类", "类别"]));
    if (!title || isDisclaimer(title)) continue;
    const key = `${date}|${title}|${url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ id: hashId(key), date, category, title, summary, source, url });
  }
  return items.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, "zh"));
}

function locate(files, predicate) {
  return files.find(predicate) || "";
}

export function buildLibrary(directory) {
  const files = walk(directory);
  const glossaryFile = locate(files, (file) => path.basename(file) === "tech_glossary.json");
  const pairs = glossaryFile ? compileGlossary(readJson(glossaryFile)) : [];
  const newsFile = locate(files, (file) => path.basename(file) === "news_deduped.json")
    || locate(files, (file) => /news.*\.json$/i.test(path.basename(file)) && !file.includes(`${path.sep}data${path.sep}`));
  const news = newsFile ? newsFromRecords(asList(readJson(newsFile)), pairs) : [];

  const manifestFile = locate(files, (file) => path.basename(file) === "manifest.json");
  const manifestRows = manifestFile ? asList(readJson(manifestFile)) : [];
  const docFiles = files.filter((file) => /\.(md|markdown|html|htm|txt)$/i.test(file) && !file.endsWith("tech_glossary.json"));
  const episodes = [];

  const consumeDoc = (file, extra = {}) => {
    const text = readFileSync(file, "utf8");
    const episode = /\.html?$/i.test(file) ? episodeFromHtml(text, file) : episodeFromMarkdown(text, file);
    episodes.push(applyPairs({
      ...episode,
      ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value)),
      title: extra.title || episode.title,
      displayTitle: extra.displayTitle || episode.displayTitle,
    }, pairs));
  };

  if (manifestRows.length) {
    const base = path.dirname(manifestFile);
    for (const row of manifestRows) {
      const hinted = field(row, ["md_path", "file", "path", "doc", "markdown", "html", "source_file"]);
      const resolved = hinted ? [path.resolve(base, hinted), path.resolve(directory, hinted)].find((candidate) => files.includes(candidate)) : "";
      if (resolved) {
        const text = readFileSync(resolved, "utf8");
        const parsed = /\.html?$/i.test(resolved) ? episodeFromHtml(text, resolved) : episodeFromMarkdown(text, resolved);
        const titles = titlesOf({ ...parsed, ...row, title: field(row, ["title", "标题"]) || parsed.title });
        episodes.push(applyPairs(finishEpisode({
          ...parsed,
          id: path.basename(resolved, path.extname(resolved)),
          title: titles.title || parsed.title,
          displayTitle: parsed.displayTitle || titles.displayTitle,
          show: field(row, ["show", "podcast", "program", "节目"]) || parsed.show,
          guest: cleanGuest(field(row, ["guest", "speaker", "嘉宾"]) || parsed.guest),
          date: parseDate(row.ep_date) || parseDate(field(row, ["date", "日期"])) || parsed.date,
          category: field(row, ["category", "分类"]) || parsed.category,
          sourceUrl: field(row, ["url", "link", "audio_url", "video_url", "链接"]) || parsed.sourceUrl,
          bvid: findBvid(field(row, ["bvid", "bv", "url"])) || parsed.bvid,
          summary: parsed.summary || field(row, ["summary", "摘要"]),
          sections: parsed.sections,
          transcript: parsed.transcript,
          file: resolved,
        }), pairs));
      } else {
        episodes.push(applyPairs(finishEpisode({
          id: field(row, ["id", "slug", "doc_id"]),
          title: field(row, ["title", "标题", "name"]),
          displayTitle: field(row, ["displayTitle", "title_zh", "中文标题"]),
          show: field(row, ["show", "podcast", "program", "节目"]),
          guest: field(row, ["guest", "speaker", "嘉宾"]),
          date: field(row, ["date", "日期"]),
          category: field(row, ["category", "分类"]),
          summary: field(row, ["summary", "摘要", "abstract"]),
          sourceUrl: field(row, ["url", "link", "audio_url", "video_url", "链接"]),
          bvid: findBvid(JSON.stringify(row)),
          sections: Array.isArray(row.sections) ? row.sections : [],
          transcript: Array.isArray(row.transcript) ? row.transcript : [],
        }), pairs));
      }
    }
  } else {
    for (const file of docFiles) consumeDoc(file);
  }

  const benchmark = docFiles.find((file) => /BV1eEyGz9EaP|技术与人的边界/.test(file));
  if (benchmark) {
    const rich = applyPairs(/\.(html?)$/i.test(benchmark) ? episodeFromHtml(readFileSync(benchmark, "utf8"), benchmark) : episodeFromMarkdown(readFileSync(benchmark, "utf8"), benchmark), pairs);
    const index = episodes.findIndex((episode) => episode.bvid === rich.bvid || episode.slug === rich.slug || episode.displayTitle === rich.displayTitle);
    if (index >= 0) {
      const previous = episodes[index];
      episodes[index] = {
        ...previous,
        ...rich,
        slug: previous.slug || rich.slug,
        show: previous.show || rich.show,
        guest: rich.guest || previous.guest,
        date: previous.date || rich.date,
        category: previous.category || rich.category,
        sourceUrl: previous.sourceUrl || rich.sourceUrl,
        displayTitle: rich.displayTitle || previous.displayTitle,
        title: rich.title || previous.title,
        bvid: rich.bvid || previous.bvid,
        sections: rich.sections.length ? rich.sections : previous.sections,
        transcript: rich.transcript.length ? rich.transcript : previous.transcript,
        summary: rich.summary || previous.summary,
      };
    } else if (rich.displayTitle) episodes.push(rich);
  }

  const seen = new Set();
  const deduped = [];
  for (const episode of episodes) {
    if (!episode.displayTitle || isDisclaimer(episode.displayTitle)) continue;
    const key = episode.slug || episode.bvid || episode.sourceUrl || `${episode.date}|${episode.displayTitle}`;
    if (seen.has(key) || seen.has(episode.slug)) continue;
    seen.add(key);
    seen.add(episode.slug);
    deduped.push(episode);
  }
  deduped.sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.displayTitle.localeCompare(b.displayTitle, "zh"));
  return { news, episodes: deduped, glossaryRules: Array.isArray(pairs) ? pairs.length : (pairs.global?.length || 0) };
}

function writeLibrary({ news, episodes }) {
  rmSync(path.join(dataDir, "podcasts"), { recursive: true, force: true });
  mkdirSync(path.join(dataDir, "podcasts"), { recursive: true });
  writeFileSync(path.join(dataDir, "news.json"), `${JSON.stringify(news, null, 2)}\n`);
  const index = episodes.map(({ sections, transcript, ...meta }) => meta);
  writeFileSync(path.join(dataDir, "podcasts", "index.json"), `${JSON.stringify(index, null, 2)}\n`);
  for (const episode of episodes) {
    writeFileSync(path.join(dataDir, "podcasts", `${episode.slug}.json`), `${JSON.stringify(episode, null, 2)}\n`);
  }
  const taxonomy = applyTaxonomy(dataDir);
  if (taxonomy.applied) {
    console.log(`栏目 ${taxonomy.shows} 个，早报 ${taxonomy.issues} 期，Odd Lots ${taxonomy.oddLots} 期。`);
  }
}

function resolveInput(argv) {
  const given = argv.filter((arg) => !arg.startsWith("--"));
  if (given.length) return path.resolve(given[0]);
  return DEFAULT_ARCHIVES.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) || "";
}

function materialize(input) {
  const stat = statSync(input);
  if (stat.isDirectory()) return { dir: input, cleanup: null };
  const dir = mkdtempSync(path.join(tmpdir(), "kb-seed-"));
  execFileSync("tar", ["-xzf", input, "-C", dir], { stdio: "inherit" });
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function selfTest() {
  const dir = mkdtempSync(path.join(tmpdir(), "kb-self-"));
  try {
    mkdirSync(path.join(dir, "feishu-podcast-kb", "docs"), { recursive: true });
    mkdirSync(path.join(dir, "podcast-summaries", "BV1eEyGz9EaP"), { recursive: true });
    mkdirSync(path.join(dir, "podcast-summaries", "tools"), { recursive: true });
    writeFileSync(path.join(dir, "podcast-summaries", "tools", "tech_glossary.json"), JSON.stringify({
      corrections: [{ from: "曼努斯", to: "Manus" }],
    }));
    writeFileSync(path.join(dir, "feishu-podcast-kb", "news_deduped.json"), JSON.stringify([
      { title: "同一条", summary: "甲", source: "甲", url: "https://example.com/a", date: "2026-11-09", category: "AI" },
      { title: "同一条", summary: "甲", source: "甲", url: "https://example.com/a", date: "2026-11-09", category: "AI" },
      { title: "市场波动", summary: "乙", source: "财新", url: "https://example.com/b", date: "2026年11月10日", category: "金融" },
    ]));
    writeFileSync(path.join(dir, "feishu-podcast-kb", "manifest.json"), JSON.stringify({
      episodes: [{
        title: "晨间对谈",
        show: "测试节目",
        guest: "林夏",
        date: "2026-11-12",
        category: "科技与产品",
        url: "https://www.xiaoyuzhoufm.com/episode/abc",
        file: "docs/morning.md",
      }],
    }));
    writeFileSync(path.join(dir, "feishu-podcast-kb", "docs", "morning.md"), `---
title: 晨间对谈
---
## 核心摘要
曼努斯把产品从浏览器里拆了出来。

## 核心观点
- 新体验不要嫁接在旧工具上

## 逐字稿
林夏：今天先听一段中文整理。
> This original line should stay folded away from the disclaimer.

本转写由 Whisper 生成，可能存在字幕误差。
`);
    writeFileSync(path.join(dir, "podcast-summaries", "BV1eEyGz9EaP", "Manus创始人张涛北大AI课：技术与人的边界.html"), `<!doctype html>
<html><head><title>Manus创始人张涛北大AI课：技术与人的边界</title></head>
<body>
<p>嘉宾：张涛</p>
<p>日期：2026-11-18</p>
<h2>核心摘要</h2>
<p>曼努斯的课把技术问题收束到人的边界。</p>
<h2>金句</h2>
<blockquote><a href="https://www.bilibili.com/video/BV1eEyGz9EaP/?t=72">01:12</a> 需求比技术更重要</blockquote>
<h2>章节脉络</h2>
<ul><li><a href="https://www.bilibili.com/video/BV1eEyGz9EaP/?t=130">02:10</a> 砍掉浏览器</li></ul>
<h2>勘误</h2>
<table><tr><td>Whisper 声纹分离误差表</td></tr></table>
<h2>逐字稿</h2>
<p>本转写由 Whisper 生成，字幕可能存在误差。</p>
<p data-speaker="张涛">人还是得自己做判断。</p>
<p class="original">People still have to make the call.</p>
</body></html>`);
    const library = buildLibrary(dir);
    assert.equal(library.news.length, 2);
    assert.equal(library.news[0].category, "金融");
    assert.equal(library.episodes.length, 2);
    const manus = library.episodes.find((episode) => episode.bvid === "BV1eEyGz9EaP");
    assert.ok(manus);
    assert.match(manus.summary, /Manus/);
    assert.equal(manus.guest, "张涛");
    const quote = manus.sections.find((section) => section.kind === "quotes")?.items?.[0];
    assert.equal(quote?.timestamp, 72);
    assert.match(quote?.text || "", /需求比技术/);
    assert.equal(JSON.stringify(manus).includes("Whisper"), false);
    assert.equal(JSON.stringify(manus).includes("声纹"), false);
    const daily = library.episodes.find((episode) => episode.show === "测试节目");
    assert.ok(daily);
    assert.match(daily.summary, /Manus/);
    assert.equal(daily.transcript.some((segment) => /Whisper/.test(segment.text)), false);
    assert.equal(daily.transcript.some((segment) => segment.original), true);
    console.log("ingest self-test ok");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const input = resolveInput(process.argv.slice(2));
  if (!input) {
    console.log("没有找到种子档案。把 site-seed-bundle.tar.gz 路径传给 npm run ingest -- <archive>。");
    return;
  }
  const { dir, cleanup } = materialize(input);
  try {
    const library = buildLibrary(dir);
    writeLibrary(library);
    console.log(`写入新闻 ${library.news.length} 条，播客 ${library.episodes.length} 篇，术语 ${library.glossaryRules} 条。`);
  } finally {
    cleanup?.();
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked && process.argv.includes("--self-test")) await selfTest();
else if (invoked) await main();
