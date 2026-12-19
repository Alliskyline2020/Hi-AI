#!/usr/bin/env python3
"""
Ingest a YouTube interview/podcast episode into the bilingual-first pipeline.

1. Uses `yt-dlp` to extract metadata (title, upload_date, channel, thumbnail).
2. Ensures `show_id` exists in `data/podcasts/shows.json` (creates it if new).
3. Tries official/auto subtitles first; if unavailable, downloads audio and
   transcribes with `faster-whisper` (CPU int8).
4. Runs `scripts/ingest-bilingual-podcast.py` to emit ZH + EN digests, bilingual
   transcript, cover art, and index/show updates.

Usage:
  python3 scripts/ingest-youtube.py \
    --url "https://www.youtube.com/watch?v=YpaX8qJJwGc" \
    --show-id kedaibiao-lizheng \
    --show-name "课代表立正" \
    --host "课代表立正（孙煜征）"
"""

from __future__ import annotations

import argparse
import hashlib
import html as htmllib
import importlib.util
import json
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"


def slugify(text: str, date_str: str, show_id: str) -> str:
    ascii_part = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    ascii_part = re.sub(r"[^a-z0-9]+", "-", ascii_part).strip("-")[:36].rstrip("-")
    if not ascii_part:
        ascii_part = hashlib.sha1((text or "").encode("utf-8")).hexdigest()[:10]
    prefix = show_id[:14].rstrip("-")
    return f"{date_str}-{prefix}-{ascii_part}"


def ensure_show(show_id: str, show_name: str, host: str, shelf: str, blurb: str) -> None:
    shows_path = POD_DIR / "shows.json"
    shows = json.loads(shows_path.read_text())
    if any(s["showId"] == show_id for s in shows):
        return
    shows.append({
        "showId": show_id,
        "name": show_name or show_id,
        "host": host,
        "publisher": show_name or show_id,
        "shelf": shelf,
        "blurb": blurb or f"{show_name} 的深度访谈与科技/AI 创业对谈。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": [],
    })
    shows_path.write_text(json.dumps(shows, ensure_ascii=False, indent=2) + "\n")
    print(f"[yt] Created new show '{show_id}' ({show_name}) in shows.json", flush=True)


def clock_to_seconds(clock: str) -> int:
    parts = [float(x) for x in clock.replace(",", ".").split(":")]
    if len(parts) == 3:
        return int(parts[0] * 3600 + parts[1] * 60 + parts[2])
    if len(parts) == 2:
        return int(parts[0] * 60 + parts[1])
    return 0


def parse_vtt(vtt_text: str) -> list[dict]:
    cues: list[dict] = []
    lines = vtt_text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if re.match(r"(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->\s*(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}", line):
            ts = clock_to_seconds(line.split("-->")[0].strip())
            i += 1
            txt_lines = []
            while i < len(lines) and lines[i].strip():
                txt_lines.append(lines[i].strip())
                i += 1
            clean = re.sub(r"<[^>]+>", "", " ".join(txt_lines))
            clean = re.sub(r"\s+", " ", htmllib.unescape(clean)).strip()
            if clean and (not cues or cues[-1]["text"] != clean):
                cues.append({"text": clean, "timestamp": ts})
        i += 1
    merged: list[dict] = []
    for cue in cues:
        if merged and len(merged[-1]["text"]) < 260 and (cue["timestamp"] - merged[-1]["timestamp"]) < 35:
            merged[-1]["text"] = f"{merged[-1]['text']} {cue['text']}".strip()
        else:
            merged.append(dict(cue))
    return merged


def transcribe_audio(audio_path: Path, language: str, model_name: str = "base") -> list[dict]:
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=4)
    kw = {"vad_filter": True, "beam_size": 1, "condition_on_previous_text": False}
    if language:
        kw["language"] = language
    segments_iter, info = model.transcribe(str(audio_path), **kw)
    detected_lang = language or getattr(info, "language", "zh")
    sep = "，" if detected_lang == "zh" else " "
    raw_segs: list[dict] = []
    for seg in segments_iter:
        txt = (seg.text or "").strip()
        if not txt:
            continue
        ts = int(seg.start)
        limit = 260 if detected_lang == "zh" else 380
        if raw_segs and len(raw_segs[-1]["text"]) < limit and (ts - raw_segs[-1]["timestamp"]) < 35:
            if detected_lang == "zh" and raw_segs[-1]["text"][-1] in "。！？，、":
                raw_segs[-1]["text"] = f"{raw_segs[-1]['text']}{txt}"
            else:
                raw_segs[-1]["text"] = f"{raw_segs[-1]['text']}{sep}{txt}"
        else:
            raw_segs.append({"text": txt, "timestamp": ts})
    return raw_segs


