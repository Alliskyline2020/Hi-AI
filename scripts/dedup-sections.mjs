#!/usr/bin/env node
/**
 * Reusable deduplication helper for Hi-AI Node.js podcast pipelines
 * (redigest-podcasts.mjs, apply-episode-redigest.mjs, daily-sync.mjs, ingest.mjs).
 *
 * Mirrors scripts/dedup_sections.py for both ZH and EN insight sections.
 */
import { fileURLToPath } from "node:url";

export const CORE_KINDS = ["contrarian", "quotes", "viewpoints"];
export const ALL_INSIGHT_KINDS = [
  "contrarian",
  "quotes",
  "viewpoints",
  "hotTakes",
  "takeaways",
  "heuristics",
];

const SPEAKER_RE = /^[\u4e00-\u9fff a-z0-9·.-]{1,24}[：:]\s*/i;
const PUNCT_RE = /[\s\u3000"'“”‘’「」『』《》〈〉【】()（）\[\],，.。!！?？;；:：、—\-–…·•/\\]+/g;
const EN_STOP = new Set([
  "the", "a", "an", "is", "are", "was", "were", "to", "of", "in", "on", "for",
  "and", "or", "but", "that", "this", "it", "be", "as", "at", "by", "with",
  "from", "not", "we", "you", "they", "he", "she", "i", "have", "has", "had",
  "do", "does", "did", "will", "would", "can", "could", "should", "their",
  "our", "your", "its", "about", "into", "more", "than", "so", "if", "what",
  "when", "who", "how", "which", "just", "like", "all", "one", "very", "also",
  "there", "been", "being", "only",
]);

export function normalizeText(text, isEn = false) {
  if (!text) return "";
  let s = String(text).normalize("NFKC").trim().toLowerCase();
  s = s.replace(SPEAKER_RE, "");
  s = s.replace(PUNCT_RE, isEn ? " " : "");
  return s.trim();
}

function tokenSet(norm, isEn = false) {
  if (!norm) return new Set();
  if (isEn) {
    const toks = norm.split(" ").filter((w) => w.length > 1 && !EN_STOP.has(w));
    return new Set(toks.length ? toks : norm.split(" "));
  }
  if (norm.length < 2) return new Set([norm]);
  const set = new Set();
  for (let i = 0; i < norm.length - 1; i++) set.add(norm.slice(i, i + 2));
  return set;
}

function diceSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const counts = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const c = counts.get(bg) || 0;
    if (c > 0) {
      inter++;
      counts.set(bg, c - 1);
    }
  }
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}

function pairMetrics(na, ga, nb, gb, isEn = false) {
  if (!na || !nb) return { exact: false, contained: false, sim: 0, jaccard: 0, overlap: 0 };
  if (na === nb) return { exact: true, contained: true, sim: 1, jaccard: 1, overlap: 1 };
  const [shorter, longer] = na.length <= nb.length ? [na, nb] : [nb, na];
  const minSub = isEn ? 22 : 10;
  const contained = shorter.length >= minSub && longer.includes(shorter);
  if (!ga.size || !gb.size) {
    return { exact: false, contained, sim: contained ? 1 : 0, jaccard: 0, overlap: contained ? 1 : 0 };
  }
  let inter = 0;
  for (const t of ga) if (gb.has(t)) inter++;
  if (!contained && inter === 0) return { exact: false, contained: false, sim: 0, jaccard: 0, overlap: 0 };
  const jaccard = inter / (ga.size + gb.size - inter);
  const overlap = inter / Math.min(ga.size, gb.size);
  const sim = Math.max(jaccard, diceSimilarity(na, nb));
  return {
    exact: false,
    contained,
    sim: Number(sim.toFixed(3)),
    jaccard: Number(jaccard.toFixed(3)),
    overlap: Number(overlap.toFixed(3)),
  };
}

