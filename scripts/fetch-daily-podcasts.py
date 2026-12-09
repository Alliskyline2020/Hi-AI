#!/usr/bin/env python3
"""
Cloud Daily Podcast Fetcher & Bilingual Digest Pipeline.

Discovers recent episodes from curated shows with official/embedded transcripts
(Odd Lots, 80,000 Hours, Latent Space, Dwarkesh, ChinaTalk, Lex Fridman),
parses and normalizes their transcripts, and feeds them through
`scripts/ingest-bilingual-podcast.py` (or `ingest-lex-glm.py` for Lex) to
produce BOTH Chinese and English digests + bilingual transcripts + covers.

Usage:
  python3 scripts/fetch-daily-podcasts.py [--days 7] [--max-episodes 3] [--dry-run]
"""

from __future__ import annotations

import argparse
import datetime as dt
import email.utils
import html as htmllib
import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

RSS_SHOWS = [
    {
        "show_id": "odd-lots",
        "url": "https://www.omnycontent.com/d/playlist/e73c998e-6e60-432f-8610-ae210140c5b1/8a94442e-5a74-4fa2-8b8d-ae27003a8d6b/982f5071-765c-403d-969d-ae27003a8d83/podcast.rss",
        "mode": "omny",
    },
    {
        "show_id": "80k-hours",
        "url": "https://feeds.transistor.fm/80000-hours-podcast",
        "mode": "transistor",
    },
    {
        "show_id": "latent-space",
        "url": "https://www.latent.space/feed",
        "mode": "substack_vtt",
    },
    {
        "show_id": "dwarkesh",
        "url": "https://www.dwarkeshpatel.com/feed",
        "mode": "substack_vtt",
    },
    {
        "show_id": "chinatalk",
        "url": "https://www.chinatalk.media/feed",
        "mode": "substack_vtt",
    },
]

GENERIC_SPEAKER_RE = re.compile(r"^(?:speaker\s*\d+|host|guest|unknown|说话人\s*\d*)$", re.I)
DISCLAIMER_RE = re.compile(
    r"(?:transcript\s+(?:was\s+)?(?:automatically\s+)?generated|may\s+contain\s+errors|whisper|diarization|voice\s+identification)",
    re.I,
)


def http_get(url: str, timeout: int = 18) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    return urllib.request.urlopen(req, timeout=timeout).read()


def norm_url(url: str) -> str:
    if not url:
        return ""
    try:
        p = urllib.parse.urlparse(url.strip())
        path = p.path.rstrip("/")
        return f"{p.scheme.lower()}://{p.netloc.lower()}{path}"
    except Exception:
        return url.strip().rstrip("/").lower()


def norm_title(title: str) -> str:
    s = re.sub(r"[^\w\s]", " ", (title or "").lower())
    return re.sub(r"\s+", " ", s).strip()


def extract_yt_id(url: str) -> str:
    if not url:
        return ""
    m = re.search(r"(?:youtube\.com/watch\?v=|youtu\.be/)([A-Za-z0-9_-]{11})", url)
    return m.group(1) if m else ""


def slugify(text: str) -> str:
    s = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s[:48].rstrip("-") or "episode"


def parse_pub_date(raw: str) -> dt.datetime | None:
    if not raw:
        return None
    try:
        d = email.utils.parsedate_to_datetime(raw.strip())
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return d.astimezone(dt.timezone.utc)
    except Exception:
        return None


def clock_to_seconds(clock: str) -> int:
    parts = [float(x) for x in clock.replace(",", ".").split(":")]
    if len(parts) == 3:
        return int(parts[0] * 3600 + parts[1] * 60 + parts[2])
    if len(parts) == 2:
        return int(parts[0] * 60 + parts[1])
    return 0