def run_ytdlp(args_list: list[str], cookies_file: str) -> subprocess.CompletedProcess:
    base = ["yt-dlp", "--js-runtimes", "deno", "--js-runtimes", "node", "--remote-components", "ejs:github"]
    attempts: list[list[str]] = []
    if cookies_file:
        attempts.append([*base, "--cookies", cookies_file, *args_list])
    # Public non-web clients often succeed on public videos when cookies are absent or rotated
    attempts.append([*base, "--extractor-args", "youtube:player_client=android_vr,ios,tv", *args_list])
    attempts.append([*base, *args_list])

    last_res = None
    for idx, cmd in enumerate(attempts):
        res = subprocess.run(cmd, text=True, capture_output=True)
        if res.returncode == 0:
            return res
        last_res = res
        err = (res.stderr or "")[-400:]
        print(f"[yt-dlp attempt {idx+1}/{len(attempts)} failed]: {err}", flush=True)
    raise subprocess.CalledProcessError(last_res.returncode, last_res.args, output=last_res.stdout, stderr=last_res.stderr)


def main():
    ap = argparse.ArgumentParser(description="Ingest a YouTube episode into Hi-AI")
    ap.add_argument("--url", required=True, help="YouTube video URL")
    ap.add_argument("--show-id", required=True, help="Target showId")
    ap.add_argument("--show-name", default="", help="Display name if creating new show")
    ap.add_argument("--host", default="", help="Host name if creating new show")
    ap.add_argument("--shelf", default="科技媒体与长访谈", help="Shelf if creating new show")
    ap.add_argument("--blurb", default="", help="Blurb if creating new show")
    ap.add_argument("--language", default="", help="Optional Whisper language (zh/en)")
    ap.add_argument("--model", default="base", help="faster-whisper model (tiny/base/small)")
    ap.add_argument("--cookies", default="", help="Optional path to Netscape cookies.txt")
    args = ap.parse_args()

    import os
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        cookies_file = args.cookies
        if not cookies_file and os.environ.get("YOUTUBE_COOKIES", "").strip():
            cp = tmp / "cookies.txt"
            cp.write_text(os.environ["YOUTUBE_COOKIES"], encoding="utf-8")
            cookies_file = str(cp)

        meta_res = run_ytdlp(["--dump-single-json", "--no-playlist", args.url], cookies_file)
        meta = json.loads(meta_res.stdout)
        title = (meta.get("title") or "").strip()
        channel = (meta.get("channel") or meta.get("uploader") or "").strip()
        raw_date = meta.get("upload_date") or ""
        date_str = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}" if len(raw_date) == 8 else "2026-12-19"
        thumb = meta.get("thumbnail") or ""
        yt_url = meta.get("webpage_url") or args.url
        slug = slugify(title, date_str, args.show_id)
        print(f"[yt] {slug} | date={date_str} | channel={channel} | title={title}", flush=True)

        ensure_show(
            args.show_id,
            args.show_name or channel,
            args.host or channel,
            args.shelf,
            args.blurb,
        )

        # Prefer manual subtitles if present; otherwise transcribe audio with faster-whisper
        raw_segs: list[dict] = []
        manual_subs = meta.get("subtitles") or {}
        if manual_subs:
            try:
                run_ytdlp(
                    [
                        "--write-subs",
                        "--sub-langs",
                        "zh.*,en.*",
                        "--convert-subs",
                        "vtt",
                        "--skip-download",
                        "-o",
                        str(tmp / "sub.%(ext)s"),
                        args.url,
                    ],
                    cookies_file,
                )
            except Exception:
                pass
            vtts = sorted(tmp.glob("*.vtt"))
            if vtts:
                raw_segs = parse_vtt(vtts[0].read_text(encoding="utf-8", errors="ignore"))
                print(f"[yt] Parsed {len(raw_segs)} segments from manual subtitles.", flush=True)

        if len(raw_segs) < 5:
            print(f"[yt] Downloading audio for faster-whisper ({args.model})...", flush=True)
            run_ytdlp(
                [
                    "-f",
                    "bestaudio/best",
                    "-x",
                    "--audio-format",
                    "mp3",
                    "-o",
                    str(tmp / "audio.%(ext)s"),
                    args.url,
                ],
                cookies_file,
            )
            audio_file = next(tmp.glob("audio.*"))
            raw_segs = transcribe_audio(audio_file, language=args.language, model_name=args.model)
            print(f"[yt] Transcribed {len(raw_segs)} segments via faster-whisper.", flush=True)

        bi_path = ROOT / "scripts" / "ingest-bilingual-podcast.py"
        spec = importlib.util.spec_from_file_location("ibp", bi_path)
        ibp = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ibp)

        ibp.ingest_episode(
            raw_segs=raw_segs,
            slug=slug,
            title=title,
            show_id=args.show_id,
            date=date_str,
            source_url=yt_url,
            youtube_url=yt_url,
            cover=thumb,
            source_label="YouTube",
        )


if __name__ == "__main__":
    main()
