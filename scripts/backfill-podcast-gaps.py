#!/usr/bin/env python3
"""Continuously backfill missing or incomplete podcast episodes for one column or all columns.

Each run discovers the live source catalog, skips episodes already in the library,
and processes a bounded batch so GitHub Actions stays inside its time budget.
A failed episode is recorded in data/podcasts/backfill-state.json and retried later
instead of blocking the rest of the column.

Usage:
  python3 scripts/backfill-podcast-gaps.py --dry-run
  python3 scripts/backfill-podcast-gaps.py --show-id odd-lots --max-episodes 2 --max-minutes 35
  python3 scripts/backfill-podcast-gaps.py --mode repair --show-id zhang-xiaojun --dry-run
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glm_endpoint import glm_stats, quota_snapshot  # noqa: E402
from podcast_gaps import (  # noqa: E402
    POD_DIR,
    ROOT,
    UA,
    audit_show,
    episode_key,
    http_get,
    in_backoff,
    inspect_local_episode,
    load_library,
    load_state,
    make_slug,
    match_local_to_remote,
    prioritize_missing,
    record_failure,
    record_success,
    save_state,
)

FETCH_PATH = ROOT / "scripts" / "fetch-daily-podcasts.py"
INGEST_PATH = ROOT / "scripts" / "ingest-bilingual-podcast.py"
LEX_PATH = ROOT / "scripts" / "ingest-lex-glm.py"
APPLE_PATH = ROOT / "scripts" / "sync-apple-podcast.py"
REBUILD_PATH = ROOT / "scripts" / "rebuild-podcast-index.py"


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse_transcript_bytes(raw: bytes, mime: str, fetch_mod) -> list[dict]:
    text = raw.decode("utf-8", "ignore")
    mime = (mime or "").lower()
    if "vtt" in mime or text.lstrip().startswith("WEBVTT"):
        return fetch_mod.parse_vtt_to_segments(text)
    if "omny" in mime:
        return fetch_mod.parse_omny_timestamps(text)
    return fetch_mod.parse_transistor_txt(text)


def official_transcript(item: dict, source: dict, fetch_mod) -> list[dict]:
    mode = source.get("transcript") or "auto"
    for transcript in item.get("transcripts") or []:
        try:
            segs = parse_transcript_bytes(
                http_get(transcript["url"], timeout=20),
                transcript.get("type") or "",
                fetch_mod,
            )
            if len(segs) >= 5:
                return segs
        except Exception as exc:  # noqa: BLE001
            print(f"    transcript url failed: {exc}", flush=True)

    link = item.get("link") or ""
    if mode == "substack_vtt" and link:
        try:
            page = http_get(link, timeout=15).decode("utf-8", "ignore")
            vtts = re.findall(r"https://[^\s\"'<>]+\.vtt", page)
            if vtts:
                segs = fetch_mod.parse_vtt_to_segments(http_get(vtts[0], timeout=15).decode("utf-8", "ignore"))
                if len(segs) >= 5:
                    return segs
        except Exception as exc:  # noqa: BLE001
            print(f"    substack vtt failed: {exc}", flush=True)

    if mode == "lex_official" and link:
        try:
            lex = load_module(LEX_PATH, "ingest_lex_glm")
            tx_url = link.rstrip("/")
            if not tx_url.endswith("-transcript"):
                tx_url = tx_url + "-transcript"
            parsed = lex.fetch_transcript({"tx_url": tx_url, "tx_slug": tx_url.rstrip("/").split("/")[-1], "yt_id": "", "person": ""})
            segs = []
            for row in parsed.get("segments") or []:
                text = (row.get("original") or row.get("text") or "").strip()
                if text:
                    segs.append({"speaker": row.get("speaker") or "", "text": text, "timestamp": row.get("timestamp") or 0})
            if len(segs) >= 5:
                return segs
        except Exception as exc:  # noqa: BLE001
            print(f"    lex official transcript failed: {exc}", flush=True)
    return []


def download_audio(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=120) as resp, open(dest, "wb") as handle:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            handle.write(chunk)


def transcribe(audio_url: str, language: str, model: str) -> list[dict]:
    apple = load_module(APPLE_PATH, "sync_apple_podcast")
    with tempfile.TemporaryDirectory() as tmp:
        audio_path = Path(tmp) / "audio.mp3"
        download_audio(audio_url, audio_path)
        return apple.transcribe_audio(audio_path, language=language, model_name=model)


def ingest_missing(show_id: str, item: dict, source: dict, language: str, model: str, fetch_mod, ingest_mod) -> str:
    date_str = item.get("date") or time.strftime("%Y-%m-%d")
    slug = make_slug(date_str, show_id, item.get("title") or "episode")
    if (POD_DIR / f"{slug}.json").exists():
        slug = f"{slug}-b"
    segs = official_transcript(item, source, fetch_mod)
    if len(segs) < 5:
        audio = item.get("audioUrl") or ""
        if not audio:
            raise RuntimeError("no official transcript and no audio URL")
        print(f"    whisper {model} lang={language}", flush=True)
        segs = transcribe(audio, language=language, model=model)
    if len(segs) < 5:
        raise RuntimeError(f"too few transcript segments ({len(segs)})")
    ingest_mod.ingest_episode(
        raw_segs=segs,
        slug=slug,
        title=item.get("title") or slug,
        show_id=show_id,
        date=date_str,
        source_url=item.get("link") or "",
        cover=item.get("cover") or "",
        source_label="Apple Podcasts" if item.get("source") == "apple" else "",
    )
    return slug


def repair_local(
    episode: dict,
    inspection: dict,
    show_id: str,
    source: dict,
    language: str,
    model: str,
    fetch_mod,
    ingest_mod,
    remote_match: dict | None,
) -> str:
    slug = episode["slug"]
    path = POD_DIR / f"{slug}.json"
    payload = json.loads(path.read_text()) if path.exists() else dict(episode)
    segs = []
    for row in payload.get("transcript") or []:
        text = (row.get("original") or row.get("text") or "").strip()
        if text:
            segs.append({"speaker": row.get("speaker") or "", "text": text, "timestamp": row.get("timestamp") or 0})
    if len(segs) < 5 and remote_match:
        segs = official_transcript(remote_match, source, fetch_mod)
        if len(segs) < 5 and remote_match.get("audioUrl"):
            segs = transcribe(remote_match["audioUrl"], language=language, model=model)
    if len(segs) < 5:
        raise RuntimeError(f"cannot repair {slug}: {', '.join(inspection.get('reasons') or [])}")
    ingest_mod.ingest_episode(
        raw_segs=segs,
        slug=slug,
        title=payload.get("englishTitle") or payload.get("title") or slug,
        show_id=show_id,
        date=payload.get("date") or episode.get("date") or "",
        guest=payload.get("guest") or "",
        source_url=payload.get("sourceUrl") or "",
        youtube_url=payload.get("youtubeUrl") or "",
        cover=payload.get("cover") or "",
        source_label=payload.get("sourceLabel") or "",
    )
    return slug


def rebuild_index() -> None:
    rebuild = load_module(REBUILD_PATH, "rebuild_podcast_index")
    rebuild.main()


def pick_shows(library: dict, requested: list[str]) -> list[str]:
    if requested:
        return requested
    sources = library["sources"]
    return [show["showId"] for show in library["shows"] if (sources.get(show["showId"]) or {}).get("kind") != "skip"]


def remote_match_for(episode: dict, report: dict, youtube_map: dict) -> dict | None:
    remote = report.get("remoteEpisodes") or []
    mapping, _, _ = match_local_to_remote([episode], remote, youtube_map)
    if 0 in mapping:
        return remote[mapping[0]]
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Backfill missing/incomplete podcast episodes")
    parser.add_argument("--show-id", action="append", default=[], help="Target one or more showIds; default is every feed column")
    parser.add_argument("--max-episodes", type=int, default=16, help="Max episodes to ingest this run")
    parser.add_argument("--max-minutes", type=float, default=90.0, help="Stop starting new episodes after N minutes")
    parser.add_argument("--model", default="base", help="faster-whisper model when audio transcription is required")
    parser.add_argument("--mode", choices=("missing", "repair", "all"), default="all")
    parser.add_argument("--dry-run", action="store_true", help="Discover and print the queue without writing")
    parser.add_argument("--language", default="", help="Override Whisper language (zh/en)")
    parser.add_argument("--state-file", default="", help="Optional backfill-state.json path for shard isolation")
    parser.add_argument("--summary-json", default="", help="Write a machine-readable run summary")
    parser.add_argument("--no-rebuild-index", action="store_true", help="Skip index rebuild; used by shard workers")
    args = parser.parse_args()

    library = load_library()
    state_path = Path(args.state_file) if args.state_file else None
    state = load_state(state_path)
    fetch_mod = load_module(FETCH_PATH, "fetch_daily_podcasts")
    ingest_mod = None if args.dry_run else load_module(INGEST_PATH, "ingest_bilingual_podcast")
    deadline = time.time() + args.max_minutes * 60
    processed = 0
    successes: list[str] = []
    quota_paused = False
    quota_reason = ""

    def persist_state() -> None:
        save_state(state, state_path)

    def quota_should_pause() -> bool:
        nonlocal quota_paused, quota_reason
        snap = quota_snapshot()
        if not snap.get("reachable"):
            print("[quota] endpoint unreachable; continuing with 429 backoff", flush=True)
            return False
        if snap.get("pause"):
            quota_paused = True
            quota_reason = str(snap.get("reason") or "TOKENS_LIMIT threshold reached")
            print(f"[quota] pause: {quota_reason}", flush=True)
            return True
        limits = snap.get("limits") or []
        if limits:
            shown = ", ".join(
                f"{row.get('percentage')}% reset {row.get('nextResetTime')}" for row in limits
            )
            print(f"[quota] {shown}", flush=True)
        return False

    if not args.dry_run and quota_should_pause():
        persist_state()
        if args.summary_json:
            Path(args.summary_json).write_text(
                json.dumps(
                    {
                        "processed": 0,
                        "successes": [],
                        "quotaPaused": True,
                        "quotaReason": quota_reason,
                        "http429": glm_stats().get("http429", 0),
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n"
            )
        print("\n[backfill] processed=0 dry_run=False quota_paused=True", flush=True)
        return

    shows = pick_shows(library, args.show_id)
    ranked = []
    reports = {}
    for show_id in shows:
        source = library["sources"].get(show_id) or {}
        if source.get("kind") == "skip":
            print(f"[{show_id}] skip: {source.get('reason')}", flush=True)
            continue
        try:
            report = audit_show(show_id, library=library)
        except Exception as exc:  # noqa: BLE001
            print(f"[{show_id}] catalog error: {exc}", flush=True)
            continue
        reports[show_id] = report
        ranked.append((0 if report.get("newerMissing") else 1, -(report.get("missingCount") or 0), show_id))
    ranked.sort()

    for _, _, show_id in ranked:
        if processed >= args.max_episodes or time.time() >= deadline:
            break
        report = reports[show_id]
        source = library["sources"].get(show_id) or {}
        language = args.language or source.get("language") or "en"
        print(
            f"\n[{show_id}] local={report['local']} remote={report.get('remote')} "
            f"missing={report.get('missingCount')} incomplete={len(report.get('incompleteLocal') or [])} "
            f"via {report.get('sourceUsed')}",
            flush=True,
        )

        queue: list[tuple[str, dict, dict | None]] = []
        if args.mode in ("missing", "all"):
            for item in prioritize_missing(report):
                key = episode_key(show_id, item)
                if in_backoff(state, key):
                    print(f"  backoff {item.get('date')} {item.get('title')}", flush=True)
                    continue
                queue.append(("missing", item, None))
        if args.mode in ("repair", "all"):
            for episode in [ep for ep in library["index"] if ep.get("showId") == show_id]:
                inspection = inspect_local_episode(episode)
                if inspection["complete"]:
                    continue
                key = f"{show_id}|repair|{episode['slug']}"
                if in_backoff(state, key):
                    print(f"  backoff repair {episode['slug']}", flush=True)
                    continue
                queue.append(("repair", episode, inspection))

        if not queue:
            print("  nothing to do", flush=True)
            continue

        for kind, payload, inspection in queue:
            if processed >= args.max_episodes or time.time() >= deadline:
                print("[backfill] budget reached; stopping cleanly.", flush=True)
                break
            if not args.dry_run and quota_should_pause():
                break
            if kind == "missing":
                print(f"  -> missing {payload.get('date')} | {payload.get('title')}", flush=True)
                if args.dry_run:
                    processed += 1
                    continue
                key = episode_key(show_id, payload)
                try:
                    slug = ingest_missing(show_id, payload, source, language, args.model, fetch_mod, ingest_mod)
                    record_success(state, key)
                    persist_state()
                    successes.append(key)
                    print(f"    saved {slug}", flush=True)
                    processed += 1
                    library = load_library()
                except Exception as exc:  # noqa: BLE001
                    record_failure(state, key, str(exc))
                    persist_state()
                    print(f"    ERROR {exc}", flush=True)
            else:
                print(f"  -> repair {payload.get('slug')} ({', '.join((inspection or {}).get('reasons') or [])})", flush=True)
                if args.dry_run:
                    processed += 1
                    continue
                key = f"{show_id}|repair|{payload['slug']}"
                try:
                    match = remote_match_for(payload, report, library.get("youtube") or {})
                    slug = repair_local(payload, inspection or {}, show_id, source, language, args.model, fetch_mod, ingest_mod, match)
                    record_success(state, key)
                    persist_state()
                    successes.append(key)
                    print(f"    repaired {slug}", flush=True)
                    processed += 1
                    library = load_library()
                except Exception as exc:  # noqa: BLE001
                    record_failure(state, key, str(exc))
                    persist_state()
                    print(f"    ERROR {exc}", flush=True)
        if quota_paused:
            break

    if not args.dry_run:
        persist_state()
        if processed and not args.no_rebuild_index:
            rebuild_index()
    if args.summary_json:
        Path(args.summary_json).write_text(
            json.dumps(
                {
                    "processed": processed,
                    "successes": successes,
                    "quotaPaused": quota_paused,
                    "quotaReason": quota_reason,
                    "http429": glm_stats().get("http429", 0),
                    "showIds": args.show_id,
                },
                ensure_ascii=False,
                indent=2,
            )
            + "\n"
        )
    print(
        f"\n[backfill] {'planned' if args.dry_run else 'processed'}={processed} "
        f"dry_run={args.dry_run} quota_paused={quota_paused} http429={glm_stats().get('http429', 0)}",
        flush=True,
    )


if __name__ == "__main__":
    main()
