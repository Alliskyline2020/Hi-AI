#!/usr/bin/env node
/**
 * daily-sync — 把每日资讯工作流（daily-digest）一天的产出同步进站点数据。
 *
 *   node scripts/daily-sync.mjs                       # 同步 --daily-root 下所有还没同步过的日子
 *   node scripts/daily-sync.mjs --days 2026-12-03     # 只同步指定日子（可逗号分隔）
 *   node scripts/daily-sync.mjs --dry-run             # 只报告，不写文件
 *   node scripts/daily-sync.mjs --build --push        # 同步后 npm run build，再 commit + push（CI → Vercel）
 *
 * 输入：每天一个文件夹 DAILY_ROOT/YYYY-MM-DD/
 *   news.json            新闻（id/title/summary/card_summary/url/date/source/section/cover/og_candidates）
 *   covers/news-NN.jpg   16:9 原图（og:image）；只有磁盘上真有文件才会入库
 *   work/pods.json       播客条目（id/out/zh_title/show/guest/host/date/domain/links/summary/points/
 *                        views/quotes/outline/badges/footer_note）
 *   work/<id>/paras.json 段落 [{id,start,end,text}]（英文原文 + 时间戳）
 *   work/<id>/zh.txt     中文全译 "@@N|Speaker" 块，与 paras.json 一一对应
 *
 * 做什么（幂等，可重复运行）：
 *   新闻   → data/news.json：id = sha1(date|title|url)[:12]（与 ingest.mjs 一致）；已存在的只补 cover，
 *            新的追加；术语表过一遍；按日期重新生成 data/issues.json
 *   封面   → public/covers/<id>.jpg，长边 1200px、JPEG q80（sips → Pillow → 原样复制）
 *   播客   → data/podcasts/<slug>.json（sections + transcript）和 data/podcasts/index.json（去掉正文），
 *            说话人标签规范化（去“（推断）”、丢“（提及）”、“；”→“ · ”、片头/旁白/广告归桶），
 *            不渲染任何 Whisper / 声纹 / diarization 说明；按栏目名匹配 shows.json，找不到就新建栏目
 *   状态   → .sync/state.json 记录已同步的日子和每期的 slug
 *
 * 环境变量：DAILY_ROOT（默认 ~/Downloads/grok/daily），DAILY_DIGEST_ROOT（术语表所在，默认
 * ~/Desktop/agent/dsh/Agent/daily-digest），TECH_GLOSSARY（直接指定术语表；否则回落到 seed/tech_glossary.json）。
 *
 * 英文版（2026-12-10 起）：news.json 条目可带 title_en / summary_en；pods.json 条目可带 en 对象
 *   { title, guest, summary[], views[], points[[a,b]], quotes[[en,who,where]], contrarian[[consensus,view]], outline[[a,b,c]] }
 *   -> data/news.en.json、data/podcasts/index.en.json、data/podcasts/en/<slug>.json。
 * 非共识：pods.json 的 contrarian [[主流共识, 嘉宾观点]] -> kind:"contrarian" 小节（detail 以“常见看法：”开头）。
 * 早报标记：本脚本同步过的日子在 data/issues.json 里带 source:"sandbox"（仓库 Actions 据此跳过当天的兜底生成）。
 */
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deduplicateSections } from "./dedup-sections.mjs";
import { applyGlossary, compileGlossary, isDisclaimer, parseDate, scrub } from "./ingest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(root, "data");
const coversDir = path.join(root, "public", "covers");
const stateDir = path.join(root, ".sync");
const statePath = path.join(stateDir, "state.json");

const NEWS_VERTICALS = ["AI", "科技", "金融", "军事"];
const CATEGORY_BY_DOMAIN = [
  [/军事|地缘|国防|war|defense/i, "军事与地缘"],
  [/金融|宏观|投资|风投|市场|创投资/i, "金融与宏观"],
  [/科技|产品|硬件|芯片|能源/i, "科技与产品"],
  [/AI|人工智能|模型|前沿|密码|算力/i, "AI 前沿"],
];

const NEWS_CATEGORY_EN = { AI: "AI", 科技: "Tech", 金融: "Finance", 军事: "Defense & Geopolitics" };
// Labels for intros, outros and narration: kept on the paragraph, never a speaker filter role.
const NON_SPEAKER_ROLES = new Set(["片头", "片尾", "旁白", "主持人", "嘉宾", "Narrator", "Intro", "Outro"]);
const POD_CATEGORY_EN = { "AI 前沿": "AI Frontier", "科技与产品": "Tech & Product", "金融与宏观": "Finance & Macro", "军事与地缘": "Defense & Geopolitics" };

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

