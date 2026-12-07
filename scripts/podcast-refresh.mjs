#!/usr/bin/env node
/**
 * podcast-refresh — bring every stored episode up to the final podcast page rules
 * (podcast-summaries/tools/README.md, template v2/v3):
 *   1. Chinese title (displayTitle) — unchanged here, just reported if missing
 *   2. no technical filler — speaker tags like 【Omar（推断）】 inside transcript text
 *      are stripped to 【Omar】; Whisper/声纹/diarization sentences are dropped
 *   3. speaker labels normalised — （推断）/（疑似） wrappers removed, （提及） entries
 *      dropped, "；" composites split into " · ", 片头/旁白/广告 buckets
 *   4. glossary — the latest tech_glossary.json is re-applied to every display
 *      string (ids, urls, dates untouched)
 *   5. cover — episode art found in the daily-digest day folders is copied to
 *      public/covers/pod-<slug>.jpg (1200px, JPEG q80) and linked as `cover`
 *
 *   node scripts/podcast-refresh.mjs [--dry-run] [--glossary path] [--daily-root path]
 *
 * Idempotent: a second run changes nothing unless the glossary or the covers did.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyGlossary, compileGlossary, isDisclaimer, scrub } from "./ingest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(root, "data", "podcasts");
const coversDir = path.join(root, "public", "covers");
const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const opt = (name, def) => (argv.includes(name) && argv[argv.indexOf(name) + 1] && !argv[argv.indexOf(name) + 1].startsWith("--") ? argv[argv.indexOf(name) + 1] : def);
const expandHome = (p) => (p && p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
const DAILY_DIGEST = expandHome(opt("--daily-root", process.env.DAILY_DIGEST_ROOT || "~/Desktop/agent/dsh/Agent/daily-digest"));

function readJson(f, fallback) {
  try { return JSON.parse(readFileSync(f, "utf8")); } catch { return fallback; }
}
function writeJson(f, v) {
  if (DRY) return;
  const tmp = `${f}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`);
  renameSync(tmp, f);
}

// ---- glossary -----------------------------------------------------------------
function loadGlossary() {
  for (const f of [opt("--glossary"), path.join(DAILY_DIGEST, "podcast-summaries", "tools", "tech_glossary.json")].filter(Boolean)) {
    if (existsSync(f)) return compileGlossary(readJson(f, null));
  }
  return null;
}

// ---- speaker + text normalisation (mirror of podcast-summaries/tools/speaker_normalizer.py) ----
const BUCKETS = [
  [/开场预告|片头|预告|冷开场|^开场$|多位发言|highlight|cold open|trailer/i, "片头"],
  [/旁白|narrator|narration|播报|画外音/i, "旁白"],
  [/^广告$|广告|赞助|sponsor|ad break|^ads?$/i, "广告"],
  [/^未知$|^unknown$|^\?$/i, "未知"],
];
function atomicSpeaker(raw) {
  const out = [];
  for (const part of String(raw ?? "").split(/\s*[；;·|、]\s*/)) {
    let s = part.trim();
    if (!s) continue;
    if (/（提及）|\(提及\)|\(mentioned\)|（mentioned\)|\bmentioned\b/i.test(s)) continue;
    s = s.replace(/[（(][^（）()]*[）)]/g, " ").replace(/\s{2,}/g, " ").trim();
    if (!s) continue;
    let name = s;
    for (const [p, b] of BUCKETS) if (p.test(s)) { name = b; break; }
    if (name && !out.includes(name)) out.push(name);
  }
  return out.join(" · ");
}
// 【Omar（推断）】 / 【Omar(推断)】 / 【嘉宾】 at the start of a transcript line
const INLINE_TAG = /^[【\[]([^【】\[\]()（）]{1,40})(?:[（(][^）)]*[）)])?[】\]]\s*/;
function cleanTranscriptText(text, glossary, stats) {
  let t = String(text ?? "");
  const m = t.match(INLINE_TAG);
  if (m && /[（(][^）)]*[）)]/.test(t.slice(0, m[0].length))) {
    t = `【${m[1].trim()}】${t.slice(m[0].length)}`;
    stats.inlineTags++;
  }
  const lines = t.split("\n").filter((l) => !isDisclaimer(l));
  if (lines.length !== t.split("\n").length) stats.disclaimerLines++;
  return applyGlossary(lines.join("\n").trim(), glossary);
}

