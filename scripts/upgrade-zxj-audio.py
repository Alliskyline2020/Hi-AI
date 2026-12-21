#!/usr/bin/env python3
"""Upgrade backfilled 张小珺 episodes to full digests via the old audio pipeline.

Per episode:
  1. download the official audio (xiaoyuzhoufm dts link from the iTunes API)
  2. ffmpeg -> 16 kHz mono WAV
  3. Apple AFM 3 SpeechAnalyzer (podcast-digester bridge) -> transcript
  4. convert to the ingest format ({text, timestamp}) and run
     scripts/ingest-bilingual-podcast.py on the SAME slug, so the existing
     catalog entry is upgraded in place (full transcript + gold template).

Checkpointed: episodes whose data/podcasts/<slug>.json has a non-empty
transcript are skipped, so the script is resumable.

Env:
  GLM_API_KEY   required by ingest-bilingual-podcast.py
  ZXJ_BRIDGE    path to speech_analyzer_bridge (default: ../podcast-digester)
  ZXJ_WORK      work dir for audio (default: .sync/zxj-audio)

Usage:
  python3 scripts/upgrade-zxj-audio.py [--dry-run] [--limit N] [--slug SUBSTR]
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
WORK = Path(os.environ.get("ZXJ_WORK", ROOT / ".sync" / "zxj-audio"))
BRIDGE = Path(os.environ.get("ZXJ_BRIDGE", Path.home() / "Desktop" / "agent" / "podcast-digester" / "backend" / "app" / "speech_analyzer_bridge"))
ITUNES_URL = "https://itunes.apple.com/lookup?id=1634356920&entity=podcastEpisode&limit=200"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
NUM_RE = re.compile(r"^(\d{1,3})\s*[.、．]\s*")


def fetch_remote() -> dict:
    """episodeUrl by (number|normalized title) from the iTunes API."""
    data = json.loads(urllib.request.urlopen(urllib.request.Request(ITUNES_URL, headers={"User-Agent": UA}), timeout=30).read().decode())
    out: dict = {"bynum": {}, "bytail": {}}
    for r in data["results"]:
        if r.get("wrapperType") != "podcastEpisode" or not r.get("episodeUrl"):
            continue
        title = (r.get("trackName") or "").strip()
        m2 = re.match(r"^(\d{1,3})\s+(?=\d{1,3}\s*[.、．])", title)
        if m2:
            title = title[m2.end():]
        m = NUM_RE.match(title)
        if m:
            out["bynum"].setdefault(int(m.group(1)), r)
            out.setdefault(("num", int(m.group(1))), r)
        out["bytail"].setdefault(int(r.get("trackId") or 0) % 100000, r)
        out.setdefault(("title", re.sub(r"\s+", "", title)), r)
    return out


SLUG_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-(?:(\d{3})|x(\d{5}))-")


def match(entry: dict, remote: dict):
    """Match by slug (date + number / trackid tail); fall back to title."""
    m = SLUG_RE.match(entry["slug"])
    if m:
        date, num, tail = m.group(1), m.group(2), m.group(3)
        if num and int(num) in remote.get("bynum", {}):
            return remote["bynum"][int(num)]
        if tail and int(tail) in remote.get("bytail", {}):
            return remote["bytail"][int(tail)]
    m2 = NUM_RE.match(entry["title"].strip())
    if m2:
        hit = remote.get(("num", int(m2.group(1))))
        if hit:
            return hit
    return remote.get(("title", re.sub(r"\s+", "", entry["title"])))


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def upgrade(entry: dict, audio: dict, asr_only: bool = False) -> tuple[bool, str]:
    slug = entry["slug"]
    d = WORK / slug
    d.mkdir(parents=True, exist_ok=True)
    wav = d / "audio.wav"
    raw = d / "asr-raw.json"
    asr = d / "asr.json"

    if not wav.exists() or wav.stat().st_size < 100_000:
        mp3 = d / "audio.src"
        req = urllib.request.Request(audio["episodeUrl"], headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=600) as resp, open(mp3, "wb") as f:
            while chunk := resp.read(1 << 20):
                f.write(chunk)
        conv = run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(mp3), "-ar", "16000", "-ac", "1", str(wav)])
        if conv.returncode != 0 or not wav.exists():
            return False, f"ffmpeg failed: {conv.stderr[-200:]}"
        mp3.unlink()

    if not raw.exists():
        t0 = time.time()
        proc = run([str(BRIDGE), str(wav), "zh-CN"], timeout=7200)
        dt = time.time() - t0
        if proc.returncode != 0:
            return False, f"bridge failed: {proc.stderr[-200:]}"
        raw.write_text(proc.stdout)
        print(f"    ASR ok in {dt:.0f}s", flush=True)

    data = json.loads(raw.read_text())
    segs = data if isinstance(data, list) else data.get("segments") or data.get("transcript") or []
    items = [{"text": s["text"].strip(),
              "timestamp": int(s.get("start_ms", s.get("start", 0)) / 1000)}
             for s in segs if (s.get("text") or "").strip()]
    if not items:
        return False, "empty transcript"
    asr.write_text(json.dumps({"transcript": items}, ensure_ascii=False))

    if asr_only:
        return True, f"asr-only: {len(items)} segments cached"
    cmd = [sys.executable, str(ROOT / "scripts" / "ingest-bilingual-podcast.py"),
           "--input", str(asr), "--slug", slug, "--title", entry["title"],
           "--show-id", "zhang-xiaojun", "--date", entry["date"],
           "--guest", entry.get("guest", ""),
           "--cover", str(ROOT / "public" / entry["cover"].lstrip("/"))]
    proc = run(cmd, cwd=ROOT, timeout=3600)
    tail = (proc.stdout + proc.stderr).strip().splitlines()
    print("    " + " | ".join(tail[-2:]), flush=True)
    if proc.returncode != 0:
        return False, "ingest failed: " + " | ".join(tail[-3:])
    for junk in (wav,):
        junk.unlink(missing_ok=True)
    return True, "upgraded"


def main() -> None:
    dry = "--dry-run" in sys.argv
    asr_only = "--asr-only" in sys.argv
    limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else None
    substr = sys.argv[sys.argv.index("--slug") + 1] if "--slug" in sys.argv else None
    date_from = sys.argv[sys.argv.index("--from") + 1] if "--from" in sys.argv else ""
    date_to = sys.argv[sys.argv.index("--to") + 1] if "--to" in sys.argv else ""
    slugs_file = sys.argv[sys.argv.index("--slugs-file") + 1] if "--slugs-file" in sys.argv else ""

    index = json.loads((POD_DIR / "index.json").read_text())

    def already_done(slug: str) -> bool:
        """The index never carries transcript/sections; read the episode file."""
        f = POD_DIR / f"{slug}.json"
        if not f.exists():
            return False
        try:
            ep = json.loads(f.read_text())
        except Exception:
            return False
        return bool(ep.get("transcript"))

    targets = [e for e in index
               if e.get("showId") == "zhang-xiaojun" and not already_done(e["slug"])
               and (not substr or substr in e["slug"])
               and (not date_from or e["date"] >= date_from)
               and (not date_to or e["date"] <= date_to)]
    if slugs_file:
        wanted = [ln.strip() for ln in Path(slugs_file).read_text().splitlines() if ln.strip()]
        by_slug = {e["slug"]: e for e in index}
        targets = [by_slug[s] for s in wanted if s in by_slug and not already_done(s)]
    targets.sort(key=lambda e: e["date"])
    if limit:
        targets = targets[:limit]
    print(f"episodes to upgrade: {len(targets)}")

    remote = fetch_remote()
    ok = fail = 0
    for i, entry in enumerate(targets):
        audio = match(entry, remote)
        print(f"[{i + 1}/{len(targets)}] {entry['date']} {entry['title'][:44]}", flush=True)
        if not audio:
            print("    SKIP: no audio url on iTunes"); fail += 1; continue
        if dry:
            print(f"    would download {audio['episodeUrl'][:60]}"); continue
        good, msg = upgrade(entry, audio, asr_only)
        print(f"    -> {msg}", flush=True)
        ok, fail = ok + good, fail + (not good)
    print(f"finished: ok={ok} fail={fail}")


if __name__ == "__main__":
    main()