const DAILY_ROOT = expandHome(process.env.DAILY_ROOT || "~/Downloads/grok/daily");
const DAILY_DIGEST_ROOT = expandHome(process.env.DAILY_DIGEST_ROOT || "~/Desktop/agent/dsh/Agent/daily-digest");
const DRY = flag("--dry-run");
const NEWS_DATE_MODE = opt("--news-date", "issue"); // issue (default) | source
const VERBOSE = flag("--verbose");

function expandHome(p) {
  if (!p) return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

function log(...args) {
  console.log(...args);
}
function vlog(...args) {
  if (VERBOSE) console.log(...args);
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${path.relative(root, file)}: ${error.message}`);
  }
}

function writeJson(file, value) {
  if (DRY) return;
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function hashId(value) {
  return createHash("sha1").update(value).digest("hex").slice(0, 12);
}

function hash8(value) {
  return createHash("sha1").update(value).digest("hex").slice(0, 8);
}

function slugify(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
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

function clockToSeconds(value) {
  const m = String(value ?? "").match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return undefined;
  return m[3] != null ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
}

function stripTags(html) {
  return String(html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function remapOut(out, dayDir) {
  if (!out) return "";
  const p = String(out);
  // the original box wrote /workspace/daily/DATE/<file>; rebase onto the local day folder
  const m = p.match(/\/workspace\/daily\/([^/]+)\/(.+)$/);
  if (m) return path.join(DAILY_ROOT, m[1], m[2]);
  return path.isAbsolute(p) ? p : path.join(dayDir, p);
}

// ---------------------------------------------------------------------------
// glossary + speaker normalisation (mirror of podcast-summaries/tools/glossary.py
// and speaker_normalizer.py, kept in JS so the site build has no Python dependency)
// ---------------------------------------------------------------------------

function loadGlossary() {
  const candidates = [
    process.env.TECH_GLOSSARY,
    path.join(DAILY_DIGEST_ROOT, "podcast-summaries", "tools", "tech_glossary.json"),
    path.join(root, "seed", "tech_glossary.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    if (existsSync(file)) {
      const json = readJson(file);
      vlog(`glossary: ${file} (${json.rules?.length ?? 0} rules)`);
      return compileGlossary(json);
    }
  }
  vlog("glossary: none found, skipping term correction");
  return null;
}

const SPEAKER_BUCKETS = [
  [/开场预告|片头|预告|冷开场|^开场$|多位发言|highlight|cold open|trailer/i, "片头"],
  [/旁白|narrator|narration|播报|画外音/i, "旁白"],
  [/^广告$|广告|赞助|sponsor|ad break|^ads?$/i, "广告"],
  [/^未知$|^unknown$|^\?$/i, "未知"],
];

function normalizeSpeaker(raw, glossary) {
  const out = [];
  for (const part of String(raw ?? "").split(/\s*[；;·|、]\s*/)) {
    let s = part.trim();
    if (!s) continue;
    if (/（提及）|\(提及\)|\(mentioned\)|（mentioned\)|\bmentioned\b/i.test(s)) continue;
    s = s.replace(/[（(][^（）()]*[）)]/g, " ").replace(/\s{2,}/g, " ").trim();
    if (!s) continue;
    let name = s;
    for (const [pattern, bucket] of SPEAKER_BUCKETS) {
      if (pattern.test(s)) {
        name = bucket;
        break;
      }
    }
    name = applyGlossary(name, glossary);
    if (name && !out.includes(name)) out.push(name);
  }
  return out.join(" · ");
}

// ---------------------------------------------------------------------------
// day discovery + validation
// ---------------------------------------------------------------------------

function discoverDays(state) {
  const explicit = opt("--days", "");
  if (explicit) return explicit.split(",").map((d) => d.trim()).filter(Boolean);
  if (!existsSync(DAILY_ROOT)) {
    throw new Error(`DAILY_ROOT not found: ${DAILY_ROOT}`);
  }
  const days = readdirSync(DAILY_ROOT)
    .filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name))
    .filter((name) => existsSync(path.join(DAILY_ROOT, name, "news.json")))
    .filter((name) => !state.days[name])
    .sort();
  return days;
}

function readDay(date) {
  const dayDir = path.join(DAILY_ROOT, date);
  const news = readJson(path.join(dayDir, "news.json"), []);
  const pods = readJson(path.join(dayDir, "work", "pods.json"), []);
  const problems = [];
  // DAILY_SYNC_MIN_NEWS (default 3): set to 1 for a backfill top-up of a few items to a date already on the site.
  const minNews = Math.max(1, Number(process.env.DAILY_SYNC_MIN_NEWS || 3));
  if (!Array.isArray(news) || news.length < minNews) problems.push(`news.json has ${Array.isArray(news) ? news.length : "no"} items`);
  return { date, dayDir, news: Array.isArray(news) ? news : [], pods: Array.isArray(pods) ? pods : [], problems };
}

// ---------------------------------------------------------------------------
// covers
// ---------------------------------------------------------------------------

function resizeJpeg(src, dest, maxEdge = 1200, quality = 80) {
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp.jpg`;
  const attempts = [
    // macOS
    () => execFileSync("sips", ["-Z", String(maxEdge), "-s", "format", "jpeg", "-s", "formatOptions", String(quality), src, "--out", tmp], { stdio: "ignore" }),
    // anywhere with Pillow
    () => execFileSync("python3", ["-c", [
      "import sys",
      "from PIL import Image",
      "im = Image.open(sys.argv[1]).convert('RGB')",
      "im.thumbnail((int(sys.argv[3]), int(sys.argv[3])))",
      "im.save(sys.argv[2], 'JPEG', quality=int(sys.argv[4]), optimize=True, progressive=True)",
    ].join("\n"), src, tmp, String(maxEdge), String(quality)], { stdio: "ignore" }),
  ];
  for (const attempt of attempts) {
    try {
      attempt();
      if (existsSync(tmp)) {
        renameSync(tmp, dest);
        return true;
      }
    } catch {
      /* try next */
    }
  }
  // last resort: copy as-is
  try {
    execFileSync("cp", [src, dest]);
    return true;
  } catch {
    return false;
  }
}

function syncCover(item, dayDir, id, report) {
  const cover = String(item.cover || "");
  if (!cover) return undefined;
  const src = path.join(dayDir, "covers", path.basename(cover));
  if (!existsSync(src)) {
    report.skippedCovers.push(`${id}: ${path.basename(cover)} not on disk`);
    return undefined;
  }
  const dest = path.join(coversDir, `${id}.jpg`);
  const url = `/covers/${id}.jpg`;
  if (existsSync(dest)) return url;
  if (DRY) {
    report.covers += 1;
    return url;
  }
  if (!resizeJpeg(src, dest)) {
    report.skippedCovers.push(`${id}: could not resize ${path.basename(cover)}`);
    return undefined;
  }
  report.covers += 1;
  return url;
}

// ---------------------------------------------------------------------------
// news
// ---------------------------------------------------------------------------

function syncNews(day, glossary, existing, report, newsEn = {}) {
  const byId = new Map(existing.map((item) => [item.id, item]));
  // Same story can already be stored under a different id (older ingests used other titles);
  // never insert a second copy — match by normalised URL first.
  const byUrl = new Map();
  const normUrl = (u) => String(u || "").trim().replace(/^http:/, "https:").replace(/\/+$/, "");
  for (const item of existing) if (item.url) byUrl.set(normUrl(item.url), item);
  let added = 0;
  let updated = 0;
  for (const raw of day.news) {
    if (!raw || typeof raw !== "object") continue;
    const title = applyGlossary(scrub(raw.title), glossary);
    const url = String(raw.url || "").trim();
    // site convention: a news item's date is the issue (edition) date, not the article's publish date
    const date = NEWS_DATE_MODE === "source" ? parseDate(raw.date) || day.date : day.date;
    if (!title || !url) {
      report.problems.push(`${raw.id || "?"}: missing title/url, skipped`);
      continue;
    }
    let id = hashId(`${date}|${title}|${url}`);
    const known = byUrl.get(normUrl(url));
    if (known) id = known.id;
    const titleEn = scrub(raw.title_en || "");
    const summaryEn = scrub(raw.summary_en || "");
    if (!known && titleEn && !newsEn[id]) {
      const cat = NEWS_VERTICALS.includes(raw.section) ? raw.section : NEWS_VERTICALS.includes(raw.domain) ? raw.domain : "科技";
      newsEn[id] = { title: titleEn, ...(summaryEn ? { summary: summaryEn } : {}), category: NEWS_CATEGORY_EN[cat] || "Tech" };
      report.newsEn = (report.newsEn || 0) + 1;
    }
    const cover = syncCover(raw, day.dayDir, id, report);
    const current = byId.get(id);
    if (current) {
      const next = { ...current };
      let changed = false;
      if (cover && !next.cover) {
        next.cover = cover;
        changed = true;
      }
      const summary = applyGlossary(scrub(raw.summary || raw.card_summary), glossary);
      if (!next.summary && summary) {
        next.summary = summary;
        changed = true;
      }
      if (changed) {
        byId.set(id, next);
        updated += 1;
      }
      continue;
    }
    const category = NEWS_VERTICALS.includes(raw.section) ? raw.section : NEWS_VERTICALS.includes(raw.domain) ? raw.domain : "科技";
    byId.set(id, {
      id,
      date,
      category,
      title,
      summary: applyGlossary(scrub(raw.summary || raw.card_summary), glossary),
      source: applyGlossary(scrub(raw.source || sourceLabel(url)), glossary),
      url,
      ...(cover ? { cover } : {}),
    });
    added += 1;
  }
  const items = [...byId.values()].sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, "zh"));
  report.news = { added, updated, total: items.length };
  return items;
}

