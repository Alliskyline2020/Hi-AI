#!/usr/bin/env python3
"""Reusable deduplication & audit helper for Hi-AI podcast insight sections.

Detects and removes within-section and cross-section duplicates (exact,
substring-contained, and high-overlap near-duplicates) across:
  - Core insight sections: quotes (金句/原话), viewpoints (核心观点), contrarian (非共识)
  - Extended insight sections: hotTakes (暴论), takeaways (关键收获), heuristics (经验法则)

Usage:
  python3 scripts/dedup_sections.py --self-test
  python3 scripts/dedup_sections.py --audit [--all-sections] [--json]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

CORE_KINDS: tuple[str, ...] = ("contrarian", "quotes", "viewpoints")
ALL_INSIGHT_KINDS: tuple[str, ...] = (
    "contrarian",
    "quotes",
    "viewpoints",
    "hotTakes",
    "takeaways",
    "heuristics",
)
SKIP_FILES = {"index.json", "index.en.json", "shows.json", "shows.en.json"}

_SPEAKER_RE = re.compile(r"^[\u4e00-\u9fff a-z0-9·\.-]{1,24}[：:]\s*", re.IGNORECASE)
_PUNCT_RE = re.compile(
    r'[\s\u3000"\x27“”‘’「」『』《》〈〉【】()（）\[\],，.。!！?？;；:：、—\-–…·•/\\]+'
)
_EN_STOP = frozenset({
    "the", "a", "an", "is", "are", "was", "were", "to", "of", "in", "on", "for",
    "and", "or", "but", "that", "this", "it", "be", "as", "at", "by", "with",
    "from", "not", "we", "you", "they", "he", "she", "i", "have", "has", "had",
    "do", "does", "did", "will", "would", "can", "could", "should", "their",
    "our", "your", "its", "about", "into", "more", "than", "so", "if", "what",
    "when", "who", "how", "which", "just", "like", "all", "one", "very", "also",
    "there", "been", "being", "only",
})


def normalize_text(text: str, is_en: bool = False) -> str:
    """Normalize insight text for duplicate comparison (strip speaker prefix & punctuation)."""
    if not text:
        return ""
    s = unicodedata.normalize("NFKC", str(text)).strip().lower()
    s = _SPEAKER_RE.sub("", s)
    s = _PUNCT_RE.sub(" " if is_en else "", s)
    return s.strip()


def _tokens(norm: str, is_en: bool = False) -> set[str]:
    if not norm:
        return set()
    if is_en:
        toks = [w for w in norm.split() if len(w) > 1 and w not in _EN_STOP]
        return set(toks) if toks else set(norm.split())
    if len(norm) < 2:
        return {norm}
    return {norm[i : i + 2] for i in range(len(norm) - 1)}


def _pair_metrics(
    na: str, ga: set[str], nb: str, gb: set[str], is_en: bool = False
) -> dict[str, Any]:
    if not na or not nb:
        return {"exact": False, "contained": False, "sim": 0.0, "jaccard": 0.0, "overlap": 0.0}
    if na == nb:
        return {"exact": True, "contained": True, "sim": 1.0, "jaccard": 1.0, "overlap": 1.0}
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    min_sub = 22 if is_en else 10
    contained = len(shorter) >= min_sub and shorter in longer
    if not ga or not gb:
        return {
            "exact": False,
            "contained": contained,
            "sim": 1.0 if contained else 0.0,
            "jaccard": 0.0,
            "overlap": 1.0 if contained else 0.0,
        }
    inter = len(ga & gb)
    if not contained and inter == 0:
        return {"exact": False, "contained": False, "sim": 0.0, "jaccard": 0.0, "overlap": 0.0}
    jacc = inter / (len(ga) + len(gb) - inter)
    overlap = inter / min(len(ga), len(gb))
    if not contained and jacc < 0.30 and overlap < 0.45:
        return {
            "exact": False,
            "contained": False,
            "sim": round(jacc, 3),
            "jaccard": round(jacc, 3),
            "overlap": round(overlap, 3),
        }
    seq = SequenceMatcher(None, na, nb).ratio()
    sim = max(jacc, seq)
    return {
        "exact": False,
        "contained": contained,
        "sim": round(sim, 3),
        "jaccard": round(jacc, 3),
        "overlap": round(overlap, 3),
    }


def is_duplicate_pair(
    a: str,
    b: str,
    is_en: bool = False,
    sim_threshold: float = 0.58,
    overlap_threshold: float = 0.85,
) -> tuple[bool, dict[str, Any]]:
    """Return (is_dup, metrics) for two insight texts."""
    na, nb = normalize_text(a, is_en), normalize_text(b, is_en)
    ga, gb = _tokens(na, is_en), _tokens(nb, is_en)
    m = _pair_metrics(na, ga, nb, gb, is_en)
    min_tok = 5 if is_en else 6
    dup = (
        m["exact"]
        or m["contained"]
        or m["sim"] >= sim_threshold
        or (
            m["overlap"] >= overlap_threshold
            and min(len(ga), len(gb)) >= min_tok
            and m["sim"] >= 0.45
        )
    )
    return dup, m


def find_section_duplicates(
    sections: list[dict[str, Any]],
    is_en: bool = False,
    kinds: tuple[str, ...] | set[str] = CORE_KINDS,
    sim_threshold: float = 0.58,
) -> list[dict[str, Any]]:
    """Find all within-section and cross-section duplicate pairs in a podcast sections list."""
    kind_set = set(kinds)
    by_kind: dict[str, list[tuple[int, str, str, set[str]]]] = {}
    for sec in sections or []:
        if not isinstance(sec, dict):
            continue
        k = sec.get("kind")
        if k not in kind_set:
            continue
        arr = by_kind.setdefault(k, [])
        for idx, it in enumerate(sec.get("items") or []):
            if not isinstance(it, dict):
                continue
            txt = (it.get("text") or "").strip()
            if not txt:
                continue
            nt = normalize_text(txt, is_en)
            arr.append((idx, txt, nt, _tokens(nt, is_en)))

    hits: list[dict[str, Any]] = []
    min_tok = 5 if is_en else 6

    def _is_dup(m: dict[str, Any], g1: set[str], g2: set[str]) -> bool:
        return (
            m["exact"]
            or m["contained"]
            or m["sim"] >= sim_threshold
            or (m["overlap"] >= 0.85 and min(len(g1), len(g2)) >= min_tok and m["sim"] >= 0.45)
        )

    for k, items in by_kind.items():
        n = len(items)
        for a in range(n):
            i1, t1, n1, g1 = items[a]
            for b in range(a + 1, n):
                i2, t2, n2, g2 = items[b]
                m = _pair_metrics(n1, g1, n2, g2, is_en)
                if _is_dup(m, g1, g2):
                    hits.append({
                        "scope": "within",
                        "kind1": k, "kind2": k,
                        "idx1": i1, "idx2": i2,
                        "text1": t1, "text2": t2,
                        **m,
                    })

    present = sorted(by_kind.keys())
    for x in range(len(present)):
        for y in range(x + 1, len(present)):
            k1, k2 = present[x], present[y]
            for i1, t1, n1, g1 in by_kind[k1]:
                for i2, t2, n2, g2 in by_kind[k2]:
                    m = _pair_metrics(n1, g1, n2, g2, is_en)
                    if _is_dup(m, g1, g2):
                        hits.append({
                            "scope": "cross",
                            "kind1": k1, "kind2": k2,
                            "idx1": i1, "idx2": i2,
                            "text1": t1, "text2": t2,
                            **m,
                        })
    return hits


def deduplicate_sections(
    sections: list[dict[str, Any]],
    is_en: bool = False,
    priority: tuple[str, ...] = ALL_INSIGHT_KINDS,
    sim_threshold: float = 0.58,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Deduplicate items within each section and across sections in priority order."""
    prio_rank = {k: i for i, k in enumerate(priority)}
    target_kinds = set(priority)
    indexed_secs = list(enumerate(sections or []))
    process_order = sorted(
        indexed_secs,
        key=lambda p: prio_rank.get(p[1].get("kind", "") if isinstance(p[1], dict) else "", 999),
    )

    kept_global: list[tuple[str, str, str, set[str]]] = []
    removed: list[dict[str, Any]] = []
    min_tok = 5 if is_en else 6
    out_by_pos: dict[int, dict[str, Any]] = {}

    for pos, sec in process_order:
        if not isinstance(sec, dict) or sec.get("kind") not in target_kinds:
            out_by_pos[pos] = sec
            continue
        k = sec["kind"]
        new_items = []
        for idx, it in enumerate(sec.get("items") or []):
            if not isinstance(it, dict):
                continue
            txt = (it.get("text") or "").strip()
            if not txt:
                continue
            nt = normalize_text(txt, is_en)
            gt = _tokens(nt, is_en)
            dup_of = None
            dup_metrics = None
            for prev_k, prev_txt, prev_nt, prev_gt in kept_global:
                m = _pair_metrics(prev_nt, prev_gt, nt, gt, is_en)
                if (
                    m["exact"]
                    or m["contained"]
                    or m["sim"] >= sim_threshold
                    or (m["overlap"] >= 0.85 and min(len(prev_gt), len(gt)) >= min_tok and m["sim"] >= 0.45)
                ):
                    dup_of = (prev_k, prev_txt)
                    dup_metrics = m
                    break
            if dup_of is not None:
                removed.append({
                    "kind": k,
                    "idx": idx,
                    "text": txt,
                    "duplicate_of_kind": dup_of[0],
                    "duplicate_of_text": dup_of[1],
                    **(dup_metrics or {}),
                })
            else:
                kept_global.append((k, txt, nt, gt))
                new_items.append(it)
        new_sec = dict(sec)
        new_sec["items"] = new_items
        out_by_pos[pos] = new_sec

    return [out_by_pos[i] for i in range(len(indexed_secs))], removed


