#!/usr/bin/env python3
"""
Backfill & sync episodes for 苔藓之火 (tai-xian-zhi-huo) from Apple Podcasts iTunes API.

Uses faster-whisper (CPU int8) for Chinese ASR transcription, then feeds segments
through `scripts/ingest-bilingual-podcast.py` to produce ZH + EN digests,
bilingual transcripts, covers, and index/show updates.

Usage:
  python3 scripts/sync-taixianzhihuo.py [--max-episodes 5] [--model base] [--dry-run]
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import tempfile
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
ITUNES_URL = "https://itunes.apple.com/lookup?id=1839281356&entity=podcastEpisode&limit=200"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"


def norm_title(title: str) -> str:
    s = re.sub(r"^\d+\.\s*", "", title or "")
    s = re.sub(r"[^\w\u4e00-\u9fff]+", "", s.lower())
    return s


def slugify(text: str, date_str: str) -> str:
    ascii_part = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    ascii_part = re.sub(r"[^a-z0-9]+", "-", ascii_part).strip("-")[:40].rstrip("-")
    if not ascii_part:
        import hashlib
        ascii_part = hashlib.sha1((text or "").encode("utf-8")).hexdigest()[:10]
    return f"{date_str}-txzh-{ascii_part}"


def fetch_apple_episodes() -> list[dict]:
    req = urllib.request.Request(ITUNES_URL, headers={"User-Agent": UA})
    data = json.loads(urllib.request.urlopen(req, timeout=20).read().decode("utf-8"))
    eps = [r for r in data.get("results", []) if r.get("wrapperType") == "podcastEpisode"]
    eps.sort(key=lambda e: e.get("releaseDate", ""), reverse=True)
    return eps


def transcribe_audio(audio_path: Path, model_name: str = "base") -> list[dict]:
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segments_iter, _ = model.transcribe(
        str(audio_path),
        language="zh",
        vad_filter=True,
        beam_size=1,
    )
    raw_segs: list[dict] = []
    for seg in segments_iter:
        txt = (seg.text or "").strip()
        if not txt:
            continue
        ts = int(seg.start)
        if raw_segs and len(raw_segs[-1]["text"]) < 260 and (ts - raw_segs[-1]["timestamp"]) < 35:
            raw_segs[-1]["text"] = f"{raw_segs[-1]['text']}，{txt}" if raw_segs[-1]["text"][-1] not in "。！？，、" else f"{raw_segs[-1]['text']}{txt}"
        else:
            raw_segs.append({"text": txt, "timestamp": ts})
    return raw_segs


def main():
    ap = argparse.ArgumentParser(description="Sync 苔藓之火 episodes")
    ap.add_argument("--max-episodes", type=int, default=4, help="Max episodes to process per run")
    ap.add_argument("--model", default="base", help="faster-whisper model size (tiny/base/small)")
    ap.add_argument("--dry-run", action="store_true", help="List missing episodes without transcribing")
    args = ap.parse_args()

    idx = json.loads((POD_DIR / "index.json").read_text())
    existing_titles = {norm_title(e.get("title", "")) for e in idx if e.get("showId") == "tai-xian-zhi-huo"}
    existing_titles |= {norm_title(e.get("displayTitle", "")) for e in idx if e.get("showId") == "tai-xian-zhi-huo"}
    existing_urls = {e.get("sourceUrl", "").strip() for e in idx if e.get("sourceUrl")}
    existing_slugs = {e.get("slug", "") for e in idx}

    eps = fetch_apple_episodes()
    todo = []
    for ep in eps:
        title = (ep.get("trackName") or "").strip()
        src_url = (ep.get("trackViewUrl") or "").strip()
        audio_url = (ep.get("episodeUrl") or "").strip()
        if not title or not audio_url:
            continue
        if norm_title(title) in existing_titles or (src_url and src_url in existing_urls):
            continue
        date_str = (ep.get("releaseDate") or "")[:10] or "2026-01-01"
        slug = slugify(title, date_str)
        if slug in existing_slugs:
            continue
        todo.append({
            "title": title,
            "date": date_str,
            "slug": slug,
            "audio_url": audio_url,
            "source_url": src_url,
            "cover": ep.get("artworkUrl600") or ep.get("artworkUrl160") or "",
        })

    print(f"[txzh] Total on Apple Podcasts: {len(eps)} | Missing: {len(todo)}", flush=True)
    picked = todo[: args.max_episodes]
    for item in picked:
        print(f"  -> {item['date']} | {item['slug']} | {item['title']}", flush=True)

    if args.dry_run or not picked:
        return

    bi_path = ROOT / "scripts" / "ingest-bilingual-podcast.py"
    spec = importlib.util.spec_from_file_location("ibp", bi_path)
    ibp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ibp)

    for item in picked:
        print(f"[txzh] Downloading audio for {item['slug']}...", flush=True)
        with tempfile.TemporaryDirectory() as tmpdir:
            audio_path = Path(tmpdir) / "audio.mp3"
            req = urllib.request.Request(item["audio_url"], headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as resp, open(audio_path, "wb") as f:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    f.write(chunk)
            print(f"[txzh] Transcribing {item['slug']} with faster-whisper ({args.model})...", flush=True)
            raw_segs = transcribe_audio(audio_path, model_name=args.model)
            print(f"[txzh] Transcribed {len(raw_segs)} segments for {item['slug']}.", flush=True)
            if len(raw_segs) < 5:
                print(f"[txzh] Skipping {item['slug']}: too few segments.", flush=True)
                continue
            ibp.ingest_episode(
                raw_segs=raw_segs,
                slug=item["slug"],
                title=item["title"],
                show_id="tai-xian-zhi-huo",
                date=item["date"],
                source_url=item["source_url"],
                cover=item["cover"],
                source_label="Apple Podcasts",
            )


if __name__ == "__main__":
    main()