def parse_vtt_to_segments(vtt_text: str) -> list[dict]:
    cues: list[dict] = []
    lines = vtt_text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        m = re.match(r"(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->\s*(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}", line)
        if m:
            start_str = line.split("-->")[0].strip()
            ts = clock_to_seconds(start_str)
            i += 1
            txt_lines = []
            while i < len(lines) and lines[i].strip():
                txt_lines.append(lines[i].strip())
                i += 1
            raw_txt = " ".join(txt_lines)
            spk = ""
            vm = re.match(r"<v\s+([^>]+)>(.*)$", raw_txt)
            if vm:
                spk = vm.group(1).strip()
                raw_txt = vm.group(2)
            clean = re.sub(r"<[^>]+>", "", raw_txt)
            clean = re.sub(r"\s+", " ", htmllib.unescape(clean)).strip()
            if clean and not DISCLAIMER_RE.search(clean):
                if GENERIC_SPEAKER_RE.match(spk):
                    spk = ""
                cues.append({"speaker": spk, "text": clean, "timestamp": ts})
        i += 1

    # Merge short cues into coherent ~360-500 char paragraphs
    merged: list[dict] = []
    for cue in cues:
        if not merged:
            merged.append(dict(cue))
            continue
        prev = merged[-1]
        same_spk = (cue["speaker"] == prev["speaker"]) or (not cue["speaker"])
        within_len = len(prev["text"]) < 380
        within_time = (cue["timestamp"] - prev["timestamp"]) < 40
        ends_sent = prev["text"][-1:] in ".?!。？！"
        if same_spk and within_len and within_time and not (len(prev["text"]) >= 240 and ends_sent):
            prev["text"] = f"{prev['text']} {cue['text']}".strip()
        else:
            merged.append(dict(cue))
    for seg in merged:
        if not seg.get("speaker"):
            seg.pop("speaker", None)
    return merged


def parse_omny_timestamps(text: str) -> list[dict]:
    segs: list[dict] = []
    cur_ts = 0
    for block in re.split(r"\r?\n\s*\r?\n", text.strip()):
        lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        if not lines:
            continue
        if re.match(r"^\d{1,2}:\d{2}:\d{2}$", lines[0]):
            cur_ts = clock_to_seconds(lines[0])
            lines = lines[1:]
        body = " ".join(lines).strip()
        if not body or DISCLAIMER_RE.search(body):
            continue
        spk = ""
        m = re.match(r"^([A-Za-z0-9 .'\-]{1,40}):\s+(.+)$", body)
        if m:
            cand_spk = m.group(1).strip()
            body = m.group(2).strip()
            if not GENERIC_SPEAKER_RE.match(cand_spk):
                spk = cand_spk
        seg = {"text": body, "timestamp": cur_ts}
        if spk:
            seg["speaker"] = spk
        if segs and segs[-1].get("speaker", "") == spk and len(segs[-1]["text"]) < 320 and (cur_ts - segs[-1]["timestamp"]) < 35:
            segs[-1]["text"] = f"{segs[-1]['text']} {body}"
        else:
            segs.append(seg)
    return segs


def parse_transistor_txt(text: str) -> list[dict]:
    segs: list[dict] = []
    cur_spk = ""
    for block in re.split(r"\r?\n\s*\r?\n", text.strip()):
        body = re.sub(r"\s+", " ", block).strip()
        if not body or DISCLAIMER_RE.search(body):
            continue
        m = re.match(r"^([A-Z][A-Za-z0-9 .'\-]{1,40}):\s+(.+)$", body)
        if m:
            cand_spk = m.group(1).strip()
            body = m.group(2).strip()
            cur_spk = "" if GENERIC_SPEAKER_RE.match(cand_spk) else cand_spk
        if segs and segs[-1].get("speaker", "") == cur_spk and len(segs[-1]["text"]) < 420:
            segs[-1]["text"] = f"{segs[-1]['text']} {body}"
        else:
            seg = {"text": body}
            if cur_spk:
                seg["speaker"] = cur_spk
            segs.append(seg)
    return segs


def extract_cover_and_yt(item_el: ET.Element, page_html: str = "") -> tuple[str, str]:
    cover = ""
    yt_url = ""
    ns_itunes = "{http://www.itunes.com/dtds/podcast-1.0.dtd}"
    it_img = item_el.find(f"{ns_itunes}image")
    if it_img is not None and it_img.attrib.get("href"):
        cover = it_img.attrib["href"].strip()
    if not cover:
        enc = item_el.find("enclosure")
        if enc is not None and "image" in enc.attrib.get("type", ""):
            cover = enc.attrib.get("url", "").strip()
    if not cover and page_html:
        m = re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']', page_html, re.I)
        if m:
            cover = htmllib.unescape(m.group(1).strip())
    if page_html:
        ym = re.search(r'https://(?:www\.)?(?:youtube\.com/watch\?v=|youtu\.be/)([A-Za-z0-9_-]{11})', page_html)
        if ym:
            yt_url = f"https://www.youtube.com/watch?v={ym.group(1)}"
    return cover, yt_url


