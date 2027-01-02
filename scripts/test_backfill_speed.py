#!/usr/bin/env python3
"""Unit tests for backfill pipelining, budgets, checkpoints, and retry-only sleeps."""
from __future__ import annotations

import importlib.util
import json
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

    def test_copy_if_exists_same_resolved_path_is_noop(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "backfill-state.json"
            path.write_text('{"episodes":{}}\n')
            backfill.copy_if_exists(path, path)
            self.assertEqual(path.read_text(), '{"episodes":{}}\n')
            missing_dest = Path(tmp) / "missing" / "summary.json"
            self.assertFalse(missing_dest.exists())
            self.assertFalse(backfill.same_resolved_path(path, missing_dest))
            backfill.copy_if_exists(path, missing_dest)
            self.assertEqual(missing_dest.read_text(), '{"episodes":{}}\n')
            backfill.copy_if_exists(Path(tmp) / "does-not-exist.json", missing_dest)
            self.assertEqual(missing_dest.read_text(), '{"episodes":{}}\n')

    def test_checkpoint_allows_state_and_summary_inside_artifact_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pod = root / "data" / "podcasts"
            en = pod / "en"
            covers = root / "public" / "covers"
            artifacts = root / "shard-out"
            pod.mkdir(parents=True)
            en.mkdir(parents=True)
            covers.mkdir(parents=True)
            artifacts.mkdir(parents=True)
            slug = "2027-01-02-demo"
            (pod / f"{slug}.json").write_text("{}\n")
            (en / f"{slug}.json").write_text("{}\n")
            (covers / f"pod-{slug}.jpg").write_bytes(b"jpeg")
            state = artifacts / "backfill-state.json"
            summary = artifacts / "summary.json"
            state.write_text("{}\n")
            summary.write_text("{}\n")
            with patch.object(backfill, "POD_DIR", pod), patch.object(backfill, "EN_DIR", en), patch.object(
                backfill, "COVER_DIR", covers
            ):
                backfill.checkpoint_episode(slug, artifacts, state, summary)
            self.assertTrue((artifacts / "data" / "podcasts" / f"{slug}.json").exists())
            self.assertEqual(state.read_text(), "{}\n")
            self.assertEqual(summary.read_text(), "{}\n")


class ShardArtifactMainTests(unittest.TestCase):
    def test_state_and_summary_inside_artifact_dir_count_processed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pod = root / "data" / "podcasts"
            en = pod / "en"
            covers = root / "public" / "covers"
            artifacts = root / "shard-out"
            pod.mkdir(parents=True)
            en.mkdir(parents=True)
            covers.mkdir(parents=True)
            artifacts.mkdir(parents=True)
            state_path = artifacts / "backfill-state.json"
            summary_path = artifacts / "summary.json"
            state_path.write_text(json.dumps({"episodes": {}, "updatedAt": ""}) + "\n")

            items = [
                {"date": "2027-01-02", "title": "Episode One", "guid": "guid-one", "link": "https://example.com/1"},
                {"date": "2027-01-01", "title": "Episode Two", "guid": "guid-two", "link": "https://example.com/2"},
            ]

            def fake_library():
                return {
                    "index": [],
                    "shows": [{"showId": "demo"}],
                    "sources": {"demo": {"kind": "rss", "language": "en"}},
                    "youtube": {},
                }

            def fake_audit(show_id, library=None, remote=None, source_used=""):
                return {
                    "showId": show_id,
                    "local": 0,
                    "remote": 2,
                    "missingCount": 2,
                    "incompleteLocal": [],
                    "sourceUsed": "rss",
                    "newerMissing": items,
                    "windowMissing": [],
                    "historicalMissing": [],
                    "remoteEpisodes": items,
                }

            def fake_prepare(show_id, item, source, language, model, fetch_mod, reserved):
                slug = f"demo-{item['guid']}"
                reserved.add(slug)
                return {
                    "slug": slug,
                    "segs": [{"text": "hello"}] * 5,
                    "ingest": {"slug": slug, "title": item["title"], "show_id": show_id, "date": item["date"]},
                }

            class FakeIngest:
                def ingest_episode(self, **kwargs):
                    slug = kwargs["slug"]
                    (pod / f"{slug}.json").write_text("{}\n")
                    (en / f"{slug}.json").write_text("{}\n")
                    (covers / f"pod-{slug}.jpg").write_bytes(b"jpeg")

            def fake_load_module(path, name):
                if name == "ingest_bilingual_podcast":
                    return FakeIngest()
                return object()

            argv = [
                "backfill-podcast-gaps.py",
                "--show-id",
                "demo",
                "--mode",
                "missing",
                "--max-episodes",
                "2",
                "--max-minutes",
                "5",
                "--no-pipeline",
                "--no-rebuild-index",
                "--state-file",
                str(state_path),
                "--summary-json",
                str(summary_path),
                "--artifact-dir",
                str(artifacts),
                "--progress-file",
                str(artifacts / "progress.json"),
                "--run-id",
                "42",
                "--shard",
                "00",
            ]
            with patch.object(sys, "argv", argv), patch.object(backfill, "POD_DIR", pod), patch.object(
                backfill, "EN_DIR", en
            ), patch.object(backfill, "COVER_DIR", covers), patch.object(
                backfill, "load_library", fake_library
            ), patch.object(backfill, "audit_show", fake_audit), patch.object(
                backfill, "prepare_missing", fake_prepare
            ), patch.object(backfill, "load_module", fake_load_module), patch.object(
                backfill, "quota_snapshot", return_value={"reachable": True, "pause": False, "reason": "", "limits": []}
            ):
                backfill.main()

            self.assertTrue(summary_path.exists(), "summary.json must be present in the shard artifact dir")
            summary = json.loads(summary_path.read_text())
            self.assertEqual(summary["processed"], 2)
            self.assertEqual(summary["successes"], ["demo|guid-one", "demo|guid-two"])
            state = json.loads(state_path.read_text())
            self.assertEqual(state.get("episodes") or {}, {})
            self.assertTrue((artifacts / "data" / "podcasts" / "demo-guid-one.json").exists())
            self.assertTrue((artifacts / "data" / "podcasts" / "demo-guid-two.json").exists())
            progress = json.loads((artifacts / "progress.json").read_text())
            self.assertEqual(progress["run_id"], "42")
            self.assertEqual(progress["episodes_done"]["count"], 2)
            self.assertEqual(progress["status"], "done")

    def test_checkpoint_error_after_ingest_does_not_mark_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pod = root / "data" / "podcasts"
            en = pod / "en"
            covers = root / "public" / "covers"
            artifacts = root / "shard-out"
            pod.mkdir(parents=True)
            en.mkdir(parents=True)
            covers.mkdir(parents=True)
            artifacts.mkdir(parents=True)
            state_path = artifacts / "backfill-state.json"
            summary_path = artifacts / "summary.json"
            state_path.write_text(json.dumps({"episodes": {}, "updatedAt": ""}) + "\n")
            item = {"date": "2027-01-02", "title": "Episode One", "guid": "guid-one", "link": "https://example.com/1"}

            def fake_library():
                return {
                    "index": [],
                    "shows": [{"showId": "demo"}],
                    "sources": {"demo": {"kind": "rss", "language": "en"}},
                    "youtube": {},
                }

            def fake_audit(show_id, library=None, remote=None, source_used=""):
                return {
                    "showId": show_id,
                    "local": 0,
                    "remote": 1,
                    "missingCount": 1,
                    "incompleteLocal": [],
                    "sourceUsed": "rss",
                    "newerMissing": [item],
                    "windowMissing": [],
                    "historicalMissing": [],
                    "remoteEpisodes": [item],
                }

            def fake_prepare(show_id, payload, source, language, model, fetch_mod, reserved):
                slug = "demo-guid-one"
                reserved.add(slug)
                return {
                    "slug": slug,
                    "segs": [{"text": "hello"}] * 5,
                    "ingest": {"slug": slug, "title": payload["title"], "show_id": show_id, "date": payload["date"]},
                }

            class FakeIngest:
                def ingest_episode(self, **kwargs):
                    slug = kwargs["slug"]
                    (pod / f"{slug}.json").write_text("{}\n")
                    (en / f"{slug}.json").write_text("{}\n")

            def fake_load_module(path, name):
                if name == "ingest_bilingual_podcast":
                    return FakeIngest()
                return object()

            def boom(*_args, **_kwargs):
                raise OSError("artifact copy failed")

            argv = [
                "backfill-podcast-gaps.py",
                "--show-id",
                "demo",
                "--mode",
                "missing",
                "--max-episodes",
                "1",
                "--max-minutes",
                "5",
                "--no-pipeline",
                "--no-rebuild-index",
                "--state-file",
                str(state_path),
                "--summary-json",
                str(summary_path),
                "--artifact-dir",
                str(artifacts),
            ]
            with patch.object(sys, "argv", argv), patch.object(backfill, "POD_DIR", pod), patch.object(
                backfill, "EN_DIR", en
            ), patch.object(backfill, "COVER_DIR", covers), patch.object(
                backfill, "load_library", fake_library
            ), patch.object(backfill, "audit_show", fake_audit), patch.object(
                backfill, "prepare_missing", fake_prepare
            ), patch.object(backfill, "load_module", fake_load_module), patch.object(
                backfill, "quota_snapshot", return_value={"reachable": True, "pause": False, "reason": "", "limits": []}
            ), patch.object(backfill, "checkpoint_episode", boom):
                backfill.main()

            summary = json.loads(summary_path.read_text())
            self.assertEqual(summary["processed"], 1)
            self.assertEqual(summary["successes"], ["demo|guid-one"])
            state = json.loads(state_path.read_text())
            self.assertNotIn("demo|guid-one", state.get("episodes") or {})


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
