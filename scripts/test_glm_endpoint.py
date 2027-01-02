#!/usr/bin/env python3
"""Unit tests for GLM Coding Plan endpoint resolution."""
from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glm_endpoint import (  # noqa: E402
    DEFAULT_GLM_BASE_URL,
    DEFAULT_GLM_MODEL,
    resolve_glm_chat_url,
    resolve_glm_model,
    retry_sleep_seconds,
)


class GlmEndpointTests(unittest.TestCase):
    def test_defaults_to_coding_plan(self):
        env = {k: v for k, v in os.environ.items() if k not in {"LLM_BASE_URL", "GLM_BASE_URL", "LLM_MODEL", "GLM_MODEL"}}
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(
                resolve_glm_chat_url(),
                f"{DEFAULT_GLM_BASE_URL}/chat/completions",
            )
            self.assertEqual(resolve_glm_model(), DEFAULT_GLM_MODEL)

    def test_base_url_gets_chat_completions_suffix(self):
        with patch.dict(os.environ, {"LLM_BASE_URL": "https://open.bigmodel.cn/api/coding/paas/v4"}, clear=False):
            self.assertEqual(
                resolve_glm_chat_url(),
                "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
            )

    def test_full_chat_url_is_preserved(self):
        url = "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions"
        with patch.dict(os.environ, {"LLM_BASE_URL": url}, clear=False):
            self.assertEqual(resolve_glm_chat_url(), url)

    def test_model_override(self):
        with patch.dict(os.environ, {"LLM_MODEL": "glm-5.3"}, clear=False):
            self.assertEqual(resolve_glm_model(), "glm-5.3")

    def test_retry_sleep_is_positive_only_as_backoff(self):
        self.assertGreater(retry_sleep_seconds(0, rate_limited=False), 0)
        self.assertGreater(retry_sleep_seconds(1, rate_limited=True), retry_sleep_seconds(0, rate_limited=False))



if __name__ == "__main__":
    unittest.main()
