#!/usr/bin/env python3
"""Live podcast-backfill progress files on the non-deploy branch backfill-progress.

Shard workers write a tiny JSON snapshot after each episode and push it with
rebase-retry. The live site and main branch are never updated from this path.
"""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROGRESS_BRANCH = "backfill-progress"
PROTECTED_BRANCHES = {"main", "master"}
DEFAULT_REPO = "Alliskyline2020/Hi-AI"
RAW_BASE = "https://raw.githubusercontent.com"
PROGRESS_VERCEL_JSON = {
    "git": {
        "deploymentEnabled": False,
    }
}
PROGRESS_README = (
    "# Backfill progress\n\n"
    "Live Podcast Gap Backfill shard snapshots. This branch is not deployed.\n"
    "Path: `progress/<run_id>/shard-<NN>.json`\n"
)


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def shard_filename(shard: str) -> str:
    text = str(shard).strip()
    if text.isdigit():
        text = f"{int(text):02d}"
    return f"shard-{text}.json"


def progress_relpath(run_id: str, shard: str) -> str:
    return f"progress/{run_id}/{shard_filename(shard)}"


def raw_progress_url(run_id: str, shard: str, repo: str = DEFAULT_REPO, branch: str = PROGRESS_BRANCH) -> str:
    return f"{RAW_BASE}/{repo}/{branch}/{progress_relpath(run_id, shard)}"


def quota_percent_from_snapshot(snap: dict[str, Any] | None) -> float | None:
    hottest: float | None = None
    for row in (snap or {}).get("limits") or []:
        try:
            pct = float(row.get("percentage") or 0)
        except (TypeError, ValueError):
            continue
        if hottest is None or pct > hottest:
            hottest = pct
    return hottest


def episode_ref(show_id: str, payload: dict[str, Any], kind: str) -> dict[str, str]:
    if kind == "repair":
        episode_id = str(payload.get("slug") or "")
        title = str(payload.get("englishTitle") or payload.get("displayTitle") or payload.get("title") or episode_id)
    else:
        episode_id = str(payload.get("guid") or payload.get("link") or f"{payload.get('date')}|{payload.get('title')}")
        title = str(payload.get("title") or episode_id)
    return {"show_id": show_id, "episode_id": episode_id, "title": title}


def empty_progress(
    *,
    run_id: str,
    shard: str,
    columns: list[str],
    started_at: str | None = None,
) -> dict[str, Any]:
    now = started_at or utc_now()
    return {
        "run_id": str(run_id),
        "shard": str(shard),
        "columns": list(columns),
        "started_at": now,
        "updated_at": now,
        "status": "running",
        "episodes_done": {"count": 0, "episodes": []},
        "failures": [],
        "current": None,
        "quota_percent": None,
    }


