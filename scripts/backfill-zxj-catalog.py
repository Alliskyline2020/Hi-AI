#!/usr/bin/env python3
"""Backfill the complete 张小珺·商业访谈录 catalog from the Apple Podcasts iTunes API.

For every episode missing from data/podcasts/:
  - creates data/podcasts/<slug>.json (summary from official shownotes, no fabricated digest)
  - downloads the official cover art to public/covers/pod-<slug>.jpg
  - appends it to data/podcasts/index.json (date-desc, same convention as the repo)
and finally updates the show record in data/podcasts/shows.json.

Usage:
  python3 scripts/backfill-zxj-catalog.py [--dry-run] [--limit N] [--no-covers]
"""
from __future__ import annotations

import html as htmllib
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
COVER_DIR = ROOT / "public" / "covers"
ITUNES_URL = "https://itunes.apple.com/lookup?id=1634356920&entity=podcastEpisode&limit=200"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

SHOW = {
    "show": "张小珺·商业访谈录",
    "showId": "zhang-xiaojun",
    "showName": "张小珺·商业访谈录",
    "showRaw": "张小珺Jùn｜商业访谈录",
    "host": "张小珺",
    "publisher": "语言即世界工作室",
    "shelf": "科技媒体与长访谈",
}
FIN_RE = re.compile(r"投资|创投|基金|资本|宏观|美股|利率|经济|IPO|上市|估值|募资|一级市场")
NUM_RE = re.compile(r"^(\d{1,3})\s*[.、．]\s*")
GUEST_RES = [
    re.compile(r"[对和]\s*(.{2,25}?)(?:创始人|(?:的)\s*\d*(?:小时|小时)|聊|的访谈|对话)"),
    re.compile(r"[对和]\s*(.{2,25}?)的"),
]


def strip_html(text: str) -> str:
    text = htmllib.unescape(text or "")
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def trim_summary(text: str, limit: int = 300) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit]
    for sep in ("。", "！", "？", "；"):
        pos = cut.rfind(sep)
        if pos >= limit * 0.5:
            return cut[: pos + 1]
    return cut + "……"


def guest_of(title: str) -> str:
    for pat in GUEST_RES:
        m = pat.search(title)
        if m:
            name = m.group(1).strip(" ：:，,、")
            name = re.sub(r"^(著名|前|清华|北大|资深)+", "", name)
            if 1 < len(name) <= 25 and not any(ch.isdigit() for ch in name):
                return name
    return ""


def category_of(title: str) -> str:
    return "金融与宏观" if FIN_RE.search(title) else "AI 前沿"


def episode_num(title: str) -> int | None:
    m = NUM_RE.match(title.strip())
    return int(m.group(1)) if m else None


def download(url: str, dest: Path) -> bool:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        data = urllib.request.urlopen(req, timeout=30).read()
        if len(data) < 1200:
            return False
        dest.write_bytes(data)
        return True
    except Exception as exc:
        print(f"    cover FAILED: {exc}")
        return False