function buildIssues(news, previous = [], sandboxDates = new Set()) {
  // Same row shape and order as scripts/fetch-daily-news.py (newest first; date, issueNo, itemIds, counts,
  // incomplete). Dates this run did not touch keep their previous row (itemIds order, flags, source marker);
  // touched dates are rebuilt (AI → 科技 → 金融 → 军事) and marked source:"sandbox".
  const prevByDate = new Map((previous || []).map((row) => [row.date, row]));
  const byDate = new Map();
  for (const item of news) {
    if (!byDate.has(item.date)) byDate.set(item.date, []);
    byDate.get(item.date).push(item);
  }
  const dates = [...byDate.keys()].sort();
  const rows = dates.map((date, index) => {
    const prev = prevByDate.get(date);
    const items = byDate.get(date);
    if (prev && !sandboxDates.has(date) && Array.isArray(prev.itemIds) && prev.itemIds.length === items.length) {
      return { ...prev, issueNo: index + 1 };
    }
    const ordered = [];
    const counts = {};
    for (const vertical of NEWS_VERTICALS) {
      const group = items.filter((item) => item.category === vertical).sort((a, b) => a.title.localeCompare(b.title, "zh"));
      counts[vertical] = group.length;
      ordered.push(...group.map((item) => item.id));
    }
    ordered.push(...items.filter((item) => !NEWS_VERTICALS.includes(item.category)).map((item) => item.id));
    const source = sandboxDates.has(date) ? "sandbox" : prev?.source;
    return { date, issueNo: index + 1, itemIds: ordered, counts, incomplete: date === "2026-11-09" || items.length < 6, ...(source ? { source } : {}) };
  });
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

// ---------------------------------------------------------------------------
// podcasts
// ---------------------------------------------------------------------------

function readZh(file) {
  const text = readFileSync(file, "utf8");
  const re = /^@@(\d+)\|([^\n]*)\n/gm;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ n: Number(m[1]), who: m[2].trim(), headerAt: m.index, start: m.index + m[0].length });
  const out = new Map();
  for (let i = 0; i < marks.length; i++) {
    // End the block where the NEXT header line begins (not after it), otherwise the
    // next "@@N|Speaker" line leaks into this paragraph and shows up in the reader.
    const end = i + 1 < marks.length ? marks[i + 1].headerAt : text.length;
    out.set(marks[i].n, { who: marks[i].who, zh: stripZhMarkers(text.slice(marks[i].start, end)).trim() });
  }
  return out;
}

