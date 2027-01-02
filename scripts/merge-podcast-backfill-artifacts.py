#!/usr/bin/env python3
"""Merge per-shard podcast backfill artifacts into the working tree.

Each shard uploads episode JSON, English overlays, covers, and a shard state
file. This script copies those files, unions backfill-state.json, and rebuilds
the podcast indexes so parallel jobs never push independently.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from podcast_gaps import ROOT, load_state, save_state  # noqa: E402


def rebuild_index() -> None:
    path = Path(__file__).resolve().parent / "rebuild-podcast-index.py"
    spec = importlib.util.spec_from_file_location("rebuild_podcast_index", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.main()

POD = ROOT / "data" / "podcasts"
EN = POD / "en"
COVERS = ROOT / "public" / "covers"
CONTROL_JSON = {
    "index.json",
    "index.en.json",
    "shows.json",
    "shows.en.json",
    "sources.json",
    "backfill-state.json",
    "youtube.json",
}


def merge_state(base: dict, incoming: dict, successes: list[str]) -> dict:
    episodes = base.setdefault("episodes", {})
    for key in successes:
        episodes.pop(key, None)
    for key, row in (incoming.get("episodes") or {}).items():
        if key in successes:
            continue
        current = episodes.get(key) or {}
        incoming_at = str(row.get("lastAttemptAt") or "")
        current_at = str(current.get("lastAttemptAt") or "")
        if not current or incoming_at >= current_at:
            episodes[key] = row
    return base


def copy_tree_files(src: Path, dest: Path, pattern: str) -> int:
    copied = 0
    if not src.exists():
        return 0
    dest.mkdir(parents=True, exist_ok=True)
    for path in src.glob(pattern):
        if not path.is_file() or path.name in CONTROL_JSON:
            continue
        shutil.copy2(path, dest / path.name)
        copied += 1
    return copied


def main() -> None:
    parser = argparse.ArgumentParser(description="Merge podcast backfill shard artifacts")
    parser.add_argument("--artifacts", required=True, help="Directory containing shard artifact folders")
    parser.add_argument("--github-output", default="", help="Write processed/quotaPaused outputs for chaining")
    args = parser.parse_args()
    root = Path(args.artifacts)
    state = load_state()
    copied = 0
    successes: list[str] = []
    summaries = []
    shard_states: list[dict] = []

    for shard_dir in sorted(p for p in root.iterdir() if p.is_dir()):
        copied += copy_tree_files(shard_dir / "data" / "podcasts", POD, "*.json")
        copied += copy_tree_files(shard_dir / "data" / "podcasts" / "en", EN, "*.json")
        copied += copy_tree_files(shard_dir / "public" / "covers", COVERS, "*")
        summary_path = shard_dir / "summary.json"
        if summary_path.exists():
            summary = json.loads(summary_path.read_text())
            summaries.append(summary)
            successes.extend(list(summary.get("successes") or []))
        state_path = shard_dir / "backfill-state.json"
        if state_path.exists():
            shard_states.append(json.loads(state_path.read_text()))

    for incoming in shard_states:
        merge_state(state, incoming, successes)

    save_state(state)
    rebuild_index()
    processed = sum(int(row.get("processed") or 0) for row in summaries)
    retries = sum(int(row.get("http429") or 0) for row in summaries)
    paused = any(row.get("quotaPaused") for row in summaries)
    print(
        f"[merge] shards={len(summaries)} copied={copied} processed={processed} "
        f"http429={retries} quotaPaused={paused}",
        flush=True,
    )
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as handle:
            handle.write(f"processed={processed}\n")
            handle.write(f"quota_paused={'true' if paused else 'false'}\n")
            handle.write(f"http429={retries}\n")
            handle.write(f"shards={len(summaries)}\n")



if __name__ == "__main__":
    main()
