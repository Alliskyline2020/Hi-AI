#!/usr/bin/env python3
"""Print Coding Plan token-quota status and exit 0 even when a pause is needed."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glm_endpoint import quota_snapshot  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Check GLM Coding Plan token quota")
    parser.add_argument("--github-output", default="")
    args = parser.parse_args()
    snap = quota_snapshot()
    print(json.dumps(snap, ensure_ascii=False), flush=True)
    if not snap["reachable"]:
        print("[quota] endpoint unreachable; continuing with 429 backoff", flush=True)
    elif snap["pause"]:
        print(f"[quota] pause: {snap['reason']}", flush=True)
    else:
        print("[quota] below pause threshold", flush=True)
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as handle:
            handle.write(f"pause={'true' if snap['pause'] else 'false'}\n")
            handle.write(f"reachable={'true' if snap['reachable'] else 'false'}\n")


if __name__ == "__main__":
    main()
