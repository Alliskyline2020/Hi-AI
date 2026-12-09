#!/usr/bin/env python3
"""Sync official publish dates for all zhang-xiaojun episodes via Apple Podcasts iTunes API."""

import json
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
INDEX_PATH = POD_DIR / "index.json"
SHOWS_PATH = POD_DIR / "shows.json"

URL = "https://itunes.apple.com/lookup?id=1634356920&entity=podcastEpisode&limit=200"


def main():
    data = json.loads(urllib.request.urlopen(URL, timeout=20).read().decode())
    eps = [r for r in data.get("results", []) if r.get("wrapperType") == "podcastEpisode"]
    by_num = {}
    for r in eps:
        dt = (r.get("releaseDate") or "")[:10]
        name = r.get("trackName", "")
        m = re.match(r"^(\d{1,3})\s*[.、．\s]", name)
        if m and dt:
            by_num[int(m.group(1))] = dt

    def find_date(title: str) -> str | None:
        m = re.match(r"^(\d{1,3})\s*[.、．\s]", title)
        if m and int(m.group(1)) in by_num:
            return by_num[int(m.group(1))]
        # Keyword fallback for unnumbered titles
        for kw in ("罗福莉", "杨钊", "最智能的VLA", "VLA经典论文"):
            if kw in title:
                for r in eps:
                    if kw in r.get("trackName", "") or (kw == "最智能的VLA" and "VLA" in r.get("trackName", "")):
                        return (r.get("releaseDate") or "")[:10]
        return None

    idx = json.loads(INDEX_PATH.read_text())
    shows = json.loads(SHOWS_PATH.read_text())
    updated = 0
    for meta in idx:
        if meta.get("showId") != "zhang-xiaojun":
            continue
        dt = find_date(meta.get("displayTitle", ""))
        if dt and dt != meta.get("date"):
            meta["date"] = dt
            ep_path = POD_DIR / f"{meta['slug']}.json"
            if ep_path.exists():
                ep = json.loads(ep_path.read_text())
                ep["date"] = dt
                ep_path.write_text(json.dumps(ep, ensure_ascii=False, indent=2) + "\n")
            updated += 1

    idx.sort(key=lambda e: (e.get("date") or "", e.get("slug") or ""), reverse=True)
    for s in shows:
        rows = [e for e in idx if e.get("showId") == s["showId"]]
        s["episodeCount"] = len(rows)
        s["latestDate"] = max((r.get("date") or "" for r in rows), default="")

    INDEX_PATH.write_text(json.dumps(idx, ensure_ascii=False, indent=2) + "\n")
    SHOWS_PATH.write_text(json.dumps(shows, ensure_ascii=False, indent=2) + "\n")
    print(f"Updated official publish dates for {updated} zhang-xiaojun episodes.")


if __name__ == "__main__":
    main()