def build_dedup_sets(idx: list[dict]) -> tuple[set[str], set[str], set[str], set[str]]:
    urls, yts, titles, slugs = set(), set(), set(), set()
    for ep in idx:
        if ep.get("slug"):
            slugs.add(ep["slug"])
        for k in ("sourceUrl", "youtubeUrl", "bilibiliUrl"):
            u = ep.get(k, "")
            if u:
                urls.add(norm_url(u))
                yid = extract_yt_id(u)
                if yid:
                    yts.add(yid)
        if ep.get("englishTitle"):
            titles.add(norm_title(ep["englishTitle"]))
        if ep.get("title"):
            titles.add(norm_title(ep["title"]))
    return urls, yts, titles, slugs


def discover_rss_candidates(cutoff_utc: dt.datetime, dedup: tuple[set[str], set[str], set[str], set[str]]) -> list[dict]:
    seen_urls, seen_yts, seen_titles, seen_slugs = dedup
    candidates: list[dict] = []
    for spec in RSS_SHOWS:
        sid = spec["show_id"]
        mode = spec["mode"]
        try:
            raw = http_get(spec["url"], timeout=15)
            root = ET.fromstring(raw)
        except Exception as e:
            print(f"[pod-skip] {sid} RSS error: {e}", flush=True)
            continue

        # Channel fallback image
        ns_itunes = "{http://www.itunes.com/dtds/podcast-1.0.dtd}"
        ch_img_el = root.find(f"./channel/{ns_itunes}image")
        ch_cover = ch_img_el.attrib.get("href", "").strip() if ch_img_el is not None else ""

        for it in root.findall(".//item")[:12]:
            pub_dt = parse_pub_date(it.findtext("pubDate") or "")
            if pub_dt and pub_dt < cutoff_utc:
                continue
            title = (it.findtext("title") or "").strip()
            link = (it.findtext("link") or "").strip()
            if not title:
                continue
            if norm_url(link) in seen_urls or norm_title(title) in seen_titles:
                continue
            date_str = pub_dt.strftime("%Y-%m-%d") if pub_dt else dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")
            slug = f"{date_str}-{sid}-{slugify(title)}"[:72].rstrip("-")
            if slug in seen_slugs:
                continue

            tx_urls = [c.attrib.get("url", "").strip() for c in it if "transcript" in c.tag.lower() and c.attrib.get("url")]
            segs: list[dict] = []
            cover, yt_url = extract_cover_and_yt(it)

            if mode == "omny" and tx_urls:
                txt_url = next((u for u in tx_urls if "TextWithTimestamps" in u), "")
                vtt_url = next((u for u in tx_urls if "WebVTT" in u), "")
                try:
                    if txt_url:
                        segs = parse_omny_timestamps(http_get(txt_url).decode("utf-8", "ignore"))
                    elif vtt_url:
                        segs = parse_vtt_to_segments(http_get(vtt_url).decode("utf-8", "ignore"))
                except Exception as e:
                    print(f"[pod-skip] {sid} omny transcript err: {e}", flush=True)
            elif mode == "transistor" and tx_urls:
                txt_url = tx_urls[0]
                try:
                    segs = parse_transistor_txt(http_get(txt_url).decode("utf-8", "ignore"))
                    if link and not cover:
                        pg = http_get(link, timeout=12).decode("utf-8", "ignore")
                        c2, y2 = extract_cover_and_yt(it, pg)
                        cover = cover or c2
                        yt_url = yt_url or y2
                except Exception as e:
                    print(f"[pod-skip] {sid} transistor err: {e}", flush=True)
            elif mode == "substack_vtt" and link:
                try:
                    pg = http_get(link, timeout=12).decode("utf-8", "ignore")
                    vtts = re.findall(r'https://[^\s"\'<>]+\.vtt', pg)
                    if vtts:
                        vtt_raw = http_get(vtts[0], timeout=15).decode("utf-8", "ignore")
                        segs = parse_vtt_to_segments(vtt_raw)
                        c2, y2 = extract_cover_and_yt(it, pg)
                        cover = cover or c2
                        yt_url = yt_url or y2
                except Exception as e:
                    print(f"[pod-skip] {sid} page/vtt err: {e}", flush=True)

            if len(segs) < 5:
                continue
            if yt_url and extract_yt_id(yt_url) in seen_yts:
                continue

            candidates.append({
                "show_id": sid,
                "slug": slug,
                "title": title,
                "date": date_str,
                "source_url": link,
                "youtube_url": yt_url,
                "cover": cover or ch_cover,
                "segments": segs,
            })
            # Cap candidates per show so one prolific show does not dominate
            if sum(1 for c in candidates if c["show_id"] == sid) >= 2:
                break

    # Interleave shows newest-first so each daily run covers diverse shows
    by_show: dict[str, list[dict]] = {}
    for c in candidates:
        by_show.setdefault(c["show_id"], []).append(c)
    for rows in by_show.values():
        rows.sort(key=lambda x: x["date"], reverse=True)
    ordered: list[dict] = []
    while by_show:
        for sid in list(by_show.keys()):
            ordered.append(by_show[sid].pop(0))
            if not by_show[sid]:
                del by_show[sid]
    ordered.sort(key=lambda x: x["date"], reverse=True)
    return ordered


