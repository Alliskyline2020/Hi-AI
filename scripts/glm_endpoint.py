#!/usr/bin/env python3
"""Resolve the Zhipu GLM chat endpoint used by ingest and digest scripts.

GLM Coding Plan keys must call https://open.bigmodel.cn/api/coding/paas/v4.
The standard paas/v4 URL is a different product surface. LLM_BASE_URL may be
either the OpenAI-compatible base (.../v4) or the full /chat/completions URL.
"""
from __future__ import annotations

import os

DEFAULT_GLM_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4"
DEFAULT_GLM_MODEL = "glm-4.7"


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
