#!/usr/bin/env python3
"""Rebuild data/podcasts/index.json, index.en.json and shows.json from episode files.

Deterministic: safe to run after concurrent ingest processes (which read-modify-write
the index and can lose each other's updates).
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD = ROOT / "data" / "podcasts"
EN_DIR = POD / "en"
CONTROL = {"index", "index.en", "shows", "shows.en"}
CAT_EN = {"AI 前沿": "AI", "科技与产品": "Tech", "金融与宏观": "Finance & Macro", "军事与地缘": "Defense & Geopolitics"}


def main() -> None:
    episodes = []
    for f in sorted(POD.glob("*.json")):
        if f.stem in CONTROL:
            continue
        try:
            ep = json.loads(f.read_text())
        except Exception:
            print("skip unreadable", f.name)
            continue
        if not ep.get("slug"):
            continue
        episodes.append(ep)

    index = [{k: v for k, v in ep.items() if k not in ("sections", "transcript")} for ep in episodes]
    index.sort(key=lambda e: (e.get("date", ""), e.get("slug", "")), reverse=True)
    (POD / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n")

    zh_by_slug = {e["slug"]: e for e in index}
    en_index = {}
    for f in sorted(EN_DIR.glob("*.json")):
        slug = f.stem
        if slug not in zh_by_slug:
            continue
        try:
            en = json.loads(f.read_text())
        except Exception:
            continue
        zh = zh_by_slug[slug]
        summary = (en.get("summary") or zh.get("summary") or "").split("\n\n")[0][:360]
        en_index[slug] = {
            "englishTitle": en.get("title") or zh.get("displayTitle") or zh.get("title"),
            "summary": summary,
            "category": CAT_EN.get(zh.get("category"), zh.get("category")),
            "guest": en.get("guest") or zh.get("guest") or "",
            "show": zh.get("showName") or zh.get("show"),
        }
    (POD / "index.en.json").write_text(json.dumps(en_index, ensure_ascii=False, indent=2) + "\n")

    shows = json.loads((POD / "shows.json").read_text())
    for show in shows:
        sid = show.get("showId")
        rows = [e for e in index if e.get("showId") == sid]
        show["episodeCount"] = len(rows)
        if rows:
            show["latestDate"] = max(e["date"] for e in rows if e.get("date"))
    (POD / "shows.json").write_text(json.dumps(shows, ensure_ascii=False, indent=1) + "\n")

    print(f"rebuilt index.json ({len(index)} episodes), index.en.json ({len(en_index)}), shows.json ({len(shows)})")


if __name__ == "__main__":
    main()