def write_progress_file(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def load_progress_file(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text())


def summarize_progress(rows: list[dict[str, Any]]) -> dict[str, Any]:
    done = 0
    failed = 0
    shards = []
    for row in rows:
        done_count = int(((row.get("episodes_done") or {}).get("count")) or 0)
        fail_count = len(row.get("failures") or [])
        done += done_count
        failed += fail_count
        shards.append(
            {
                "shard": row.get("shard"),
                "status": row.get("status"),
                "done": done_count,
                "failed": fail_count,
                "current": row.get("current"),
                "quota_percent": row.get("quota_percent"),
                "updated_at": row.get("updated_at"),
                "columns": row.get("columns") or [],
            }
        )
    return {
        "run_id": rows[0].get("run_id") if rows else "",
        "shards": shards,
        "episodes_done": done,
        "failures": failed,
        "shard_count": len(rows),
    }


def format_summary(summary: dict[str, Any]) -> str:
    lines = [
        f"run {summary.get('run_id') or '?'}  shards={summary.get('shard_count') or 0}  "
        f"done={summary.get('episodes_done') or 0}  failed={summary.get('failures') or 0}"
    ]
    for row in summary.get("shards") or []:
        current = row.get("current") or {}
        current_txt = ""
        if current:
            current_txt = f"  current={current.get('show_id')}|{current.get('title')}"
        quota = row.get("quota_percent")
        quota_txt = f"  quota={quota}%" if quota is not None else ""
        lines.append(
            f"  shard {row.get('shard')}  {row.get('status') or '?'}  "
            f"done={row.get('done')}  failed={row.get('failed')}  "
            f"updated={row.get('updated_at')}{quota_txt}{current_txt}"
        )
    return "\n".join(lines) + "\n"


def append_step_summary(payload: dict[str, Any], path: str | None = None) -> None:
    dest = path or os.environ.get("GITHUB_STEP_SUMMARY") or ""
    if not dest:
        return
    done = payload.get("episodes_done") or {}
    current = payload.get("current") or {}
    lines = [
        f"## Shard {payload.get('shard')} progress",
        "",
        f"- run: `{payload.get('run_id')}`",
        f"- status: `{payload.get('status')}`",
        f"- episodes done: **{done.get('count') or 0}**",
        f"- failures: **{len(payload.get('failures') or [])}**",
        f"- quota: {payload.get('quota_percent')}%",
        f"- updated: {payload.get('updated_at')}",
    ]
    if current:
        lines.append(f"- current: {current.get('show_id')} | {current.get('title')}")
    lines.append("")
    with open(dest, "a", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")


def _git(args: list[str], cwd: Path, check: bool = True) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        check=check,
        text=True,
        capture_output=True,
        env=env,
    )


def _assert_safe_branch(branch: str) -> None:
    if branch in PROTECTED_BRANCHES or branch.endswith("/main"):
        raise RuntimeError(f"refusing to publish backfill progress to protected branch {branch}")


def _git_identity(cwd: Path) -> None:
    _git(["config", "user.name", "github-actions[bot]"], cwd)
    _git(["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], cwd)


def remote_branch_exists(repo: Path, branch: str, remote: str = "origin") -> bool:
    result = _git(["ls-remote", "--heads", remote, branch], repo, check=False)
    return result.returncode == 0 and bool(result.stdout.strip())


def ensure_progress_branch(
    repo: Path,
    *,
    branch: str = PROGRESS_BRANCH,
    remote: str = "origin",
) -> None:
    """Create the orphan progress branch if it does not exist. Never touches main."""
    _assert_safe_branch(branch)
    if remote_branch_exists(repo, branch, remote):
        return
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        (work / "README.md").write_text(PROGRESS_README)
        (work / "vercel.json").write_text(json.dumps(PROGRESS_VERCEL_JSON, indent=2) + "\n")
        (work / "progress").mkdir()
        (work / "progress" / ".gitkeep").write_text("")
        index = Path(tmp) / "index"
        env = os.environ.copy()
        env["GIT_INDEX_FILE"] = str(index)
        env.setdefault("GIT_TERMINAL_PROMPT", "0")

        def git_index(args: list[str]) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["git", *args],
                cwd=str(repo),
                check=True,
                text=True,
                capture_output=True,
                env=env,
            )

        git_index(["--work-tree", str(work), "add", "README.md", "vercel.json", "progress/.gitkeep"])
        tree = git_index(["write-tree"]).stdout.strip()
        commit = _git(
            [
                "-c",
                "user.name=github-actions[bot]",
                "-c",
                "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                "commit-tree",
                tree,
                "-m",
                "init backfill progress branch",
            ],
            repo,
        ).stdout.strip()
        pushed = _git(["push", remote, f"{commit}:refs/heads/{branch}"], repo, check=False)
        if pushed.returncode != 0 and not remote_branch_exists(repo, branch, remote):
            err = (pushed.stderr or pushed.stdout or "push failed").strip()
            raise RuntimeError(f"could not create {branch}: {err}")


def publish_progress_file(
    payload: dict[str, Any],
    *,
    repo: Path,
    branch: str = PROGRESS_BRANCH,
    remote: str = "origin",
    retries: int = 8,
) -> None:
    """Commit one shard JSON file onto the progress branch with rebase-retry."""
    _assert_safe_branch(branch)
    run_id = str(payload.get("run_id") or "")
    shard = str(payload.get("shard") or "")
    if not run_id or not shard:
        raise RuntimeError("progress payload needs run_id and shard")
    ensure_progress_branch(repo, branch=branch, remote=remote)
    relpath = progress_relpath(run_id, shard)
    last_error = ""
    for attempt in range(1, retries + 1):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / "wt"
            fetched = _git(["fetch", remote, f"{branch}:refs/remotes/{remote}/{branch}"], repo, check=False)
            if fetched.returncode != 0:
                last_error = (fetched.stderr or fetched.stdout or "fetch failed").strip()
                time.sleep(min(8, attempt * 1.5))
                continue
            _git(["worktree", "prune"], repo, check=False)
            added = _git(
                ["worktree", "add", "--detach", str(work), f"{remote}/{branch}"],
                repo,
                check=False,
            )
            if added.returncode != 0:
                last_error = (added.stderr or added.stdout or "worktree add failed").strip()
                time.sleep(min(8, attempt * 1.5))
                continue
            try:
                _git_identity(work)
                dest = work / relpath
                write_progress_file(dest, payload)
                vercel = work / "vercel.json"
                if not vercel.exists():
                    vercel.write_text(json.dumps(PROGRESS_VERCEL_JSON, indent=2) + "\n")
                _git(["add", relpath, "vercel.json"], work)
                status = _git(["status", "--porcelain"], work)
                if not status.stdout.strip():
                    return
                done = ((payload.get("episodes_done") or {}).get("count")) or 0
                _git(["commit", "-m", f"progress: run {run_id} shard {shard} done={done}"], work)
                pushed = _git(["push", remote, f"HEAD:refs/heads/{branch}"], work, check=False)
                if pushed.returncode == 0:
                    return
                last_error = (pushed.stderr or pushed.stdout or "push failed").strip()
            finally:
                _git(["worktree", "remove", "--force", str(work)], repo, check=False)
        time.sleep(min(8, attempt * 1.5))
    raise RuntimeError(f"progress push failed after {retries} tries: {last_error}")


class ProgressTracker:
    def __init__(
        self,
        *,
        run_id: str,
        shard: str,
        columns: list[str],
        path: Path | None,
        publish: bool = False,
        repo: Path | None = None,
        branch: str = PROGRESS_BRANCH,
    ) -> None:
        self.path = path
        self.publish = publish
        self.repo = repo
        self.branch = branch
        self.payload = empty_progress(run_id=run_id, shard=shard, columns=columns)

    def set_quota(self, snap: dict[str, Any] | None) -> None:
        pct = quota_percent_from_snapshot(snap)
        if pct is not None:
            self.payload["quota_percent"] = pct

    def set_current(self, show_id: str, payload: dict[str, Any], kind: str) -> None:
        self.payload["current"] = episode_ref(show_id, payload, kind)
        self.payload["status"] = "running"
        self.flush()

    def add_success(self, show_id: str, payload: dict[str, Any], kind: str) -> None:
        row = episode_ref(show_id, payload, kind)
        episodes = self.payload["episodes_done"]["episodes"]
        episodes.append(row)
        self.payload["episodes_done"]["count"] = len(episodes)
        self.payload["current"] = None
        self.flush()

    def add_failure(self, show_id: str, payload: dict[str, Any], kind: str, error: str) -> None:
        row = episode_ref(show_id, payload, kind)
        row["error"] = error[:400]
        self.payload["failures"].append(row)
        self.payload["current"] = None
        self.flush()

    def finish(self, status: str) -> None:
        self.payload["current"] = None
        self.payload["status"] = status
        self.flush()
        if self.path is not None:
            append_step_summary(self.payload)

    def flush(self) -> None:
        self.payload["updated_at"] = utc_now()
        if self.path is not None:
            write_progress_file(self.path, self.payload)
        if not self.publish or self.repo is None:
            return
        try:
            publish_progress_file(self.payload, repo=self.repo, branch=self.branch)
        except Exception as exc:  # noqa: BLE001
            print(f"[progress] publish warning: {exc}", flush=True)
