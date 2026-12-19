#!/usr/bin/env python3
"""
Sequential multi-show Apple Podcasts backfill runner.

Runs `sync-apple-podcast.py` across a curated list of shows in a single
process/job so there are no concurrent GLM 429 collisions or git rebase
conflicts, respecting a wall-clock time budget (`--max-minutes`).

Usage:
  python3 scripts/sync-batch.py [--per-show 2] [--max-minutes 45] [--shows gui-gu-101,42-zhangjing]
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

DEFAULT_SHOWS: list[tuple[str, str]] = [
    ("gui-gu-101", "1498541229"),
    ("42-zhangjing", "1700299886"),
    ("20vc", "958230465"),
    ("crossing", "1729552193"),
    ("all-in", "1502871393"),
    ("hard-fork", "1528594034"),
    ("dwarkesh", "1516093381"),
    ("training-data", "1750736528"),
    ("invest-like-the-best", "1154105909"),
    ("bg2pod", "1727278168"),
    ("cheeky-pint", "1821055332"),
    ("david-senra", "1836497887"),
    ("sources-alex-heath", "1840154537"),
    ("pragmatic-engineer", "1769051199"),
    ("lennys-podcast", "1627920305"),
    ("tai-xian-zhi-huo", "1839281356"),
    ("ai-lian-jin-shu", "1671502201"),
    ("chuangjian-buildup", "1763973129"),
]


def main():
    ap = argparse.ArgumentParser(description="Sequential multi-show podcast backfill")
    ap.add_argument("--per-show", type=int, default=2, help="Episodes to ingest per show")
    ap.add_argument("--max-minutes", type=float, default=45.0, help="Stop starting new shows after N minutes")
    ap.add_argument("--model", default="base", help="faster-whisper model (tiny/base/small)")
    ap.add_argument("--shows", default="", help="Optional comma-separated showIds to run")
    args = ap.parse_args()

    wanted = {s.strip() for s in args.shows.split(",") if s.strip()} if args.shows else None
    queue = [pair for pair in DEFAULT_SHOWS if wanted is None or pair[0] in wanted]

    deadline = time.time() + args.max_minutes * 60.0
    for sid, aid in queue:
        if time.time() >= deadline:
            print(f"[batch] Time budget ({args.max_minutes}m) reached; stopping cleanly.", flush=True)
            break
        print(f"\n[batch] === Syncing {sid} (apple_id={aid}, max={args.per_show}) ===", flush=True)
        cmd = [
            sys.executable,
            "-u",
            str(ROOT / "scripts" / "sync-apple-podcast.py"),
            "--show-id",
            sid,
            "--apple-id",
            aid,
            "--max-episodes",
            str(args.per_show),
            "--model",
            args.model,
        ]
        subprocess.run(cmd, cwd=str(ROOT), check=False)


if __name__ == "__main__":
    main()
