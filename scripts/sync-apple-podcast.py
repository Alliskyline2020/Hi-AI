#!/usr/bin/env python3
"""
Generalized Apple Podcasts + faster-whisper + bilingual-first ingest script.

Works for any show in `data/podcasts/shows.json` given its Apple Podcasts ID.
Automatically detects Chinese vs English shows, deduplicates against `index.json`,
transcribes missing episodes (newest first), and runs `ingest-bilingual-podcast.py`.

Usage:
  python3 scripts/sync-apple-podcast.py --show-id gui-gu-101 --apple-id 1498541229 [--max-episodes 3] [--model base] [--dry-run]
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import re
import tempfile
import threading
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

ZH_SHOWS = {
    "tai-xian-zhi-huo",
    "gui-gu-101",
    "42-zhangjing",
    "crossing",
    "zhang-xiaojun",
    "ai-lian-jin-shu",
    "chuangjian-buildup",
}


def norm_title(title: str) -> str:
    s = re.sub(r"^\d+[.、．\s]+", "", title or "")
    s = re.sub(r"[^\w\u4e00-\u9fff]+", "", s.lower())
    return s


def slugify(text: str, date_str: str, show_id: str) -> str:
    ascii_part = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    ascii_part = re.sub(r"[^a-z0-9]+", "-", ascii_part).strip("-")[:36].rstrip("-")
    if not ascii_part:
        ascii_part = hashlib.sha1((text or "").encode("utf-8")).hexdigest()[:10]
    prefix = show_id[:12].rstrip("-")
    return f"{date_str}-{prefix}-{ascii_part}"


def fetch_apple_episodes(apple_id: str) -> list[dict]:
    url = f"https://itunes.apple.com/lookup?id={apple_id}&entity=podcastEpisode&limit=200"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    data = json.loads(urllib.request.urlopen(req, timeout=20).read().decode("utf-8"))
    eps = [r for r in data.get("results", []) if r.get("wrapperType") == "podcastEpisode"]
    eps.sort(key=lambda e: e.get("releaseDate", ""), reverse=True)
    return eps


_WHISPER_LOCK = threading.Lock()
_WHISPER_MODELS: dict[str, object] = {}


def get_whisper_model(model_name: str):
    """Reuse one faster-whisper model per process so backfill does not reload weights every episode."""
    with _WHISPER_LOCK:
        cached = _WHISPER_MODELS.get(model_name)
        if cached is None:
            from faster_whisper import WhisperModel

            cached = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=4)
            _WHISPER_MODELS[model_name] = cached
        return cached


def transcribe_audio(audio_path: Path, language: str, model_name: str = "base") -> list[dict]:
    model = get_whisper_model(model_name)
    segments_iter, _ = model.transcribe(
        str(audio_path),
        language=language,
        vad_filter=True,
        beam_size=1,
        condition_on_previous_text=False,
    )
    raw_segs: list[dict] = []
    sep = "，" if language == "zh" else " "
    for seg in segments_iter:
        txt = (seg.text or "").strip()
        if not txt:
            continue
        ts = int(seg.start)
        limit = 260 if language == "zh" else 380
        if raw_segs and len(raw_segs[-1]["text"]) < limit and (ts - raw_segs[-1]["timestamp"]) < 35:
            if language == "zh" and raw_segs[-1]["text"][-1] in "。！？，、":
                raw_segs[-1]["text"] = f"{raw_segs[-1]['text']}{txt}"
            else:
                raw_segs[-1]["text"] = f"{raw_segs[-1]['text']}{sep}{txt}"
        else:
            raw_segs.append({"text": txt, "timestamp": ts})
    return raw_segs


def main():
    ap = argparse.ArgumentParser(description="Sync any Apple Podcasts show")
    ap.add_argument("--show-id", required=True, help="showId in data/podcasts/shows.json")
    ap.add_argument("--apple-id", required=True, help="Apple Podcasts collectionId")
    ap.add_argument("--language", default="", help="Whisper language (zh or en; auto-detected if empty)")
    ap.add_argument("--max-episodes", type=int, default=3, help="Max episodes to process per run")
    ap.add_argument("--model", default="base", help="faster-whisper model size (tiny/base/small)")
    ap.add_argument("--dry-run", action="store_true", help="List missing episodes without transcribing")
    args = ap.parse_args()

    lang = args.language.strip() or ("zh" if args.show_id in ZH_SHOWS else "en")

    idx = json.loads((POD_DIR / "index.json").read_text())
    existing_titles = set()
    for e in idx:
        if e.get("showId") == args.show_id:
            for k in ("title", "displayTitle", "englishTitle"):
                if e.get(k):
                    existing_titles.add(norm_title(e[k]))
    existing_urls = {e.get("sourceUrl", "").strip() for e in idx if e.get("sourceUrl")}
    existing_slugs = {e.get("slug", "") for e in idx}

    eps = fetch_apple_episodes(args.apple_id)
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
        slug = slugify(title, date_str, args.show_id)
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

    print(f"[{args.show_id}] lang={lang} | Apple Podcasts: {len(eps)} | Missing: {len(todo)}", flush=True)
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
        print(f"[{args.show_id}] Downloading audio for {item['slug']}...", flush=True)
        with tempfile.TemporaryDirectory() as tmpdir:
            audio_path = Path(tmpdir) / "audio.mp3"
            req = urllib.request.Request(item["audio_url"], headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as resp, open(audio_path, "wb") as f:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    f.write(chunk)
            print(f"[{args.show_id}] Transcribing {item['slug']} with faster-whisper ({args.model}, lang={lang})...", flush=True)
            raw_segs = transcribe_audio(audio_path, language=lang, model_name=args.model)
            print(f"[{args.show_id}] Transcribed {len(raw_segs)} segments for {item['slug']}.", flush=True)
            if len(raw_segs) < 5:
                print(f"[{args.show_id}] Skipping {item['slug']}: too few segments.", flush=True)
                continue
            try:
                ibp.ingest_episode(
                    raw_segs=raw_segs,
                    slug=item["slug"],
                    title=item["title"],
                    show_id=args.show_id,
                    date=item["date"],
                    source_url=item["source_url"],
                    cover=item["cover"],
                    source_label="Apple Podcasts",
                )
            except Exception as e:
                print(f"[{args.show_id}] ERROR ingesting {item['slug']}: {e}", flush=True)


if __name__ == "__main__":
    main()
