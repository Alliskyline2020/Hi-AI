#!/usr/bin/env python3
"""Unit tests for GLM quota parsing, sharding, and artifact state merge."""
from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glm_endpoint import quota_pause_reason, tokens_limits  # noqa: E402


def load_hyphen_module(filename: str, name: str):
    path = Path(__file__).resolve().parent / filename
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


merge_state = load_hyphen_module("merge-podcast-backfill-artifacts.py", "merge_podcast_backfill_artifacts").merge_state
shard_shows = load_hyphen_module("plan-podcast-backfill.py", "plan_podcast_backfill").shard_shows


SAMPLE = {
    "data": {
        "level": "pro",
        "limits": [
            {"type": "TOKENS_LIMIT", "unit": 3, "number": 5, "percentage": 1, "nextResetTime": 1798819919607},
            {"type": "TIME_LIMIT", "unit": 5, "number": 1, "percentage": 0},
            {"type": "TOKENS_LIMIT", "unit": 6, "number": 1, "percentage": 96, "nextResetTime": 1799000000000},
        ],
    }
}


class QuotaTests(unittest.TestCase):
    def test_tokens_limits_ignore_mcp_window(self):
        rows = tokens_limits(SAMPLE)
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(row["type"] == "TOKENS_LIMIT" for row in rows))

    def test_pause_when_any_tokens_window_is_high(self):
        reason = quota_pause_reason(SAMPLE, threshold=95)
        self.assertIn("96.0%", reason)
        self.assertIn("nextResetTime=", reason)

    def test_no_pause_below_threshold(self):
        payload = {"data": {"limits": [{"type": "TOKENS_LIMIT", "percentage": 94.9}]}}
        self.assertEqual(quota_pause_reason(payload, threshold=95), "")


class ShardTests(unittest.TestCase):
    def test_balances_missing_counts(self):
        shards = shard_shows([(100, "a"), (90, "b"), (10, "c"), (10, "d")], 2)
        self.assertEqual(len(shards), 2)
        flat = sorted(show for shard in shards for show in shard)
        self.assertEqual(flat, ["a", "b", "c", "d"])


class MergeStateTests(unittest.TestCase):
    def test_success_clears_failure_and_newer_failure_wins(self):
        base = {"episodes": {"keep": {"attempts": 1, "lastAttemptAt": "2027-01-01T00:00:00Z"}}}
        incoming = {
            "episodes": {
                "keep": {"attempts": 2, "lastAttemptAt": "2027-01-01T01:00:00Z"},
                "done": {"attempts": 1, "lastAttemptAt": "2027-01-01T01:00:00Z"},
            }
        }
        merged = merge_state(base, incoming, ["done"])
        self.assertNotIn("done", merged["episodes"])
        self.assertEqual(merged["episodes"]["keep"]["attempts"], 2)


if __name__ == "__main__":
    unittest.main()
