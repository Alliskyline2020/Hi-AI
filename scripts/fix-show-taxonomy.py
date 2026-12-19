#!/usr/bin/env python3
"""
Restore missing showId / showName / host / publisher / shelf / series on
individual `data/podcasts/<slug>.json` files and `index.json`, and recompute
`episodeCount` + `latestDate` in `shows.json`.

Usage:
  python3 scripts/fix-show-taxonomy.py [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"

# Explicit slug -> (showId, series) from scripts/taxonomy.mjs
TAXONOMY_SLUGS: dict[str, tuple[str, str]] = {}


def load_taxonomy_from_mjs() -> None:
    mjs = (ROOT / "scripts" / "taxonomy.mjs").read_text(encoding="utf-8")
    # Match ...assign("show-id", [ ... ], { ... })
    for m in re.finditer(r'assign\(\s*"([^"]+)"\s*,\s*\[(.*?)\](?:\s*,\s*\{(.*?)\})?\s*\)', mjs, re.S):
        sid = m.group(1)
        slugs = re.findall(r'"([^"]+)"', m.group(2))
        series_map: dict[str, str] = {}
        if m.group(3):
            for sm in re.finditer(r'"([^"]+)"\s*:\s*"([^"]+)"', m.group(3)):
                series_map[sm.group(1)] = sm.group(2)
        for slug in slugs:
            TAXONOMY_SLUGS[slug] = (sid, series_map.get(slug, ""))


SHOW_PATTERNS: list[tuple[re.Pattern, str]] = [
    (re.compile(r"odd\s*lots", re.I), "odd-lots"),
    (re.compile(r"20vc|twenty\s*minute\s*vc", re.I), "20vc"),
    (re.compile(r"decoder", re.I), "decoder"),
    (re.compile(r"all-?in", re.I), "all-in"),
    (re.compile(r"dwarkesh", re.I), "dwarkesh"),
    (re.compile(r"hard\s*fork", re.I), "hard-fork"),
    (re.compile(r"latent\s*space|lspace", re.I), "latent-space"),
    (re.compile(r"no\s*priors", re.I), "no-priors"),
    (re.compile(r"cogs\s*of\s*war", re.I), "cogs-of-war"),
    (re.compile(r"war\s*on\s*the\s*rocks", re.I), "war-on-the-rocks"),
    (re.compile(r"chinatalk", re.I), "chinatalk"),
    (re.compile(r"conversations\s*with\s*tyler", re.I), "conversations-with-tyler"),
    (re.compile(r"defaero|defense\s*&\s*aerospace", re.I), "defaero"),
    (re.compile(r"goldman\s*sachs\s*exchanges", re.I), "goldman-sachs-exchanges"),
    (re.compile(r"cognitive\s*revolution", re.I), "cognitive-revolution"),
    (re.compile(r"spillover", re.I), "the-spillover"),
    (re.compile(r"80,000\s*hours|80k", re.I), "80k-hours"),
    (re.compile(r"firing\s*line", re.I), "firing-line"),
    (re.compile(r"foreign\s*podicy", re.I), "foreign-podicy"),
    (re.compile(r"geopolitics\s*decanted", re.I), "geopolitics-decanted"),
    (re.compile(r"invest\s*like\s*the\s*best", re.I), "invest-like-the-best"),
    (re.compile(r"irregular\s*warfare", re.I), "irregular-warfare"),
    (re.compile(r"lawfare", re.I), "lawfare-daily"),
    (re.compile(r"lex\s*fridman", re.I), "lex-fridman-cn"),
    (re.compile(r"masters\s*in\s*business", re.I), "masters-in-business"),
    (re.compile(r"natsec\s*matters", re.I), "natsec-matters"),
    (re.compile(r"sourcery", re.I), "sourcery"),
    (re.compile(r"every\s*podcast", re.I), "the-every-podcast"),
    (re.compile(r"jedburgh", re.I), "jedburgh"),
    (re.compile(r"a16z|the\s*method", re.I), "a16z-show"),
    (re.compile(r"training\s*data", re.I), "training-data"),
    (re.compile(r"北大\s*ai\s*课|manus|独立讲座", re.I), "standalone-talks"),
    (re.compile(r"苔藓之火", re.I), "tai-xian-zhi-huo"),
    (re.compile(r"硅谷101", re.I), "gui-gu-101"),
    (re.compile(r"42章经", re.I), "42-zhangjing"),
    (re.compile(r"十字路口", re.I), "crossing"),
]


def infer_show_id(slug: str, show_str: str) -> tuple[str, str]:
    if slug in TAXONOMY_SLUGS:
        sid, ser = TAXONOMY_SLUGS[slug]
        if sid == "lex-fridman":
            sid = "lex-fridman-cn"
        return sid, ser
    for pat, sid in SHOW_PATTERNS:
        if pat.search(show_str or ""):
            return sid, ""
    return "", ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    load_taxonomy_from_mjs()
    shows = json.loads((POD_DIR / "shows.json").read_text())
    show_by_id = {s["showId"]: s for s in shows}
    idx_path = POD_DIR / "index.json"
    idx = json.loads(idx_path.read_text())

    fixed_idx = 0
    fixed_files = 0
    unresolved = []

    for item in idx:
        slug = item["slug"]
        sid = item.get("showId") or ""
        series = item.get("series") or ""
        if not sid or sid == "lex-fridman":
            inferred_sid, inferred_ser = infer_show_id(slug, item.get("show", ""))
            if inferred_sid:
                sid = inferred_sid
                if inferred_ser and not series:
                    series = inferred_ser
            else:
                unresolved.append((slug, item.get("show", "")))
                continue

        sh = show_by_id.get(sid)
        if not sh:
            unresolved.append((slug, sid))
            continue

        changed = False
        for k, v in (
            ("showId", sid),
            ("showName", sh["name"]),
            ("host", sh.get("host", "")),
            ("publisher", sh.get("publisher", "")),
            ("shelf", sh.get("shelf", "")),
        ):
            if v and item.get(k) != v:
                item[k] = v
                changed = True
        if series and item.get("series") != series:
            item["series"] = series
            changed = True
        if changed:
            fixed_idx += 1

        ep_path = POD_DIR / f"{slug}.json"
        if ep_path.exists():
            ep = json.loads(ep_path.read_text())
            ep_changed = False
            for k, v in (
                ("showId", sid),
                ("showName", sh["name"]),
                ("host", sh.get("host", "")),
                ("publisher", sh.get("publisher", "")),
                ("shelf", sh.get("shelf", "")),
            ):
                if v and ep.get(k) != v:
                    ep[k] = v
                    ep_changed = True
            if series and ep.get("series") != series:
                ep["series"] = series
                ep_changed = True
            if ep_changed:
                fixed_files += 1
                if not args.dry_run:
                    ep_path.write_text(json.dumps(ep, ensure_ascii=False, indent=2) + "\n")

    # Recompute shows.json counts & latestDate
    counts: dict[str, int] = {}
    latest: dict[str, str] = {}
    for item in idx:
        sid = item.get("showId")
        if not sid:
            continue
        counts[sid] = counts.get(sid, 0) + 1
        d = item.get("date", "")
        if d > latest.get(sid, ""):
            latest[sid] = d
    for sh in shows:
        sid = sh["showId"]
        sh["episodeCount"] = counts.get(sid, 0)
        sh["latestDate"] = latest.get(sid, "")

    if not args.dry_run:
        idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=2) + "\n")
        (POD_DIR / "shows.json").write_text(json.dumps(shows, ensure_ascii=False, indent=2) + "\n")

    print(f"fixed_idx={fixed_idx}, fixed_files={fixed_files}, unresolved={len(unresolved)}")
    for u in unresolved[:10]:
        print("  unresolved:", u)


if __name__ == "__main__":
    main()