export function isDuplicatePair(a, b, { isEn = false, simThreshold = 0.58, overlapThreshold = 0.85 } = {}) {
  const na = normalizeText(a, isEn);
  const nb = normalizeText(b, isEn);
  const ga = tokenSet(na, isEn);
  const gb = tokenSet(nb, isEn);
  const m = pairMetrics(na, ga, nb, gb, isEn);
  const minTok = isEn ? 5 : 6;
  const dup =
    m.exact ||
    m.contained ||
    m.sim >= simThreshold ||
    (m.overlap >= overlapThreshold && Math.min(ga.size, gb.size) >= minTok && m.sim >= 0.45);
  return { dup, metrics: m };
}

export function deduplicateSections(
  sections,
  { isEn = false, priority = ALL_INSIGHT_KINDS, simThreshold = 0.58 } = {},
) {
  const prioRank = new Map(priority.map((k, i) => [k, i]));
  const targetKinds = new Set(priority);
  const indexed = (sections || []).map((sec, pos) => ({ pos, sec }));
  const order = [...indexed].sort((a, b) => {
    const ra = prioRank.has(a.sec?.kind) ? prioRank.get(a.sec.kind) : 999;
    const rb = prioRank.has(b.sec?.kind) ? prioRank.get(b.sec.kind) : 999;
    return ra - rb;
  });

  const kept = [];
  const removed = [];
  const outByPos = new Map();
  const minTok = isEn ? 5 : 6;

  for (const { pos, sec } of order) {
    if (!sec || typeof sec !== "object" || !targetKinds.has(sec.kind)) {
      outByPos.set(pos, sec);
      continue;
    }
    const newItems = [];
    for (let idx = 0; idx < (sec.items || []).length; idx++) {
      const it = sec.items[idx];
      if (!it || typeof it !== "object") continue;
      const txt = String(it.text || "").trim();
      if (!txt) continue;
      const nt = normalizeText(txt, isEn);
      const gt = tokenSet(nt, isEn);
      let matched = null;
      for (const prev of kept) {
        const m = pairMetrics(prev.nt, prev.gt, nt, gt, isEn);
        if (
          m.exact ||
          m.contained ||
          m.sim >= simThreshold ||
          (m.overlap >= 0.85 && Math.min(prev.gt.size, gt.size) >= minTok && m.sim >= 0.45)
        ) {
          matched = { prev, m };
          break;
        }
      }
      if (matched) {
        removed.push({
          kind: sec.kind,
          idx,
          text: txt,
          duplicateOfKind: matched.prev.kind,
          duplicateOfText: matched.prev.txt,
          ...matched.m,
        });
      } else {
        kept.push({ kind: sec.kind, txt, nt, gt });
        newItems.push(it);
      }
    }
    outByPos.set(pos, { ...sec, items: newItems });
  }

  return {
    sections: indexed.map(({ pos }) => outByPos.get(pos)),
    removed,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--self-test")) {
  const r1 = isDuplicatePair("自主化真正的瓶颈其实是电力。", "Julie Bush：自主化真正的瓶颈其实是电力。");
  if (!r1.dup || !r1.metrics.exact) throw new Error("Failed exact speaker-prefix test");
  const r2 = isDuplicatePair(
    "AI 搜索正在导致出版商的网站流量大幅下滑。",
    "前沿 AI 实验室在内部评估中开始强制要求提交安全论证。",
  );
  if (r2.dup) throw new Error("Failed non-duplicate test");
  const { sections, removed } = deduplicateSections([
    { id: "quotes", kind: "quotes", title: "金句", items: [{ text: "不存在精确的方程，一切都是近似。" }] },
    { id: "contrarian", kind: "contrarian", title: "非共识", items: [{ text: "不存在精确的方程，一切都是近似。", detail: "常见看法：物理定律精确。" }] },
  ]);
  if (removed.length !== 1 || sections[0].items.length !== 0 || sections[1].items.length !== 1) {
    throw new Error("Failed priority dedup test");
  }
  console.log("dedup-sections.mjs self-test: PASS (3/3)");
}
