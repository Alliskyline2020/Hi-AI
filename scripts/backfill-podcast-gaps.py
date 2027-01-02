#!/usr/bin/env python3
"""Continuously backfill missing or incomplete podcast episodes for one column or all columns.

Each run discovers the live source catalog, skips episodes already in the library,
and processes until the episode/time/quota budget is exhausted. A failed episode
is recorded in data/podcasts/backfill-state.json and retried later instead of
blocking the rest of the column.

Within a shard, transcript download / Whisper of episode N+1 overlaps GLM work
on episode N. In-flight GLM calls stay at LLM_CONCURRENCY (1 in GitHub Actions).

Usage:
  python3 scripts/backfill-podcast-gaps.py --dry-run
  python3 scripts/backfill-podcast-gaps.py --show-id odd-lots --max-episodes 2 --max-minutes 35
  python3 scripts/backfill-podcast-gaps.py --mode repair --show-id zhang-xiaojun --dry-run
"""
from __future__ import annotations

import argparse
import concurrent.futures
import importlib.util
import json
import re
import shutil
import signal
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backfill_progress import PROGRESS_BRANCH, ProgressTracker  # noqa: E402
from glm_endpoint import glm_stats, quota_snapshot, retry_sleep_seconds  # noqa: E402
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
EN_DIR = POD_DIR / "en"
COVER_DIR = ROOT / "public" / "covers"

_STOP = threading.Event()
_SLUG_LOCK = threading.Lock()
_MODULE_LOCK = threading.Lock()
_MODULES: dict[str, object] = {}


