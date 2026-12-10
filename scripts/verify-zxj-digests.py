#!/usr/bin/env python3
"""Verify that every 张小珺 episode carries the full digest (transcript + gold template)."""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD = ROOT / "data" / "podcasts"
GOLD = {"summary", "quotes", "contrarian", "hotTakes", "stories", "heuristics", "chapters"}

index = json.loads((POD / "index.json").read_text())
rows = [e for e in index if e.get("showId") == "zhang-xiaojun"]
full, partial, summary_only, missing_cover, bad_cover = [], [], [], [], []
for e in rows:
    f = POD / f"{e['slug']}.json"
    if not f.exists():
        summary_only.append(e["slug"]); continue
    ep = json.loads(f.read_text())
    kinds = {s.get("kind") for s in ep.get("sections") or []}
    tr = ep.get("transcript") or []
    if tr and kinds >= GOLD:
        full.append(e["slug"])
    elif tr:
        partial.append((e["slug"], sorted(GOLD - kinds)))
    else:
        summary_only.append(e["slug"])
    cover = ep.get("cover") or e.get("cover")
    p = ROOT / "public" / cover.lstrip("/") if cover else None
    if not cover:
        missing_cover.append(e["slug"])
    elif p and not p.exists():
        bad_cover.append(e["slug"])

print(f"total: {len(rows)}")
print(f"full digest (transcript + 7 sections): {len(full)}")
print(f"partial: {len(partial)}")
for slug, miss in partial[:10]:
    print("  partial", slug, "missing", miss)
print(f"summary-only: {len(summary_only)}")
for s in summary_only[:10]:
    print("  summary-only", s)
print(f"missing cover: {len(missing_cover)}  broken cover: {len(bad_cover)}")
