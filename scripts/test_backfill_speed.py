#!/usr/bin/env python3
"""Unit tests for backfill pipelining, budgets, checkpoints, and retry-only sleeps."""
from __future__ import annotations

import importlib.util
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glm_endpoint import retry_sleep_seconds  # noqa: E402


def load_hyphen_module(filename: str, name: str):
    path = Path(__file__).resolve().parent / filename
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


backfill = load_hyphen_module("backfill-podcast-gaps.py", "backfill_podcast_gaps")


class BudgetTests(unittest.TestCase):
    def test_zero_max_episodes_is_unlimited(self):
        self.assertFalse(backfill.episode_budget_reached(500, 0, None))

    def test_positive_max_episodes_stops(self):
        self.assertTrue(backfill.episode_budget_reached(16, 16, None))
        self.assertFalse(backfill.episode_budget_reached(15, 16, None))

    def test_deadline_stops_new_work(self):
        self.assertTrue(backfill.episode_budget_reached(1, 0, time.time() - 1))
        self.assertFalse(backfill.episode_budget_reached(1, 0, time.time() + 30))


class PipelineTests(unittest.TestCase):
    def test_lookahead_prepares_next_before_current_is_consumed(self):
        started = []
        finished_prepare = []
        release_first_ingest = threading.Event()
        second_prepare_started = threading.Event()

        def prepare(item: str) -> str:
            started.append(item)
            if item == "b":
                second_prepare_started.set()
            time.sleep(0.05)
            finished_prepare.append(item)
            return item.upper()

        seen = []
        for item, prepared, error in backfill.iter_prepared_with_lookahead(["a", "b", "c"], prepare):
            self.assertIsNone(error)
            if item == "a":
                self.assertTrue(second_prepare_started.wait(1.0), "next episode should prepare during current ingest")
                release_first_ingest.set()
            seen.append((item, prepared))
        self.assertEqual(seen, [("a", "A"), ("b", "B"), ("c", "C")])
        self.assertEqual(started, ["a", "b", "c"])

    def test_prepare_errors_do_not_stop_later_items(self):
        def prepare(item: str) -> str:
            if item == "bad":
                raise RuntimeError("no audio")
            return item

        rows = list(backfill.iter_prepared_with_lookahead(["bad", "ok"], prepare))
        self.assertEqual(rows[0][0], "bad")
        self.assertIsNone(rows[0][1])
        self.assertIsInstance(rows[0][2], RuntimeError)
        self.assertEqual(rows[1], ("ok", "ok", None))

    def test_prefetch_stops_when_budget_says_so(self):
        started = []

        def prepare(item: int) -> int:
            started.append(item)
            return item

        rows = list(
            backfill.iter_prepared_with_lookahead(
                [1, 2, 3],
                prepare,
                should_prefetch=lambda next_index: next_index < 1,
            )
        )
        self.assertEqual([row[0] for row in rows], [1])
        self.assertEqual(started, [1])


class CheckpointTests(unittest.TestCase):
    def test_checkpoint_copies_episode_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pod = root / "data" / "podcasts"
            en = pod / "en"
            covers = root / "public" / "covers"
            artifacts = root / "shard-out"
            pod.mkdir(parents=True)
            en.mkdir(parents=True)
            covers.mkdir(parents=True)
            slug = "2027-01-02-demo"
            (pod / f"{slug}.json").write_text("{}\n")
            (en / f"{slug}.json").write_text("{}\n")
            (covers / f"pod-{slug}.jpg").write_bytes(b"jpeg")
            state = root / "backfill-state.json"
            summary = root / "summary.json"
            state.write_text("{}\n")
            summary.write_text("{}\n")
            with patch.object(backfill, "POD_DIR", pod), patch.object(backfill, "EN_DIR", en), patch.object(
                backfill, "COVER_DIR", covers
            ):
                backfill.checkpoint_episode(slug, artifacts, state, summary)
            self.assertTrue((artifacts / "data" / "podcasts" / f"{slug}.json").exists())
            self.assertTrue((artifacts / "data" / "podcasts" / "en" / f"{slug}.json").exists())
            self.assertTrue((artifacts / "public" / "covers" / f"pod-{slug}.jpg").exists())
            self.assertTrue((artifacts / "backfill-state.json").exists())
            self.assertTrue((artifacts / "summary.json").exists())


class RetrySleepTests(unittest.TestCase):
    def test_backoff_grows_and_stays_bounded(self):
        first = retry_sleep_seconds(0, rate_limited=True)
        later = retry_sleep_seconds(4, rate_limited=True)
        self.assertGreaterEqual(first, 7.0)
        self.assertLessEqual(later, 95.0)
        transient = retry_sleep_seconds(0, rate_limited=False)
        self.assertGreaterEqual(transient, 3.5)
        self.assertLessEqual(transient, 5.5)


class AuditSleepTests(unittest.TestCase):
    def test_audit_all_source_has_no_fixed_pause(self):
        source = (Path(__file__).resolve().parent / "podcast_gaps.py").read_text()
        self.assertNotIn("time.sleep(0.08)", source)


if __name__ == "__main__":
    unittest.main()