// ---- covers -------------------------------------------------------------------
function findCovers() {
  const map = new Map(); // slug -> src
  const dailyRoot = path.join(DAILY_DIGEST, "daily");
  const roots = [dailyRoot, expandHome("~/Downloads/grok/daily"), expandHome("~/Downloads/grok/podcast-summaries/daily"), expandHome("~/Downloads/grok/hi-ai-glossary-audit/daily")];
  const index = readJson(path.join(dataDir, "index.json"), []);
  const byUrl = new Map();
  for (const e of index) for (const u of [e.sourceUrl, e.youtubeUrl, e.bilibiliUrl]) if (u) byUrl.set(u, e.slug);
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const day of readdirSync(r).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
      const pods = readJson(path.join(r, day, "work", "pods.json"), null);
      if (!Array.isArray(pods)) continue;
      pods.forEach((p, k) => {
        if (!p || typeof p !== "object") return;
        const slug = (p.links || []).map((l) => byUrl.get(l?.[1])).find(Boolean);
        if (!slug || map.has(slug)) return;
        for (const c of [p.cover && path.join(r, day, "covers", path.basename(String(p.cover))), path.join(r, day, "covers", `pod-${k + 1}.jpg`)]) {
          if (c && existsSync(c)) { map.set(slug, c); return; }
        }
      });
    }
  }
  return map;
}
function copyCover(src, slug) {
  const dest = path.join(coversDir, `pod-${slug}.jpg`);
  if (!DRY) {
    if (!existsSync(dest)) {
      mkdirSync(coversDir, { recursive: true });
      const tmp = `${dest}.tmp.jpg`;
      try { execFileSync("sips", ["-Z", "1200", "-s", "format", "jpeg", "-s", "formatOptions", "80", src, "--out", tmp], { stdio: "ignore" }); renameSync(tmp, dest); }
      catch { try { execFileSync("cp", [src, dest]); } catch { return null; } }
    }
  }
  return `/covers/pod-${slug}.jpg`;
}

// ---- main ---------------------------------------------------------------------
const glossary = loadGlossary();
const covers = findCovers();
const index = readJson(path.join(dataDir, "index.json"), []);
const stats = { episodes: 0, changed: 0, inlineTags: 0, disclaimerLines: 0, speakerFixes: 0, glossaryHits: 0, coversAdded: 0, missingChineseTitle: [] };
const newIndex = [];
for (const meta of index) {
  stats.episodes++;
  const file = path.join(dataDir, `${meta.slug}.json`);
  const ep = readJson(file, null);
  if (!ep) continue;
  const before = JSON.stringify(ep);
  const g = (s) => { const out = applyGlossary(String(s ?? ""), glossary); if (out !== String(s ?? "")) stats.glossaryHits++; return out; };
  ep.summary = g(scrub(ep.summary));
  ep.show = g(ep.show); ep.guest = g(ep.guest);
  ep.sections = (ep.sections || []).map((s) => ({
    ...s,
    title: g(s.title),
    paragraphs: s.paragraphs?.map((p) => g(scrub(p))).filter(Boolean),
    items: s.items?.map((it) => ({ ...it, text: g(it.text), detail: it.detail ? g(scrub(it.detail)) : undefined })).filter((it) => it.text && !isDisclaimer(it.text)),
  })).filter((s) => (s.paragraphs?.length || s.items?.length));
  ep.transcript = (ep.transcript || []).map((t) => {
    const next = { ...t };
    if (t.speaker != null) {
      const n = atomicSpeaker(t.speaker);
      if (n !== t.speaker) stats.speakerFixes++;
      if (n) next.speaker = g(n); else delete next.speaker;
    }
    next.text = cleanTranscriptText(t.text, glossary, stats);
    if (t.original && !isDisclaimer(t.original)) next.original = applyGlossary(t.original, glossary); else delete next.original;
    return next;
  }).filter((t) => t.text);
  if (covers.has(meta.slug) && !ep.cover) { ep.cover = copyCover(covers.get(meta.slug), meta.slug); stats.coversAdded++; }
  if (!/[\u4e00-\u9fff]/.test(ep.displayTitle || ep.title || "")) stats.missingChineseTitle.push(meta.slug);
  if (JSON.stringify(ep) !== before) { stats.changed++; writeJson(file, ep); }
  // index keeps taxonomy-only fields (showId/showName/shelf/series…); refresh text + cover
  newIndex.push({ ...meta, title: ep.title, displayTitle: ep.displayTitle, englishTitle: ep.englishTitle, show: ep.show, guest: ep.guest, summary: ep.summary, ...(ep.cover ? { cover: ep.cover } : {}) });
}
if (!DRY) writeJson(path.join(dataDir, "index.json"), newIndex);
console.log(`podcast-refresh: ${stats.episodes} episodes, ${stats.changed} changed; inline speaker tags stripped ${stats.inlineTags}; disclaimer lines dropped ${stats.disclaimerLines}; speaker labels fixed ${stats.speakerFixes}; glossary replacements ${stats.glossaryHits}; covers added ${stats.coversAdded}${stats.missingChineseTitle.length ? `; no Chinese title: ${stats.missingChineseTitle.join(", ")}` : ""}${DRY ? " (dry run)" : ""}`);