def check_and_run_lex(limit: int, dry_run: bool) -> int:
    if limit <= 0:
        return 0
    lex_path = ROOT / "scripts" / "ingest-lex-glm.py"
    if not lex_path.exists():
        return 0
    spec = importlib.util.spec_from_file_location("ilg", lex_path)
    ilg = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ilg)
    try:
        yt_ids, _ = ilg.existing_index_keys()
        cat = ilg.scrape_catalog()
    except Exception as e:
        print(f"[lex] Catalog check failed: {e}", flush=True)
        return 0
    todo = [c for c in cat if not (c.get("yt_id") and c["yt_id"] in yt_ids)]
    if not todo:
        print("[lex] No new official-transcript episodes.", flush=True)
        return 0
    print(f"[lex] Found {len(todo)} new official-transcript episode(s).", flush=True)
    if dry_run:
        return min(len(todo), limit)
    cmd = [sys.executable, "-u", str(lex_path), "--limit", str(limit), "--batch-push", "0"]
    subprocess.run(cmd, cwd=str(ROOT), check=True)
    return min(len(todo), limit)


def main():
    ap = argparse.ArgumentParser(description="Daily cloud podcast fetcher & bilingual digest generator")
    ap.add_argument("--days", type=int, default=7, help="Lookback window in days")
    ap.add_argument("--max-episodes", type=int, default=3, help="Max episodes to ingest per run")
    ap.add_argument("--dry-run", action="store_true", help="Discover and parse without calling GLM or writing files")
    args = ap.parse_args()

    idx_path = POD_DIR / "index.json"
    idx = json.loads(idx_path.read_text()) if idx_path.exists() else []
    dedup = build_dedup_sets(idx)
    cutoff = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=args.days)

    used = check_and_run_lex(min(1, args.max_episodes), args.dry_run)
    remaining = max(0, args.max_episodes - used)
    if remaining == 0:
        return

    print(f"[pod-fetch] Scanning {len(RSS_SHOWS)} transcript-enabled shows (last {args.days}d)...", flush=True)
    candidates = discover_rss_candidates(cutoff, dedup)
    print(f"[pod-fetch] Found {len(candidates)} fresh episode(s) with official/embedded transcripts.", flush=True)

    picked = candidates[:remaining]
    for ep in picked:
        print(
            f"  -> {ep['date']} | {ep['show_id']} | {ep['slug']} | {len(ep['segments'])} segs | {ep['title'][:65]}",
            flush=True,
        )
    if args.dry_run or not picked:
        return

    bi_path = ROOT / "scripts" / "ingest-bilingual-podcast.py"
    spec = importlib.util.spec_from_file_location("ibp", bi_path)
    ibp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ibp)

    for ep in picked:
        try:
            ibp.ingest_episode(
                raw_segs=ep["segments"],
                slug=ep["slug"],
                title=ep["title"],
                show_id=ep["show_id"],
                date=ep["date"],
                source_url=ep["source_url"],
                youtube_url=ep["youtube_url"],
                cover=ep["cover"],
            )
        except Exception as e:
            print(f"[pod-err] Failed {ep['slug']}: {e}", flush=True)


if __name__ == "__main__":
    main()