// Defensive: drop any stray "@@N|Speaker" header lines left inside a translated block.
const ZH_MARKER_LINE = /^[ \t]*@@\s*\d+\s*[|｜][^\n]*$/gm;
function stripZhMarkers(s) {
  return String(s ?? "").replace(ZH_MARKER_LINE, "").replace(/\n{3,}/g, "\n\n");
}

function categoryOf(domain) {
  const text = String(domain ?? "");
  for (const [pattern, category] of CATEGORY_BY_DOMAIN) if (pattern.test(text)) return category;
  return "AI 前沿";
}

const GENERIC_SHOW_WORDS = new Set(["the", "a", "an", "of", "with", "and", "show", "podcast", "podcasts", "series", "interview", "interviews", "talks", "talk", "daily", "weekly", "episode", "frontier", "method"]);

function nameTokens(name) {
  return new Set(String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ").split(/\s+/).filter((t) => t && !GENERIC_SHOW_WORDS.has(t)));
}

function findShow(shows, showName) {
  const needle = String(showName ?? "").toLowerCase();
  if (!needle) return null;
  let tokenMatch = null;
  for (const show of shows) {
    const name = show.name.toLowerCase();
    if (needle === name || needle.includes(name) || name.includes(needle)) return show;
    // "The a16z Show / a16z Frontier" → "The a16z Show"; "The Method (The a16z Podcast)" → a16z
    for (const part of needle.split(/[\/|×()（）]+/)) {
      const p = part.trim();
      if (p.length >= 3 && (p === name || p.includes(name) || name.includes(p))) return show;
    }
    const shared = [...nameTokens(show.name)].filter((t) => nameTokens(showName).has(t));
    if (shared.length && !tokenMatch) tokenMatch = show;
  }
  return tokenMatch;
}

function buildEpisode(pod, day, glossary, shows, report) {
  const id = pod.id || "pod";
  const workDir = path.join(day.dayDir, "work", id);
  const paras = readJson(path.join(workDir, "paras.json"), null);
  const zhPath = path.join(workDir, "zh.txt");
  const out = remapOut(pod.out, day.dayDir);
  if (!Array.isArray(paras) || !paras.length || !existsSync(zhPath)) {
    report.problems.push(`${id}: paras.json / zh.txt missing, podcast skipped`);
    return null;
  }
  const zh = readZh(zhPath);
  const kickerDate = parseDate(pod.kicker_date) || day.date;
  const date = parseDate(pod.date) || day.date;
  const zhTitle = applyGlossary(scrub(pod.zh_title || pod.title), glossary) || id;
  const englishTitle = applyGlossary(scrub(pod.title || ""), glossary);
  const stem = path.basename(out, path.extname(out || ""));
  const asciiStem = slugify(stem);
  // English filename -> use it; Chinese filename -> fall back to the English episode title, then a hash.
  const titleStem = slugify(String(englishTitle).split(/[:|—–]/)[0].split(/\s+/).slice(0, 7).join(" ")).slice(0, 60).replace(/-+$/, "");
  const showStem = slugify(String(pod.show || "").split(/[\/|（(]/)[0]).slice(0, 24).replace(/-+$/, "");
  const explicitSlug = /^[a-z0-9][a-z0-9-]{3,90}$/.test(String(pod.slug || "")) ? String(pod.slug) : "";
  const stemIsAscii = !/[^\x00-\x7f]/.test(stem);
  const slug = explicitSlug
    ? (explicitSlug.startsWith(kickerDate) ? explicitSlug : kickerDate + "-" + explicitSlug)
    : stemIsAscii && /^[a-z0-9][a-z0-9-]{3,80}$/.test(asciiStem)
    ? `${kickerDate}-${asciiStem}`
    : /^[a-z0-9][a-z0-9-]{3,80}$/.test(titleStem)
      ? showStem && !titleStem.startsWith(showStem) ? kickerDate + "-" + showStem + "-" + titleStem : `${kickerDate}-${titleStem}`
      : `${kickerDate}-${hash8(`${date}|${zhTitle}`)}`;
  const links = (pod.links || []).filter((ln) => Array.isArray(ln) && ln[1]);
  const sourceUrl = links[0]?.[1] || "";
  const youtube = links.map((ln) => ln[1]).find((u) => /youtube\.com|youtu\.be/i.test(u));
  const show = findShow(shows, pod.show);
  const category = categoryOf(pod.domain);
  const clean = (s) => applyGlossary(scrub(stripTags(s)), glossary);
  const cleanKeepLines = (s) => applyGlossary(scrub(String(s ?? "")), glossary);

  const sections = [];
  const summaryParas = (pod.summary || []).map((p) => cleanKeepLines(p)).filter(Boolean);
  if (summaryParas.length) sections.push({ id: "summary-0", title: "核心摘要", kind: "summary", paragraphs: summaryParas });
  const views = (pod.views || []).map((v) => clean(v)).filter(Boolean);
  if (views.length) sections.push({ id: "viewpoints-1", title: "核心观点", kind: "viewpoints", items: views.map((text) => ({ text })) });
  const quoteTs = (where) => {
    const n = Number((String(where || "").match(/#(\d+)/) || [])[1]);
    const t = paras[n - 1]?.start != null ? Math.round(paras[n - 1].start) : clockToSeconds(where);
    return Number.isFinite(t) ? t : undefined;
  };
  const contrarian = (pod.contrarian || [])
    .map(([consensus, view]) => ({ text: clean(view), detail: consensus ? `常见看法：${clean(consensus)}` : undefined }))
    .filter((it) => it.text);
  if (contrarian.length) sections.push({ id: "contrarian", title: "非共识", kind: "contrarian", items: contrarian });
  const quotes = (pod.quotes || [])
    .map(([en, who, where, zhText]) => {
      const text = clean(zhText);
      const timestamp = quoteTs(where);
      const detail = [clean(en), who ? `—— ${normalizeSpeaker(who, glossary)}` : ""].filter(Boolean).join(" ");
      return text ? { text, detail: detail || undefined, ...(timestamp != null ? { timestamp } : {}) } : null;
    })
    .filter(Boolean);
  if (quotes.length) sections.push({ id: "quotes-2", title: "原话", kind: "quotes", items: quotes });
  const points = (pod.points || []).map(([a, b]) => ({ text: clean(a), detail: clean(b) || undefined })).filter((it) => it.text);
  if (points.length) sections.push({ id: "takeaways-3", title: "关键收获", kind: "takeaways", items: points });
  const outline = (pod.outline || []).map(([a, b, c]) => ({ text: clean(a), detail: [clean(b), clean(c)].filter(Boolean).join(" · ") || undefined })).filter((it) => it.text);
  if (outline.length) sections.push({ id: "chapters-4", title: "章节脉络", kind: "chapters", items: outline });
  const { sections: dedupedZhSections } = deduplicateSections(sections, { isEn: false });
  sections.length = 0;
  sections.push(...dedupedZhSections);

  const transcript = [];
  const speakers = new Set();
  for (const para of paras) {
    const n = Number(para.id ?? transcript.length + 1);
    const block = zh.get(n);
    if (!block) continue;
    const speaker = normalizeSpeaker(block.who, glossary);
    const text = applyGlossary(block.zh.trim(), glossary);
    const original = applyGlossary(String(para.text || "").trim(), glossary);
    if (!text || isDisclaimer(text)) continue;
    for (const name of speaker.split(/ · |；|;/).map((s) => s.trim()).filter(Boolean)) if (!NON_SPEAKER_ROLES.has(name)) speakers.add(name);
    transcript.push({
      ...(speaker ? { speaker } : {}),
      text,
      ...(original && !isDisclaimer(original) ? { original } : {}),
      ...(para.start != null ? { timestamp: Math.round(para.start) } : {}),
    });
  }
  if (!transcript.length) {
    report.problems.push(`${id}: empty transcript, podcast skipped`);
    return null;
  }

  // episode art -> public/covers/pod-<slug>.jpg (template v2 shows it above the title)
  let cover;
  if (!DRY) {
    const coverSrc = [pod.cover && path.join(day.dayDir, "covers", path.basename(String(pod.cover))),
                      ...["pod-1", "pod-2", "pod-3", "pod-4"].map((n) => path.join(day.dayDir, "covers", `${n}.jpg`))].find((f) => f && existsSync(f));
    if (coverSrc) {
      const dest = path.join(coversDir, `pod-${slug}.jpg`);
      if (existsSync(dest) || resizeJpeg(coverSrc, dest, 1200, 80)) cover = `/covers/pod-${slug}.jpg`;
    }
  }

  let showRecord = show;
  if (!showRecord) {
    showRecord = {
      showId: slugify(pod.show) || `show-${hash8(pod.show || id)}`,
      name: applyGlossary(scrub(pod.show), glossary) || id,
      host: applyGlossary(scrub(stripTags(pod.host || "")), glossary),
      publisher: "",
      shelf: category,
      blurb: "",
      episodeCount: 0,
      latestDate: "",
      relatedShowIds: [],
    };
    shows.push(showRecord);
    report.newShows.push(showRecord.name);
  }

  let en = null;
  if (pod.en && typeof pod.en === "object") {
    const e = pod.en;
    const enSections = [];
    const sum = (e.summary || []).map((x) => scrub(x)).filter(Boolean);
    if (sum.length) enSections.push({ id: "summary-0", title: "Overview", kind: "summary", paragraphs: sum });
    const ev = (e.views || []).map((x) => scrub(x)).filter(Boolean);
    if (ev.length) enSections.push({ id: "viewpoints-1", title: "Key Viewpoints", kind: "viewpoints", items: ev.map((text) => ({ text })) });
    const ec = (e.contrarian || []).map(([c, v]) => ({ text: scrub(v), detail: c ? `Consensus: ${scrub(c)}` : undefined })).filter((it) => it.text);
    if (ec.length) enSections.push({ id: "contrarian", title: "Contrarian", kind: "contrarian", items: ec });
    const eq = (e.quotes || []).map(([q, who, where]) => {
      const t = quoteTs(where);
      return q ? { text: scrub(q), ...(who ? { detail: `— ${normalizeSpeaker(who, glossary)}` } : {}), ...(t != null ? { timestamp: t } : {}) } : null;
    }).filter(Boolean);
    if (eq.length) enSections.push({ id: "quotes-2", title: "Pull Quotes", kind: "quotes", items: eq });
    const ep = (e.points || []).map(([a, b]) => ({ text: scrub(a), detail: scrub(b) || undefined })).filter((it) => it.text);
    if (ep.length) enSections.push({ id: "takeaways-3", title: "Takeaways", kind: "takeaways", items: ep });
    const eo = (e.outline || []).map(([a, b, c]) => ({ text: scrub(a), detail: [scrub(b), scrub(c)].filter(Boolean).join(" · ") || undefined })).filter((it) => it.text);
    if (eo.length) enSections.push({ id: "chapters-4", title: "Chapters", kind: "chapters", items: eo });
    const enCategory = POD_CATEGORY_EN[category] || "AI Frontier";
    const enTitle = scrub(e.title) || englishTitle;
    en = {
      file: { displayTitle: enTitle, guest: scrub(e.guest || ""), category: enCategory, sections: deduplicateSections(enSections, { isEn: true }).sections, summary: sum.join("\n\n"), title: enTitle },
      index: { englishTitle: enTitle, summary: sum.join("\n\n"), category: enCategory, guest: scrub(e.guest || ""), show: scrub(pod.show) },
    };
  }

  return {
    en,
    slug,
    title: zhTitle,
    displayTitle: zhTitle,
    englishTitle,
    show: applyGlossary(scrub(pod.show), glossary),
    guest: applyGlossary(scrub(stripTags(pod.guest || "")), glossary),
    date,
    category,
    sourceLang: pod.source_lang || "en",
    summary: summaryParas.join("\n\n") || transcript.slice(0, 2).map((s) => s.text).join("\n"),
    sourceUrl,
    sourceLabel: sourceLabel(sourceUrl),
    showId: showRecord.showId,
    showName: showRecord.name,
    host: applyGlossary(scrub(stripTags(pod.host || "")), glossary) || showRecord.host,
    publisher: showRecord.publisher,
    shelf: showRecord.shelf,
    showRaw: applyGlossary(scrub(pod.show), glossary),
    ...(youtube ? { youtubeUrl: youtube } : {}),
    ...(cover ? { cover } : {}),
    html: existsSync(out) ? path.relative(DAILY_ROOT, out) : "",
    sections,
    transcript,
    speakers: [...speakers],
  };
}

function syncPodcasts(day, glossary, index, shows, report, indexEn = {}) {
  const bySlug = new Map(index.map((ep) => [ep.slug, ep]));
  const written = [];
  for (const pod of day.pods) {
    if (!pod || typeof pod !== "object" || !pod.id) continue;
    const episode = buildEpisode(pod, day, glossary, shows, report);
    if (!episode) continue;
    if (bySlug.has(episode.slug)) {
      vlog(`podcast ${episode.slug}: already indexed, metadata kept`);
      continue;
    }
    const { sections, transcript, speakers, html, en, ...meta } = episode;
    bySlug.set(episode.slug, meta);
    written.push(episode);
  }
  const items = [...bySlug.values()].sort((a, b) => b.date.localeCompare(a.date) || a.displayTitle.localeCompare(b.displayTitle, "zh"));
  for (const record of written) {
    const { speakers, html, en, ...episode } = record;
    writeJson(path.join(dataDir, "podcasts", `${record.slug}.json`), episode);
    if (en) {
      writeJson(path.join(dataDir, "podcasts", "en", `${record.slug}.json`), en.file);
      if (!indexEn[record.slug]) indexEn[record.slug] = en.index;
    }
    report.episodes.push({ slug: record.slug, date: record.date, category: record.category, paragraphs: record.transcript.length, speakers: record.speakers });
  }
  for (const show of shows) {
    const rows = items.filter((ep) => ep.showId === show.showId);
    show.episodeCount = rows.length;
    show.latestDate = rows.map((r) => r.date).sort().at(-1) || "";
  }
  report.podcasts = { added: written.length, total: items.length };
  return items;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function loadState() {
  return readJson(statePath, { days: {} });
}

function saveState(state) {
  writeJson(statePath, state);
}

function main() {
  const state = loadState();
  let days;
  try {
    days = discoverDays(state);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (!days.length) {
    log("nothing to sync");
    return 0;
  }
  const glossary = loadGlossary();
  let news = readJson(path.join(dataDir, "news.json"), []);
  let index = readJson(path.join(dataDir, "podcasts", "index.json"), []);
  const shows = readJson(path.join(dataDir, "podcasts", "shows.json"), []);
  const newsEn = readJson(path.join(dataDir, "news.en.json"), {});
  const indexEn = readJson(path.join(dataDir, "podcasts", "index.en.json"), {});
  const previousIssues = readJson(path.join(dataDir, "issues.json"), []);
  const report = { days: [], news: {}, podcasts: {}, episodes: [], covers: 0, skippedCovers: [], newShows: [], problems: [] };
  const touchedDates = new Set();

  for (const date of days) {
    const day = readDay(date);
    if (day.problems.length) {
      report.problems.push(`${date}: ${day.problems.join("; ")}`);
      continue;
    }
    log(`== ${date}: ${day.news.length} news, ${day.pods.length} podcasts`);
    news = syncNews(day, glossary, news, report, newsEn);
    index = syncPodcasts(day, glossary, index, shows, report, indexEn);
    touchedDates.add(date);
    state.days[date] = { syncedAt: new Date().toISOString(), news: day.news.length, pods: day.pods.length };
  }

  if (!touchedDates.size) {
    log("no day was synced");
    for (const p of report.problems) log(`  skip  ${p}`);
    return 1;
  }
  const issues = buildIssues(news, previousIssues, touchedDates);
  log(`news: +${report.news.added} new, ${report.news.updated} updated (${report.news.total} total, ${issues.length} issues)`);
  log(`covers: ${report.covers} written${report.skippedCovers.length ? `, ${report.skippedCovers.length} skipped` : ""}`);
  log(`podcasts: +${report.podcasts.added} new (${report.podcasts.total} total)${report.newShows.length ? `, new shows: ${report.newShows.join(", ")}` : ""}`);
  for (const ep of report.episodes) log(`  + ${ep.slug} · ${ep.paragraphs} paras · ${ep.speakers.join(" / ") || "no speakers"}`);
  for (const p of report.problems) log(`  skip  ${p}`);
  if (report.skippedCovers.length && VERBOSE) for (const s of report.skippedCovers) log(`  cover ${s}`);

  if (DRY) {
    log("(dry run: nothing written)");
    return 0;
  }
  writeJson(path.join(dataDir, "news.json"), news);
  writeJson(path.join(dataDir, "issues.json"), issues);
  writeJson(path.join(dataDir, "news.en.json"), newsEn);
  writeJson(path.join(dataDir, "podcasts", "index.en.json"), indexEn);
  writeJson(path.join(dataDir, "podcasts", "index.json"), index);
  writeJson(path.join(dataDir, "podcasts", "shows.json"), shows);
  saveState(state);

  if (flag("--build")) {
    log("== npm run build");
    const r = spawnSync("npm", ["run", "build"], { stdio: "inherit", cwd: root });
    if (r.status !== 0) {
      console.error("build failed; not pushing");
      return 1;
    }
  }
  if (flag("--push")) {
    const dates = [...touchedDates].join(", ");
    const run = (args) => spawnSync("git", args, { stdio: "inherit", cwd: root });
    if (run(["add", "data", "public/covers", ".gitignore"]).status !== 0) return 1;
    const hasChanges = spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: root }).status === 1;
    if (!hasChanges) {
      log("git: nothing to commit");
      return 0;
    }
    if (run(["commit", "-m", `daily: sync ${dates}`]).status !== 0) return 1;
    // HTTP/1.1 + big post buffer: pushes with a dozen covers were failing with
    // "HTTP 400 / curl 56" over HTTP/2. Retry up to 3 times.
    let pushed = false;
    for (let i = 0; i < 3 && !pushed; i++) {
      pushed = run(["-c", "http.version=HTTP/1.1", "-c", "http.postBuffer=524288000", "push", "origin", "main"]).status === 0;
      if (!pushed) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
    }
    if (!pushed) return 1;
    log("pushed to origin/main — CI builds and Vercel deploys");
  }
  return 0;
}

process.exit(main());
