#!/usr/bin/env python3
"""Plan parallel podcast-gap backfill shards for GitHub Actions.

Prints a JSON matrix of up to --shards column groups, balanced by missing count.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from podcast_gaps import audit_show, load_library  # noqa: E402


def feed_show_ids(library: dict, requested: list[str]) -> list[str]:
    if requested:
        return requested
    sources = library["sources"]
    return [
        show["showId"]
        for show in library["shows"]
        if (sources.get(show["showId"]) or {}).get("kind") != "skip"
    ]


def shard_shows(weighted: list[tuple[int, str]], shard_count: int) -> list[list[str]]:
    shard_count = max(1, min(shard_count, max(1, len(weighted))))
    buckets: list[list[str]] = [[] for _ in range(shard_count)]
    loads = [0] * shard_count
    for weight, show_id in sorted(weighted, key=lambda row: (-row[0], row[1])):
        idx = min(range(shard_count), key=lambda i: (loads[i], i))
        buckets[idx].append(show_id)
        loads[idx] += max(1, weight)
    return [bucket for bucket in buckets if bucket]


def main() -> None:
    parser = argparse.ArgumentParser(description="Plan parallel podcast backfill shards")
    parser.add_argument("--show-id", action="append", default=[])
    parser.add_argument("--shards", type=int, default=5)
    parser.add_argument("--github-output", default="")
    args = parser.parse_args()

    library = load_library()
    weighted: list[tuple[int, str]] = []
    for show_id in feed_show_ids(library, args.show_id):
        source = library["sources"].get(show_id) or {}
        if not source or source.get("kind") == "skip":
            if not source:
                print(f"[{show_id}] skip: no source configured", flush=True)
            continue
        missing = 1
        try:
            report = audit_show(show_id, library=library)
            missing = int(report.get("missingCount") or 0) + len(report.get("incompleteLocal") or [])
        except Exception as exc:  # noqa: BLE001
            print(f"[{show_id}] catalog error: {exc}", flush=True)
            missing = 1
        if missing <= 0 and not args.show_id:
            print(f"[{show_id}] nothing missing", flush=True)
            continue
        weighted.append((missing, show_id))

    shards = shard_shows(weighted, args.shards if not args.show_id else 1)
    matrix = {
        "include": [
            {"shard": f"{idx:02d}", "show_ids": ",".join(show_ids)}
            for idx, show_ids in enumerate(shards)
        ]
    }
    payload = json.dumps(matrix, ensure_ascii=False)
    print(payload, flush=True)
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as handle:
            handle.write(f"matrix={payload}\n")
            handle.write(f"shards={len(shards)}\n")


if __name__ == "__main__":
    main()