def load_module(path: Path, name: str):
    with _MODULE_LOCK:
        cached = _MODULES.get(name)
        if cached is not None:
            return cached
        spec = importlib.util.spec_from_file_location(name, path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load {path}")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _MODULES[name] = module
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


def download_audio(url: str, dest: Path, retries: int = 4) -> None:
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as resp, open(dest, "wb") as handle:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    handle.write(chunk)
            return
        except Exception as exc:  # noqa: BLE001
            last = exc
            if attempt == retries - 1:
                break
            wait = retry_sleep_seconds(attempt, rate_limited=False)
            print(f"    audio download retry {attempt + 1}/{retries}: {exc}; backing off {wait:.1f}s", flush=True)
            time.sleep(wait)
    raise RuntimeError(f"audio download failed after {retries} tries: {url} ({last})")


def transcribe(audio_url: str, language: str, model: str) -> list[dict]:
    apple = load_module(APPLE_PATH, "sync_apple_podcast")
    with tempfile.TemporaryDirectory() as tmp:
        audio_path = Path(tmp) / "audio.mp3"
        download_audio(audio_url, audio_path)
        return apple.transcribe_audio(audio_path, language=language, model_name=model)


def allocate_slug(date_str: str, show_id: str, title: str, reserved: set[str]) -> str:
    base = make_slug(date_str, show_id, title or "episode")
    with _SLUG_LOCK:
        slug = base
        suffix = 2
        while (POD_DIR / f"{slug}.json").exists() or slug in reserved:
            slug = f"{base}-b" if suffix == 2 else f"{base}-b{suffix}"
            suffix += 1
        reserved.add(slug)
        return slug


def prepare_missing(
    show_id: str,
    item: dict,
    source: dict,
    language: str,
    model: str,
    fetch_mod,
    reserved: set[str],
) -> dict:
    date_str = item.get("date") or time.strftime("%Y-%m-%d")
    slug = allocate_slug(date_str, show_id, item.get("title") or "episode", reserved)
    segs = official_transcript(item, source, fetch_mod)
    if len(segs) < 5:
        audio = item.get("audioUrl") or ""
        if not audio:
            raise RuntimeError("no official transcript and no audio URL")
        print(f"    whisper {model} lang={language}", flush=True)
        segs = transcribe(audio, language=language, model=model)
    if len(segs) < 5:
        raise RuntimeError(f"too few transcript segments ({len(segs)})")
    return {
        "slug": slug,
        "segs": segs,
        "ingest": {
            "raw_segs": segs,
            "slug": slug,
            "title": item.get("title") or slug,
            "show_id": show_id,
            "date": date_str,
            "source_url": item.get("link") or "",
            "cover": item.get("cover") or "",
            "source_label": "Apple Podcasts" if item.get("source") == "apple" else "",
        },
    }


def prepare_repair(
    episode: dict,
    inspection: dict,
    show_id: str,
    source: dict,
    language: str,
    model: str,
    fetch_mod,
    remote_match: dict | None,
    reserved: set[str],
) -> dict:
    slug = episode["slug"]
    with _SLUG_LOCK:
        reserved.add(slug)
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
            print(f"    whisper {model} lang={language}", flush=True)
            segs = transcribe(remote_match["audioUrl"], language=language, model=model)
    if len(segs) < 5:
        raise RuntimeError(f"cannot repair {slug}: {', '.join(inspection.get('reasons') or [])}")
    return {
        "slug": slug,
        "segs": segs,
        "ingest": {
            "raw_segs": segs,
            "slug": slug,
            "title": payload.get("englishTitle") or payload.get("title") or slug,
            "show_id": show_id,
            "date": payload.get("date") or episode.get("date") or "",
            "guest": payload.get("guest") or "",
            "source_url": payload.get("sourceUrl") or "",
            "youtube_url": payload.get("youtubeUrl") or "",
            "cover": payload.get("cover") or "",
            "source_label": payload.get("sourceLabel") or "",
        },
    }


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


def episode_budget_reached(processed: int, max_episodes: int, deadline: float | None) -> bool:
    if max_episodes > 0 and processed >= max_episodes:
        return True
    if deadline is not None and time.time() >= deadline:
        return True
    return bool(_STOP.is_set())


def same_resolved_path(src: Path, dest: Path) -> bool:
    """True when src and dest point at the same filesystem path.

    Path.resolve() does not require the destination to exist, so a missing
    dest still compares cleanly against an existing source.
    """
    try:
        return src.resolve() == dest.resolve()
    except OSError:
        return False


def copy_if_exists(src: Path, dest: Path) -> None:
    if not src.exists() or not src.is_file():
        return
    if same_resolved_path(src, dest):
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        shutil.copy2(src, dest)
    except shutil.SameFileError:
        return


def checkpoint_episode(slug: str, artifact_dir: Path | None, state_path: Path | None, summary_path: Path | None) -> None:
    """Copy finished episode files into the shard artifact directory immediately."""
    if artifact_dir is None:
        return
    copy_if_exists(POD_DIR / f"{slug}.json", artifact_dir / "data" / "podcasts" / f"{slug}.json")
    copy_if_exists(EN_DIR / f"{slug}.json", artifact_dir / "data" / "podcasts" / "en" / f"{slug}.json")
    copy_if_exists(COVER_DIR / f"pod-{slug}.jpg", artifact_dir / "public" / "covers" / f"pod-{slug}.jpg")
    if state_path and state_path.exists():
        copy_if_exists(state_path, artifact_dir / "backfill-state.json")
    if summary_path and summary_path.exists():
        copy_if_exists(summary_path, artifact_dir / "summary.json")


def write_summary(path: str, payload: dict) -> None:
    if not path:
        return
    Path(path).write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def iter_prepared_with_lookahead(items: list, prepare_fn, should_prefetch=None):
    """Yield (item, prepared_or_exc) while preparing the next item in the background.

    `prepare_fn` must not call the GLM API. Lookahead is 1 so a shard never runs
    two Whisper jobs at once, and GLM stays on the caller thread.
    """
    if not items:
        return
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(prepare_fn, items[0])
        for index, item in enumerate(items):
            try:
                prepared = future.result()
                error = None
            except Exception as exc:  # noqa: BLE001
                prepared = None
                error = exc
            next_index = index + 1
            can_prefetch = next_index < len(items) and (should_prefetch is None or should_prefetch(next_index))
            future = pool.submit(prepare_fn, items[next_index]) if can_prefetch else None
            yield item, prepared, error
            if future is None and next_index < len(items):
                # Budget ended; remaining items are left for a later run.
                break


def install_stop_handlers() -> None:
    def _handle(signum, _frame) -> None:
        print(f"[backfill] received signal {signum}; finishing the current episode then stopping.", flush=True)
        _STOP.set()

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, _handle)
        except Exception:
            pass


