#!/usr/bin/env python3
"""Resolve the Zhipu GLM chat endpoint and Coding Plan quota used by ingest scripts.

GLM Coding Plan keys must call https://open.bigmodel.cn/api/coding/paas/v4.
The standard paas/v4 URL is a different product surface. LLM_BASE_URL may be
either the OpenAI-compatible base (.../v4) or the full /chat/completions URL.
"""
from __future__ import annotations

import json
import os
import random
import threading
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any

DEFAULT_GLM_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4"
DEFAULT_GLM_MODEL = "glm-5.3-flash"
QUOTA_URL = "https://open.bigmodel.cn/api/monitor/usage/quota/limit"
QUOTA_PAUSE_PERCENT = 95.0

_STATS_LOCK = threading.Lock()
_STATS = {"http429": 0, "retries": 0}


def resolve_glm_base_url() -> str:
    raw = (
        os.environ.get("LLM_BASE_URL")
        or os.environ.get("GLM_BASE_URL")
        or DEFAULT_GLM_BASE_URL
    ).strip()
    return raw.rstrip("/")


def resolve_glm_chat_url() -> str:
    base = resolve_glm_base_url()
    if base.endswith("/chat/completions"):
        return base
    return f"{base}/chat/completions"


def resolve_glm_model() -> str:
    return (
        os.environ.get("LLM_MODEL")
        or os.environ.get("GLM_MODEL")
        or DEFAULT_GLM_MODEL
    ).strip()


def is_glm_endpoint(url: str | None = None) -> bool:
    return "bigmodel.cn" in (url or resolve_glm_chat_url())


def note_glm_retry(status: int | None = None, body: str = "") -> None:
    with _STATS_LOCK:
        _STATS["retries"] += 1
        if status == 429 or "1302" in (body or "") or "速率限制" in (body or ""):
            _STATS["http429"] += 1


def glm_stats() -> dict[str, int]:
    with _STATS_LOCK:
        return dict(_STATS)


def retry_sleep_seconds(attempt: int, *, rate_limited: bool = False) -> float:
    """Exponential backoff with jitter. Call only after a 429 or transient failure."""
    if rate_limited:
        return min(90.0, 6.0 * (2 ** attempt)) + random.uniform(1.0, 5.0)
    return min(30.0, 3.0 * (2 ** attempt)) + random.uniform(0.5, 2.5)


def resolve_glm_api_key() -> str:
    for name in ("LLM_API_KEY", "GLM_API_KEY"):
        value = (os.environ.get(name) or "").strip()
        if value:
            return value
    key_file = os.path.join(os.path.dirname(__file__), "..", ".sync", ".glm_key")
    if os.path.exists(key_file):
        return open(key_file, encoding="utf-8").read().strip()
    return ""


def fetch_quota(api_key: str | None = None, timeout: int = 20) -> dict[str, Any] | None:
    """Return the quota payload, or None if the endpoint is unreachable."""
    key = (api_key or resolve_glm_api_key()).strip()
    if not key:
        return None
    req = urllib.request.Request(
        QUOTA_URL,
        headers={"Authorization": key, "Accept": "application/json"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, json.JSONDecodeError, ValueError):
        return None


def tokens_limits(payload: dict[str, Any] | None) -> list[dict[str, Any]]:
    data = (payload or {}).get("data") or payload or {}
    rows = []
    for row in data.get("limits") or []:
        if str(row.get("type") or "") == "TOKENS_LIMIT":
            rows.append(row)
    return rows


def quota_pause_reason(payload: dict[str, Any] | None, threshold: float = QUOTA_PAUSE_PERCENT) -> str:
    """Return a pause reason if any TOKENS_LIMIT window is at/above threshold."""
    hottest = None
    for row in tokens_limits(payload):
        try:
            pct = float(row.get("percentage") or 0)
        except (TypeError, ValueError):
            continue
        if hottest is None or pct > float(hottest.get("percentage") or 0):
            hottest = row
        if pct >= threshold:
            reset = format_reset_time(row.get("nextResetTime"))
            window = f"unit={row.get('unit')} number={row.get('number')}"
            return f"TOKENS_LIMIT {window} used {pct:.1f}% (>= {threshold:.0f}%); nextResetTime={reset}"
    return ""


def format_reset_time(value: Any) -> str:
    try:
        ms = int(value)
    except (TypeError, ValueError):
        return str(value or "")
    if ms > 10_000_000_000:
        ms = ms / 1000.0
    try:
        return datetime.fromtimestamp(ms, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (OverflowError, OSError, ValueError):
        return str(value)


def quota_snapshot(api_key: str | None = None) -> dict[str, Any]:
    payload = fetch_quota(api_key)
    if payload is None:
        return {"reachable": False, "pause": False, "reason": "", "limits": []}
    limits = []
    for row in tokens_limits(payload):
        limits.append(
            {
                "unit": row.get("unit"),
                "number": row.get("number"),
                "percentage": row.get("percentage"),
                "nextResetTime": format_reset_time(row.get("nextResetTime")),
            }
        )
    reason = quota_pause_reason(payload)
    return {
        "reachable": True,
        "pause": bool(reason),
        "reason": reason,
        "level": ((payload.get("data") or {}).get("level") or payload.get("level") or ""),
        "limits": limits,
    }