def main() -> None:
    dry = "--dry-run" in sys.argv
    no_covers = "--no-covers" in sys.argv
    limit = None
    if "--limit" in sys.argv:
        limit = int(sys.argv[sys.argv.index("--limit") + 1])

    data = json.loads(urllib.request.urlopen(urllib.request.Request(ITUNES_URL, headers={"User-Agent": UA}), timeout=30).read().decode())
    remote = [r for r in data["results"] if r.get("wrapperType") == "podcastEpisode"]
    remote.sort(key=lambda r: r.get("releaseDate") or "")
    print(f"iTunes episodes: {len(remote)}")

    index_path = POD_DIR / "index.json"
    index = json.loads(index_path.read_text())
    existing = [x for x in index if x.get("showId") == SHOW["showId"]]
    have_nums = {episode_num(x["title"]) for x in existing if episode_num(x["title"]) is not None}
    have_titles = {re.sub(r"\s+", "", x["title"]) for x in existing}
    have_slugs = {x["slug"] for x in index}
    print(f"local episodes: {len(existing)} (numbered {len(have_nums)})")

    todo = []
    for r in remote:
        title = (r.get("trackName") or "").strip()
        num = episode_num(title)
        if num is not None and num in have_nums:
            continue
        if re.sub(r"\s+", "", title) in have_titles:
            continue
        todo.append(r)
    print(f"missing episodes: {len(todo)}")
    if limit:
        todo = todo[:limit]
        print(f"limited to: {len(todo)}")

    added = 0
    eid_base = int(time.time() * 1000)
    for i, r in enumerate(todo):
        title = (r.get("trackName") or "").strip()
        # drop redundant zero-padded prefix: "001 1. 和…" -> "1. 和…"
        m2 = re.match(r"^(\d{1,3})\s+(?=\d{1,3}\s*[.、．])", title)
        if m2:
            title = title[m2.end():]
        num = episode_num(title)
        date = (r.get("releaseDate") or "")[:10]
        desc = strip_html(r.get("description") or r.get("shortDescription") or "")
        summary = trim_summary(desc)
        if not summary:
            summary = trim_summary(strip_html(r.get("longDescription") or "") or title)
        slug_date = date or "unknown-date"
        tag = f"{num:03d}" if num is not None else f"x{(r.get('trackId') or i) % 100000:05d}"
        slug = f"{slug_date}-{tag}-zhang-xiaojun"
        while slug in have_slugs:
            slug += "-b"
        cover_rel = f"/covers/pod-{slug}.jpg"
        secs = [{
            "id": "summary-0",
            "title": "核心摘要",
            "kind": "summary",
            "paragraphs": [summary],
        }]
        dur_min = round((r.get("trackTimeMillis") or 0) / 60000)
        guest = guest_of(title)
        entry = {
            "slug": slug,
            "title": title,
            "displayTitle": title,
            "show": SHOW["show"],
            "guest": guest,
            "date": date,
            "category": category_of(title),
            "sourceUrl": "",
            "sourceLabel": "",
            "showId": SHOW["showId"],
            "showName": SHOW["showName"],
            "host": SHOW["host"],
            "publisher": SHOW["publisher"],
            "shelf": SHOW["shelf"],
            "showRaw": SHOW["showRaw"],
            "cover": cover_rel,
            "_eid": f"ep_{eid_base + i}",
            "_template_v2": True,
            "summary": summary,
            "durationMin": dur_min,
            "transcript": [],
            "sections": secs,
        }
        print(f"[{i + 1}/{len(todo)}] {date} #{tag} {title[:44]} ({dur_min}min, cat={entry['category']}, guest={guest or '-'})")
        added += 1
        if dry:
            continue
        (POD_DIR / f"{slug}.json").write_text(json.dumps(entry, ensure_ascii=False, indent=1) + "\n")
        if not no_covers:
            art = r.get("artworkUrl600") or r.get("artworkUrl160")
            if art and not download(art, COVER_DIR / f"pod-{slug}.jpg"):
                print(f"    !! cover missing for {slug}")
        index.append({k: v for k, v in entry.items() if k not in ("transcript", "sections", "durationMin")})
        have_slugs.add(slug)
        added += 1

    if dry:
        print(f"dry run: would add {added} episodes")
        return

    index.sort(key=lambda x: x.get("date") or "", reverse=True)
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n")

    shows_path = POD_DIR / "shows.json"
    shows = json.loads(shows_path.read_text())
    total = sum(1 for x in index if x.get("showId") == SHOW["showId"])
    latest = max((x["date"] for x in index if x.get("showId") == SHOW["showId"]), default="")
    for show in shows:
        if show.get("showId") == SHOW["showId"]:
            show["episodeCount"] = total
            show["latestDate"] = latest
    shows_path.write_text(json.dumps(shows, ensure_ascii=False, indent=1) + "\n")
    print(f"done: added {added}; show now has {total} episodes, latest {latest}")


if __name__ == "__main__":
    main()