def main() -> None:
    parser = argparse.ArgumentParser(description="Backfill missing/incomplete podcast episodes")
    parser.add_argument("--show-id", action="append", default=[], help="Target one or more showIds; default is every feed column")
    parser.add_argument("--max-episodes", type=int, default=0, help="Max episodes to ingest this run (0 = unlimited within --max-minutes)")
    parser.add_argument("--max-minutes", type=float, default=90.0, help="Stop starting new episodes after N minutes (0 = no time cap)")
    parser.add_argument("--model", default="base", help="faster-whisper model when audio transcription is required")
    parser.add_argument("--mode", choices=("missing", "repair", "all"), default="all")
    parser.add_argument("--dry-run", action="store_true", help="Discover and print the queue without writing")
    parser.add_argument("--language", default="", help="Override Whisper language (zh/en)")
    parser.add_argument("--state-file", default="", help="Optional backfill-state.json path for shard isolation")
    parser.add_argument("--summary-json", default="", help="Write a machine-readable run summary")
    parser.add_argument("--artifact-dir", default="", help="Copy finished episode files here after each success")
    parser.add_argument("--no-rebuild-index", action="store_true", help="Skip index rebuild; used by shard workers")
    parser.add_argument("--no-pipeline", action="store_true", help="Disable lookahead transcription (debug)")
    parser.add_argument("--progress-file", default="", help="Write a live shard progress JSON snapshot")
    parser.add_argument("--progress-publish", action="store_true", help="Push progress JSON to the backfill-progress branch")
    parser.add_argument("--run-id", default="", help="GitHub Actions run id for live progress")
    parser.add_argument("--shard", default="", help="Shard id for live progress, e.g. 00")
    parser.add_argument("--progress-branch", default=PROGRESS_BRANCH, help="Non-deploy branch for live progress")
    args = parser.parse_args()

    install_stop_handlers()
    library = load_library()
    state_path = Path(args.state_file) if args.state_file else None
    artifact_dir = Path(args.artifact_dir) if args.artifact_dir else None
    summary_path = Path(args.summary_json) if args.summary_json else None
    if artifact_dir is not None:
        artifact_dir.mkdir(parents=True, exist_ok=True)
    state = load_state(state_path)
    fetch_mod = load_module(FETCH_PATH, "fetch_daily_podcasts")
    ingest_mod = None if args.dry_run else load_module(INGEST_PATH, "ingest_bilingual_podcast")
    deadline = None if args.max_minutes <= 0 else time.time() + args.max_minutes * 60
    processed = 0
    successes: list[str] = []
    quota_paused = False
    quota_reason = ""
    reserved_slugs: set[str] = set()
    progress_path = Path(args.progress_file) if args.progress_file else None
    tracker = None
    if progress_path is not None or args.progress_publish:
        tracker = ProgressTracker(
            run_id=args.run_id or "local",
            shard=args.shard or "00",
            columns=list(args.show_id),
            path=progress_path,
            publish=bool(args.progress_publish) and not args.dry_run,
            repo=ROOT,
            branch=args.progress_branch,
        )
        tracker.flush()

    def persist_state() -> None:
        save_state(state, state_path)
        if artifact_dir is not None and state_path and state_path.exists():
            copy_if_exists(state_path, artifact_dir / "backfill-state.json")

    def summary_payload() -> dict:
        return {
            "processed": processed,
            "successes": successes,
            "quotaPaused": quota_paused,
            "quotaReason": quota_reason,
            "http429": glm_stats().get("http429", 0),
            "showIds": args.show_id,
        }

    def persist_summary() -> None:
        write_summary(args.summary_json, summary_payload())
        if artifact_dir is not None and summary_path and summary_path.exists():
            copy_if_exists(summary_path, artifact_dir / "summary.json")

    def quota_should_pause() -> bool:
        nonlocal quota_paused, quota_reason
        snap = quota_snapshot()
        if not snap.get("reachable"):
            print("[quota] endpoint unreachable; continuing with 429 backoff", flush=True)
            return False
        if tracker is not None:
            tracker.set_quota(snap)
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
        persist_summary()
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

    work: list[dict] = []
    for _, _, show_id in ranked:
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
            work.append(
                {
                    "kind": kind,
                    "payload": payload,
                    "inspection": inspection,
                    "show_id": show_id,
                    "source": source,
                    "language": language,
                    "report": report,
                }
            )

    def prepare_item(job: dict) -> dict:
        kind = job["kind"]
        payload = job["payload"]
        show_id = job["show_id"]
        if kind == "missing":
            print(f"  -> prepare missing {payload.get('date')} | {payload.get('title')}", flush=True)
            return prepare_missing(
                show_id,
                payload,
                job["source"],
                job["language"],
                args.model,
                fetch_mod,
                reserved_slugs,
            )
        print(
            f"  -> prepare repair {payload.get('slug')} ({', '.join((job.get('inspection') or {}).get('reasons') or [])})",
            flush=True,
        )
        match = remote_match_for(payload, job["report"], library.get("youtube") or {})
        return prepare_repair(
            payload,
            job.get("inspection") or {},
            show_id,
            job["source"],
            job["language"],
            args.model,
            fetch_mod,
            match,
            reserved_slugs,
        )

    def job_key(job: dict) -> str:
        if job["kind"] == "missing":
            return episode_key(job["show_id"], job["payload"])
        return f"{job['show_id']}|repair|{job['payload']['slug']}"

    if args.dry_run:
        for job in work:
            if episode_budget_reached(processed, args.max_episodes, deadline):
                print("[backfill] budget reached; stopping cleanly.", flush=True)
                break
            payload = job["payload"]
            if job["kind"] == "missing":
                print(f"  -> missing {payload.get('date')} | {payload.get('title')}", flush=True)
            else:
                print(
                    f"  -> repair {payload.get('slug')} ({', '.join((job.get('inspection') or {}).get('reasons') or [])})",
                    flush=True,
                )
            processed += 1
    else:
        def should_prefetch(next_index: int) -> bool:
            # processed is completed count; the in-flight episode is not counted yet.
            upcoming = processed + 1
            if args.max_episodes > 0 and upcoming >= args.max_episodes:
                return False
            if deadline is not None and time.time() >= deadline:
                return False
            if _STOP.is_set() or quota_paused:
                return False
            return next_index < len(work)

        if args.no_pipeline:
            prepared_iter = ((job, None, None) for job in work)
        else:
            prepared_iter = iter_prepared_with_lookahead(work, prepare_item, should_prefetch)

        try:
            for job, prepared, prepare_error in prepared_iter:
                if episode_budget_reached(processed, args.max_episodes, deadline):
                    print("[backfill] budget reached; stopping cleanly.", flush=True)
                    break
                if quota_should_pause():
                    break
                key = job_key(job)
                payload = job["payload"]
                if job["kind"] == "missing":
                    print(f"  -> missing {payload.get('date')} | {payload.get('title')}", flush=True)
                else:
                    print(
                        f"  -> repair {payload.get('slug')} ({', '.join((job.get('inspection') or {}).get('reasons') or [])})",
                        flush=True,
                    )
                if tracker is not None:
                    tracker.set_current(job["show_id"], payload, job["kind"])
                ingested = False
                try:
                    if args.no_pipeline:
                        prepared = prepare_item(job)
                        prepare_error = None
                    if prepare_error is not None:
                        raise prepare_error
                    if not prepared:
                        raise RuntimeError("prepare returned no transcript")
                    ingest_mod.ingest_episode(**prepared["ingest"])
                    ingested = True
                    record_success(state, key)
                    successes.append(key)
                    processed += 1
                except Exception as exc:  # noqa: BLE001
                    if ingested:
                        print(f"    checkpoint warning after save: {exc}", flush=True)
                    else:
                        record_failure(state, key, str(exc))
                        try:
                            persist_state()
                            persist_summary()
                        except Exception as persist_exc:  # noqa: BLE001
                            print(f"    persist warning: {persist_exc}", flush=True)
                        if tracker is not None:
                            tracker.add_failure(job["show_id"], payload, job["kind"], str(exc))
                        print(f"    ERROR {exc}", flush=True)
                        continue
                try:
                    persist_state()
                    persist_summary()
                    checkpoint_episode(prepared["slug"], artifact_dir, state_path, summary_path)
                except Exception as exc:  # noqa: BLE001
                    # The episode is already in the library. Keep success counts
                    # and rewrite summary.json so merge can chain the next run.
                    print(f"    checkpoint warning: {exc}", flush=True)
                    try:
                        persist_summary()
                    except Exception as persist_exc:  # noqa: BLE001
                        print(f"    persist warning: {persist_exc}", flush=True)
                if tracker is not None:
                    tracker.add_success(job["show_id"], payload, job["kind"])
                verb = "saved" if job["kind"] == "missing" else "repaired"
                print(f"    {verb} {prepared['slug']}", flush=True)
        finally:
            close = getattr(prepared_iter, "close", None)
            if callable(close):
                close()
        if episode_budget_reached(processed, args.max_episodes, deadline) and not quota_paused:
            print("[backfill] budget reached; stopping cleanly.", flush=True)

    if not args.dry_run:
        try:
            persist_state()
        except Exception as exc:  # noqa: BLE001
            print(f"[backfill] persist warning: {exc}", flush=True)
        if processed and not args.no_rebuild_index:
            rebuild_index()
    try:
        persist_summary()
    except Exception as exc:  # noqa: BLE001
        print(f"[backfill] persist warning: {exc}", flush=True)
    if tracker is not None:
        tracker.finish("quota_paused" if quota_paused else "done")
    print(
        f"\n[backfill] {'planned' if args.dry_run else 'processed'}={processed} "
        f"dry_run={args.dry_run} quota_paused={quota_paused} http429={glm_stats().get('http429', 0)}",
        flush=True,
    )


if __name__ == "__main__":
    main()
