#!/usr/bin/env python3
"""Unit tests for live backfill progress snapshots and rebase-retry publishing."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backfill_progress import (  # noqa: E402
    ProgressTracker,
    empty_progress,
    ensure_progress_branch,
    format_summary,
    progress_relpath,
    publish_progress_file,
    quota_percent_from_snapshot,
    raw_progress_url,
    summarize_progress,
    write_progress_file,
)


def git(args: list[str], cwd: Path) -> str:
    result = subprocess.run(["git", *args], cwd=str(cwd), check=True, text=True, capture_output=True)
    return result.stdout.strip()


def init_repo_with_remote(root: Path) -> tuple[Path, Path]:
    remote = root / "remote.git"
    repo = root / "repo"
    subprocess.run(["git", "init", "--bare", str(remote)], check=True, capture_output=True)
    repo.mkdir()
    git(["init"], repo)
    git(["config", "user.name", "tester"], repo)
    git(["config", "user.email", "tester@example.com"], repo)
    (repo / "README.md").write_text("main\n")
    git(["add", "README.md"], repo)
    git(["commit", "-m", "init"], repo)
    git(["branch", "-M", "main"], repo)
    git(["remote", "add", "origin", str(remote)], repo)
    git(["push", "-u", "origin", "main"], repo)
    return repo, remote


class ProgressSchemaTests(unittest.TestCase):
    def test_raw_url_pattern(self):
        url = raw_progress_url("53283171619", "00")
        self.assertEqual(
            url,
            "https://raw.githubusercontent.com/Alliskyline2020/Hi-AI/backfill-progress/progress/53283171619/shard-00.json",
        )
        self.assertEqual(progress_relpath("99", "1"), "progress/99/shard-01.json")

    def test_quota_percent_uses_hottest_window(self):
        snap = {"limits": [{"percentage": 1}, {"percentage": 12.5}]}
        self.assertEqual(quota_percent_from_snapshot(snap), 12.5)

    def test_tracker_counts_success_and_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "progress.json"
            tracker = ProgressTracker(run_id="7", shard="02", columns=["odd-lots"], path=path)
            tracker.set_quota({"limits": [{"percentage": 3}]})
            tracker.set_current("odd-lots", {"guid": "g1", "title": "One"}, "missing")
            tracker.add_success("odd-lots", {"guid": "g1", "title": "One"}, "missing")
            tracker.add_failure("odd-lots", {"guid": "g2", "title": "Two"}, "missing", "no audio")
            tracker.finish("done")
            payload = json.loads(path.read_text())
            self.assertEqual(payload["episodes_done"]["count"], 1)
            self.assertEqual(payload["episodes_done"]["episodes"][0]["episode_id"], "g1")
            self.assertEqual(payload["failures"][0]["error"], "no audio")
            self.assertEqual(payload["quota_percent"], 3)
            self.assertEqual(payload["status"], "done")
            self.assertIsNone(payload["current"])

    def test_summarize_totals(self):
        rows = [
            empty_progress(run_id="7", shard="00", columns=["a"]),
            empty_progress(run_id="7", shard="01", columns=["b"]),
        ]
        rows[0]["episodes_done"] = {"count": 2, "episodes": [{}, {}]}
        rows[1]["episodes_done"] = {"count": 1, "episodes": [{}]}
        rows[1]["failures"] = [{"error": "x"}]
        summary = summarize_progress(rows)
        self.assertEqual(summary["episodes_done"], 3)
        self.assertEqual(summary["failures"], 1)
        text = format_summary(summary)
        self.assertIn("done=3", text)
        self.assertIn("failed=1", text)


class ProgressPublishTests(unittest.TestCase):
    def test_publish_refuses_main(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, _ = init_repo_with_remote(Path(tmp))
            payload = empty_progress(run_id="7", shard="00", columns=["demo"])
            with self.assertRaises(RuntimeError):
                publish_progress_file(payload, repo=repo, branch="main")

    def test_two_shards_rebase_without_clobbering(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, remote = init_repo_with_remote(Path(tmp))
            ensure_progress_branch(repo)
            first = empty_progress(run_id="42", shard="00", columns=["odd-lots"])
            first["episodes_done"] = {"count": 1, "episodes": [{"show_id": "odd-lots", "episode_id": "a", "title": "A"}]}
            second = empty_progress(run_id="42", shard="01", columns=["all-in"])
            second["episodes_done"] = {"count": 2, "episodes": [{"show_id": "all-in", "episode_id": "b", "title": "B"}]}
            publish_progress_file(first, repo=repo)
            publish_progress_file(second, repo=repo)
            first["episodes_done"] = {
                "count": 3,
                "episodes": [{"show_id": "odd-lots", "episode_id": "c", "title": "C"}],
            }
            publish_progress_file(first, repo=repo)

            clone = Path(tmp) / "check"
            subprocess.run(
                ["git", "clone", "--branch", "backfill-progress", str(remote), str(clone)],
                check=True,
                capture_output=True,
            )
            shard0 = json.loads((clone / "progress" / "42" / "shard-00.json").read_text())
            shard1 = json.loads((clone / "progress" / "42" / "shard-01.json").read_text())
            self.assertEqual(shard0["episodes_done"]["count"], 3)
            self.assertEqual(shard1["episodes_done"]["count"], 2)
            self.assertTrue((clone / "vercel.json").exists())
            vercel = json.loads((clone / "vercel.json").read_text())
            self.assertIs(vercel["git"]["deploymentEnabled"], False)
            main_log = git(["--git-dir", str(remote), "log", "--oneline", "main"], Path(tmp))
            self.assertEqual(main_log.splitlines()[-1].split(" ", 1)[1], "init")
            self.assertNotIn("progress:", main_log)

    def test_concurrent_shards_keep_both_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, remote = init_repo_with_remote(Path(tmp))
            ensure_progress_branch(repo)
            clone_a = Path(tmp) / "shard-a"
            clone_b = Path(tmp) / "shard-b"
            subprocess.run(["git", "clone", str(remote), str(clone_a)], check=True, capture_output=True)
            subprocess.run(["git", "clone", str(remote), str(clone_b)], check=True, capture_output=True)
            errors: list[str] = []

            def worker(local_repo: Path, shard: str, count: int) -> None:
                try:
                    payload = empty_progress(run_id="77", shard=shard, columns=["demo"])
                    payload["episodes_done"] = {"count": count, "episodes": []}
                    publish_progress_file(payload, repo=local_repo)
                except Exception as exc:  # noqa: BLE001
                    errors.append(str(exc))

            threads = [
                threading.Thread(target=worker, args=(clone_a, "00", 4)),
                threading.Thread(target=worker, args=(clone_b, "01", 5)),
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            self.assertEqual(errors, [])
            clone = Path(tmp) / "concurrent"
            subprocess.run(
                ["git", "clone", "--branch", "backfill-progress", str(remote), str(clone)],
                check=True,
                capture_output=True,
            )
            shard0 = json.loads((clone / "progress" / "77" / "shard-00.json").read_text())
            shard1 = json.loads((clone / "progress" / "77" / "shard-01.json").read_text())
            self.assertEqual(shard0["episodes_done"]["count"], 4)
            self.assertEqual(shard1["episodes_done"]["count"], 5)

    def test_local_reader_totals(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_progress_file(
                root / "shard-00.json",
                {
                    "run_id": "9",
                    "shard": "00",
                    "status": "running",
                    "episodes_done": {"count": 4, "episodes": []},
                    "failures": [],
                    "updated_at": "2027-01-02T00:00:00Z",
                },
            )
            write_progress_file(
                root / "shard-01.json",
                {
                    "run_id": "9",
                    "shard": "01",
                    "status": "done",
                    "episodes_done": {"count": 1, "episodes": []},
                    "failures": [{"error": "x"}],
                    "updated_at": "2027-01-02T00:01:00Z",
                },
            )
            result = subprocess.run(
                [sys.executable, str(Path(__file__).resolve().parent / "backfill-progress.py"), "--local-dir", str(root)],
                check=True,
                text=True,
                capture_output=True,
            )
            self.assertIn("done=5", result.stdout)
            self.assertIn("failed=1", result.stdout)


if __name__ == "__main__":
    unittest.main()
