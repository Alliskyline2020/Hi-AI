#!/usr/bin/env python3
"""Audit missing and incomplete podcast episodes against each column's source catalog.

Usage:
  python3 scripts/audit-podcast-gaps.py
  python3 scripts/audit-podcast-gaps.py --show-id odd-lots --json /tmp/odd-lots-gaps.json
  python3 scripts/audit-podcast-gaps.py --offline
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from podcast_gaps import audit_all, inspect_local_episode, load_library  # noqa: E402


def offline_report(library: dict, show_ids: list[str] | None) -> list[dict]:
    shows = library["shows"]
    wanted = show_ids or [show["showId"] for show in shows]
    reports = []
    for show_id in wanted:
        local = [ep for ep in library["index"] if ep.get("showId") == show_id]
        inspections = [inspect_local_episode(ep) for ep in local]
        dates = [ep.get("date") for ep in local if ep.get("date")]
        reports.append(
            {
                "showId": show_id,
                "local": len(local),
                "latestLocal": max(dates) if dates else "",
                "oldestLocal": min(dates) if dates else "",
                "incompleteLocal": [row for row in inspections if not row["complete"]],
                "warningLocal": [row for row in inspections if row["warnings"]],
                "skipped": True,
                "reason": "offline: source catalog not fetched",
                "missing": [],
                "missingCount": 0,
            }
        )
    return reports


def print_report(reports: list[dict]) -> None:
    print(
        f"{'show':28} {'local':>5} {'remote':>6} {'match':>5} {'miss':>5} "
        f"{'new':>4} {'win':>4} {'inc':>4}  latest -> newest"
    )
    total_local = total_remote = total_missing = total_incomplete = 0
    for row in reports:
        sid = row["showId"]
        incomplete = len(row.get("incompleteLocal") or [])
        total_local += row.get("local") or 0
        total_incomplete += incomplete
        if row.get("error"):
            print(f"{sid:28} {row.get('local', 0):5d}  ERROR {row['error']}")
            continue
        if row.get("skipped"):
            print(f"{sid:28} {row.get('local', 0):5d}   skip  {row.get('reason', '')}")
            continue
        remote = row.get("remote") or 0
        missing = row.get("missingCount") or 0
        total_remote += remote
        total_missing += missing
        print(
            f"{sid:28} {row.get('local', 0):5d} {remote:6d} {row.get('matched', 0):5d} {missing:5d} "
            f"{len(row.get('newerMissing') or []):4d} {len(row.get('windowMissing') or []):4d} {incomplete:4d}  "
            f"{row.get('latestLocal', '')} -> {row.get('newestRemote', '')}"
        )
        if row.get("note"):
            print(f"    note: {row['note']}")
    print(
        f"\nTOTAL local={total_local} remote={total_remote} missing={total_missing} "
        f"incompleteLocal={total_incomplete}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit podcast catalog gaps")
    parser.add_argument("--show-id", action="append", default=[], help="Limit to one or more showIds")
    parser.add_argument("--json", dest="json_path", default="", help="Write the full report JSON")
    parser.add_argument("--offline", action="store_true", help="Only inspect stored episode completeness")
    args = parser.parse_args()

    library = load_library()
    show_ids = args.show_id or None
    reports = offline_report(library, show_ids) if args.offline else audit_all(show_ids, library)
    print_report(reports)
    if args.json_path:
        slim = []
        for row in reports:
            item = dict(row)
            item.pop("remoteEpisodes", None)
            slim.append(item)
        Path(args.json_path).write_text(json.dumps(slim, ensure_ascii=False, indent=2) + "\n")
        print(f"wrote {args.json_path}")


if __name__ == "__main__":
    main()
