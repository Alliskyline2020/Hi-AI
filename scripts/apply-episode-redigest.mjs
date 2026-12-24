#!/usr/bin/env node
/**
 * apply-episode-redigest — 验证并应用子 Agent / 人工生成的精读补丁到播客 JSON，
 * 同步更新 index.json、shows.json 和 .sync/redigest-state.json。
 *
 * 用法：
 *   node scripts/apply-episode-redigest.mjs --dump <slug>           # 导出便于阅读的带行号+时间戳纯文本逐字稿到 stdout
 *   node scripts/apply-episode-redigest.mjs <slug> <patch.json>     # 校验并应用精读+逐字稿修正补丁
 *   node scripts/apply-episode-redigest.mjs --sync-index            # 根据磁盘上的所有单集重建 index.json & shows.json 摘要/分类/计数
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deduplicateSections } from "./dedup-sections.mjs";
import { formatClock, isDisclaimer, scrub } from "./ingest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const podDir = path.join(root, "data", "podcasts");
const statePath = path.join(root, ".sync", "redigest-state.json");

const CATEGORY_NORM = {
  AI: "AI 前沿",
  "AI 前沿": "AI 前沿",
  科技: "科技与产品",
  "科技与产品": "科技与产品",
  金融: "金融与宏观",
  "金融与宏观": "金融与宏观",
  军事: "军事与地缘",
  "军事与地缘": "军事与地缘",
};

const BOILERPLATE_PATTERNS = [
  /主流做法是.{0,80}的自然延续/,
  /多数人会把这一点理解成常规叙事的延续/,
];

const GENERIC_SPEAKERS = new Set(["主讲", "说话人", "A", "B", "C", "D"]);

function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applyGlossaryPairs(text, pairs) {
  let out = String(text ?? "");
  // Longest first so specific phrases win over shorter substrings
  const sorted = [...(pairs || [])]
    .filter((p) => Array.isArray(p) && p[0] && p[1] != null && p[0] !== p[1])
    .sort((a, b) => String(b[0]).length - String(a[0]).length);
  for (const [from, to] of sorted) {
    out = out.replace(new RegExp(escapeRegExp(String(from)), "g"), String(to));
  }
  return out;
}

function stripHallucinationPrefix(text) {
  return String(text ?? "")
    .replace(/^(?:You\.(?=\s*(?:Hello|哈喽|大家好|[\u4e00-\u9fff]))|我?Young\s+hat\s+sing[。.!！\s]*|我?Young\s+hearts\s+kiking[^。\n]*[。\s]*)/i, "")
    .trim();
}

function validateAndNormalizeSections(rawSections, maxTs) {
  if (!Array.isArray(rawSections) || rawSections.length < 5) {
    throw new Error(`Expected >= 5 sections, got ${rawSections?.length ?? 0}`);
  }
  const sections = [];
  let idx = 0;

  for (const sec of rawSections) {
    if (!sec || !sec.kind || !sec.title) continue;
    const kind = String(sec.kind).trim();
    const title = String(sec.title).trim();

    if (kind === "summary") {
      const paragraphs = (sec.paragraphs || [])
        .map((p) => scrub(String(p || "")))
        .filter((p) => p.length >= 40);
      if (paragraphs.length < 3 || paragraphs.length > 5) {
        throw new Error(`summary must have 3-5 substantial paragraphs, got ${paragraphs.length}`);
      }
      sections.push({ id: `summary-${idx++}`, title: "核心摘要", kind: "summary", paragraphs });
      continue;
    }

    const items = (sec.items || [])
      .map((it) => {
        const text = scrub(String(it?.text || ""));
        const detail = it?.detail ? scrub(String(it.detail)) : undefined;
        if (!text) return null;
        for (const pat of BOILERPLATE_PATTERNS) {
          if (pat.test(text) || (detail && pat.test(detail))) {
            throw new Error(`Rejected mechanical boilerplate in ${kind}: ${(detail || text).slice(0, 80)}`);
          }
        }
        if (kind === "quotes" && detail && /——\s*(主讲|说话人)\s*$/.test(detail)) {
          throw new Error(`Quote uses generic speaker label: ${detail}`);
        }
        if (kind === "stories" && (!detail || !/\n启示：/.test(detail))) {
          throw new Error(`Story "${text}" detail must contain "\\n启示：" separator`);
        }
        let ts = it?.timestamp != null && Number.isFinite(Number(it.timestamp)) ? Math.round(Number(it.timestamp)) : undefined;
        if (ts != null) {
          if (ts < 0) ts = 0;
          if (maxTs > 0 && ts > maxTs + 60) ts = Math.min(ts, maxTs);
        }
        const out = { text };
        if (detail) {
          if (kind === "contrarian" && !/^常见看法：/.test(detail)) {
            out.detail = `常见看法：${detail}`;
          } else {
            out.detail = detail;
          }
        } else if (kind === "contrarian") {
          throw new Error(`Contrarian item "${text.slice(0, 30)}" is missing detail ("常见看法：...")`);
        }
        if (ts != null) {
          out.timestamp = ts;
          out.timestampLabel = formatClock(ts);
        }
        return out;
      })
      .filter(Boolean);

    if (items.length) {
      sections.push({ id: `${kind}-${idx++}`, title, kind, items });
    }
  }

  const { sections: deduped } = deduplicateSections(sections, { isEn: false });
  sections.length = 0;
  sections.push(...deduped);
  const kinds = new Set(sections.map((s) => s.kind));
  for (const req of ["summary", "quotes", "contrarian", "hotTakes", "stories", "heuristics", "chapters"]) {
    if (!kinds.has(req)) throw new Error(`Missing required PKU gold-template section: ${req}`);
  }
  return sections;
}

function syncIndexAndShows() {
  const indexPath = path.join(podDir, "index.json");
  const showsPath = path.join(podDir, "shows.json");
  const index = readJson(indexPath, []);
  const shows = readJson(showsPath, []);

  const nextIndex = index.map((meta) => {
    const ep = readJson(path.join(podDir, `${meta.slug}.json`), null);
    if (!ep) return meta;
    return {
      ...meta,
      title: ep.title,
      displayTitle: ep.displayTitle,
      show: ep.show || meta.show,
      showId: ep.showId || meta.showId,
      showName: ep.showName || meta.showName,
      showRaw: ep.showRaw || meta.showRaw,
      publisher: ep.publisher ?? meta.publisher,
      host: ep.host || meta.host,
      guest: ep.guest,
      category: ep.category,
      summary: ep.summary,
    };
  });

  for (const show of shows) {
    const rows = nextIndex.filter((e) => e.showId === show.showId);
    show.episodeCount = rows.length;
    show.latestDate = rows.map((r) => r.date).sort().at(-1) || "";
  }

  writeJson(indexPath, nextIndex);
  writeJson(showsPath, shows);
  return { episodes: nextIndex.length, shows: shows.length };
}

const args = process.argv.slice(2);

if (args[0] === "--dump" && args[1]) {
  const slug = args[1];
  const ep = readJson(path.join(podDir, `${slug}.json`));
  if (!ep) {
    console.error(`Episode not found: ${slug}`);
    process.exit(1);
  }
  console.log(`SLUG: ${ep.slug}`);
  console.log(`TITLE: ${ep.displayTitle || ep.title}`);
  console.log(`SHOW: ${ep.showName || ep.show || ""}`);
  console.log(`HOST: ${ep.host || ""}`);
  console.log(`GUEST: ${ep.guest || ""}`);
  console.log(`DATE: ${ep.date || ""}`);
  console.log(`CATEGORY: ${ep.category || ""}`);
  console.log(`SOURCE: ${ep.sourceUrl || ""}`);
  console.log(`PARAS: ${ep.transcript.length}`);
  console.log(`--- TRANSCRIPT ---`);
  ep.transcript.forEach((seg, i) => {
    const ts = seg.timestamp != null ? `${seg.timestamp}s/${formatClock(seg.timestamp)}` : "no-ts";
    console.log(`[${i}] (${ts}) ${seg.speaker ? `<${seg.speaker}> ` : ""}${seg.text}`);
  });
  process.exit(0);
}

if (args[0] === "--sync-index") {
  const res = syncIndexAndShows();
  console.log(`Synced index.json (${res.episodes} episodes) & shows.json (${res.shows} shows).`);
  process.exit(0);
}

const [slug, patchFile] = args;
if (!slug || !patchFile) {
  console.error("Usage: node scripts/apply-episode-redigest.mjs <slug> <patch.json>");
  process.exit(1);
}

const epPath = path.join(podDir, `${slug}.json`);
const ep = readJson(epPath);
if (!ep) {
  console.error(`Episode not found: ${slug}`);
  process.exit(1);
}
const patch = readJson(patchFile);
if (!patch) {
  console.error(`Patch file not found: ${patchFile}`);
  process.exit(1);
}

const maxTs = Math.max(0, ...ep.transcript.map((seg) => Number(seg.timestamp || 0)));
const sections = validateAndNormalizeSections(patch.sections, maxTs);
const summarySection = sections.find((s) => s.kind === "summary");
const summaryText = summarySection.paragraphs.join("\n\n");

// Build speaker map from speakerRanges ([start, end, name]) and speakerByIndex ({ "0": "Name" })
const speakerMap = new Map();
if (Array.isArray(patch.speakerRanges)) {
  for (const [start, end, name] of patch.speakerRanges) {
    if (!name) continue;
    for (let i = Number(start); i <= Number(end); i++) speakerMap.set(i, String(name).trim());
  }
}
if (patch.speakerByIndex && typeof patch.speakerByIndex === "object") {
  for (const [k, v] of Object.entries(patch.speakerByIndex)) {
    if (v) speakerMap.set(Number(k), String(v).trim());
  }
}
const defaultSpeaker = patch.defaultSpeaker ? String(patch.defaultSpeaker).trim() : "";
const textByIndex = patch.textByIndex && typeof patch.textByIndex === "object" ? patch.textByIndex : {};
const glossary = Array.isArray(patch.glossary) ? patch.glossary : [];

let realSpeakerCount = 0;
let glossaryTouched = 0;

const nextTranscript = ep.transcript
  .map((seg, i) => {
    const rawSpeaker = speakerMap.get(i) ?? (seg.speaker && !GENERIC_SPEAKERS.has(seg.speaker) ? seg.speaker : defaultSpeaker);
    const speaker = rawSpeaker ? String(rawSpeaker).trim() : "";
    if (speaker && !GENERIC_SPEAKERS.has(speaker)) realSpeakerCount++;

    let text = textByIndex[String(i)] != null ? String(textByIndex[String(i)]) : seg.text;
    const before = text;
    text = stripHallucinationPrefix(text);
    text = applyGlossaryPairs(text, glossary);
    text = scrub(text);
    if (text !== before) glossaryTouched++;

    if (!text || isDisclaimer(text)) return null;
    return {
      ...(speaker ? { speaker } : {}),
      text,
      ...(seg.original && !isDisclaimer(seg.original) ? { original: seg.original } : {}),
      ...(seg.timestamp != null ? { timestamp: seg.timestamp } : {}),
    };
  })
  .filter(Boolean);

if (realSpeakerCount === 0) {
  throw new Error(`No real speaker labels assigned in transcript! Provide speakerRanges / speakerByIndex / defaultSpeaker.`);
}

let showFields = {};
if (patch.showId) {
  const shows = readJson(path.join(podDir, "shows.json"), []);
  const hit = shows.find((s) => s.showId === patch.showId);
  if (hit) {
    showFields = {
      show: hit.name,
      showId: hit.showId,
      showName: hit.name,
      showRaw: hit.name,
      publisher: hit.publisher || "",
      shelf: hit.shelf || ep.shelf,
    };
  }
}

const nextEp = {
  ...ep,
  ...showFields,
  displayTitle: String(patch.displayTitle || ep.displayTitle || ep.title).trim(),
  title: String(patch.displayTitle || ep.title || ep.displayTitle).trim(),
  host: String(patch.host ?? ep.host ?? "").trim(),
  guest: String(patch.guest ?? ep.guest ?? "").trim(),
  category: CATEGORY_NORM[patch.category] || CATEGORY_NORM[ep.category] || "AI 前沿",
  summary: summaryText,
  sections,
  transcript: nextTranscript,
};

writeJson(epPath, nextEp);

const state = readJson(statePath, { completed: {} });
state.completed[slug] = {
  at: new Date().toISOString(),
  mode: "subagent-pku",
  sections: sections.map((s) => `${s.kind}:${(s.paragraphs || s.items || []).length}`),
  realSpeakerCount,
  glossaryTouched,
};
writeJson(statePath, state);

console.log(
  `APPLIED ${slug}: ${sections.map((s) => `${s.title}(${(s.paragraphs || s.items || []).length})`).join(" · ")} | realSpeakers=${realSpeakerCount}/${nextTranscript.length} | textCleaned=${glossaryTouched}`
);