def audit_repo(repo_root: Path, all_sections: bool = False) -> dict[str, Any]:
    kinds = ALL_INSIGHT_KINDS if all_sections else CORE_KINDS
    zh_dir = repo_root / "data" / "podcasts"
    en_dir = zh_dir / "en"
    report = {"kinds": list(kinds), "zh_scanned": 0, "en_scanned": 0, "zh_hits": [], "en_hits": []}

    for is_en, d, key_scanned, key_hits in (
        (False, zh_dir, "zh_scanned", "zh_hits"),
        (True, en_dir, "en_scanned", "en_hits"),
    ):
        for p in sorted(d.glob("*.json")):
            if p.name in SKIP_FILES:
                continue
            report[key_scanned] += 1
            ep = json.loads(p.read_text(encoding="utf-8"))
            hits = find_section_duplicates(ep.get("sections") or [], is_en=is_en, kinds=kinds)
            for h in hits:
                report[key_hits].append({"slug": p.stem, **h})
    return report


def _self_test() -> None:
    dup, m = is_duplicate_pair(
        "自主化真正的瓶颈其实是电力。",
        "Julie Bush：自主化真正的瓶颈其实是电力。",
        is_en=False,
    )
    assert dup and m["exact"], f"Expected exact dup, got {dup}, {m}"

    dup, m = is_duplicate_pair(
        "钱不是唯一瓶颈，二三级供应商才是。过去 20 年大量次级供应商消失。",
        "钱不是唯一瓶颈，二三级供应商才是：",
        is_en=False,
    )
    assert dup and m["contained"], f"Expected contained dup, got {dup}, {m}"

    dup, m = is_duplicate_pair(
        "The best deterrent to crime is not long sentences, but a very high probability of being caught.",
        'The best deterrent to crime is not long sentences, but "a very high probability of being caught."',
        is_en=True,
    )
    assert dup, f"Expected EN dup, got {dup}, {m}"

    dup, m = is_duplicate_pair(
        "AI 搜索正在导致出版商的网站流量大幅下滑。",
        "前沿 AI 实验室在内部评估中开始强制要求提交安全论证。",
        is_en=False,
    )
    assert not dup, f"False positive ZH: {m}"

    dup, m = is_duplicate_pair(
        "AI search is causing significant traffic drops for publishers.",
        "Frontier AI labs now require formal safety cases before training runs.",
        is_en=True,
    )
    assert not dup, f"False positive EN: {m}"

    sample_secs = [
        {"id": "quotes", "kind": "quotes", "title": "金句", "items": [
            {"text": "不存在精确的方程，一切都是近似。", "detail": "ctx"},
            {"text": "当麦哲伦启程时，他并不知道他能环游世界。", "detail": "ctx"},
            {"text": "当麦哲伦启程时，他并不知道他能环游世界。", "detail": "dup"},
        ]},
        {"id": "contrarian", "kind": "contrarian", "title": "非共识", "items": [
            {"text": "不存在精确的方程，一切都是近似。", "detail": "常见看法：物理定律是绝对精确的。"},
        ]},
        {"id": "viewpoints", "kind": "viewpoints", "title": "核心观点", "items": [
            {"text": "斯特罗明格：不存在精确的方程，一切都是近似。", "detail": ""},
            {"text": "黑洞熵计算证实了弦论的数学自洽性。", "detail": ""},
        ]},
    ]
    cleaned, removed = deduplicate_sections(sample_secs, is_en=False)
    assert len(removed) == 3, f"Expected 3 removed, got {len(removed)}: {removed}"
    assert find_section_duplicates(cleaned, is_en=False) == []
    by_k = {s["kind"]: s["items"] for s in cleaned}
    assert len(by_k["contrarian"]) == 1
    assert len(by_k["quotes"]) == 1
    assert len(by_k["viewpoints"]) == 1
    print("dedup_sections.py self-test: PASS (5/5)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit or test Hi-AI section deduplication.")
    parser.add_argument("--self-test", action="store_true", help="Run built-in unit tests")
    parser.add_argument("--audit", action="store_true", help="Audit all published podcast JSONs")
    parser.add_argument("--all-sections", action="store_true", help="Check all 6 insight sections (default: core 3)")
    parser.add_argument("--json", action="store_true", help="Print JSON output for --audit")
    args = parser.parse_args()

    if args.self_test:
        _self_test()
        return 0
    if args.audit:
        repo_root = Path(__file__).resolve().parent.parent
        rep = audit_repo(repo_root, all_sections=args.all_sections)
        if args.json:
            print(json.dumps(rep, ensure_ascii=False, indent=2))
        else:
            zh_eps = len({h["slug"] for h in rep["zh_hits"]})
            en_eps = len({h["slug"] for h in rep["en_hits"]})
            print(
                f"dedup audit ({','.join(rep['kinds'])}): "
                f"ZH {len(rep['zh_hits'])} hits across {zh_eps}/{rep['zh_scanned']} eps | "
                f"EN {len(rep['en_hits'])} hits across {en_eps}/{rep['en_scanned']} eps"
            )
        return 0 if (not rep["zh_hits"] and not rep["en_hits"]) else 1
    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
