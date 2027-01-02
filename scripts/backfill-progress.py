#!/usr/bin/env python3
"""Print live Podcast Gap Backfill totals from the backfill-progress branch.

Progress files are public:
  https://raw.githubusercontent.com/Alliskyline2020/Hi-AI/backfill-progress/progress/<run_id>/shard-<NN>.json

Usage:
  python3 scripts/backfill-progress.py --run-id 53283171619
  python3 scripts/backfill-progress.py --ensure-branch
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backfill_progress import (  # noqa: E402
    DEFAULT_REPO,
    PROGRESS_BRANCH,
    ensure_progress_branch,
    format_summary,
    load_progress_file,
    raw_progress_url,
    summarize_progress,
)
from podcast_gaps import ROOT  # noqa: E402


def fetch_json(url: str, timeout: int = 20) -> dict | None:
    req = urllib.request.Request(
        f"{url}?t={int(time.time())}",
        headers={"User-Agent": "Hi-AI-backfill-progress", "Accept": "application/json", "Cache-Control": "no-cache"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise


def load_remote_rows(run_id: str, repo: str, branch: str, shards: int) -> list[dict]:
    rows = []
    for idx in range(shards):
        url = raw_progress_url(run_id, f"{idx:02d}", repo=repo, branch=branch)
        payload = fetch_json(url)
        if payload:
            rows.append(payload)
    return rows


def load_local_rows(directory: Path) -> list[dict]:
    rows = []
    for path in sorted(directory.glob("shard-*.json")):
        rows.append(load_progress_file(path))
    if not rows:
        single = directory / "progress.json"
        if single.exists():
            rows.append(load_progress_file(single))
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Read live podcast backfill progress")
    parser.add_argument("--run-id", default="", help="GitHub Actions run id")
    parser.add_argument("--repo", default=DEFAULT_REPO)
    parser.add_argument("--branch", default=PROGRESS_BRANCH)
    parser.add_argument("--shards", type=int, default=5, help="How many shard files to try (00..N-1)")
    parser.add_argument("--local-dir", default="", help="Read shard JSON files from a local directory")
    parser.add_argument("--ensure-branch", action="store_true", help="Create the progress branch if missing")
    parser.add_argument("--json", action="store_true", help="Print the aggregated summary as JSON")
    args = parser.parse_args()

    if args.ensure_branch:
        ensure_progress_branch(ROOT, branch=args.branch)
        print(f"[progress] branch {args.branch} is ready", flush=True)
        if not args.run_id and not args.local_dir:
            return

    if args.local_dir:
        rows = load_local_rows(Path(args.local_dir))
    else:
        if not args.run_id:
            raise SystemExit("--run-id is required unless --local-dir or --ensure-branch is used")
        rows = load_remote_rows(args.run_id, args.repo, args.branch, args.shards)

    if not rows:
        raise SystemExit("no progress files found")
    summary = summarize_progress(rows)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(format_summary(summary), end="")
        if not args.local_dir and args.run_id:
            print("files:")
            for idx in range(args.shards):
                print(f"  {raw_progress_url(args.run_id, f'{idx:02d}', repo=args.repo, branch=args.branch)}")


if __name__ == "__main__":
    main()
