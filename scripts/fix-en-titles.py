#!/usr/bin/env python3
"""Fill missing / untranslated English titles in data/podcasts/en/*.json.

The en digest occasionally omits the title or leaves it in Chinese. Batch-translates
10 titles per request via the configured LLM (LLM_BASE_URL / LLM_MODEL / LLM_API_KEY).
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD = ROOT / "data" / "podcasts"
EN_DIR = POD / "en"
URL = os.environ.get("LLM_BASE_URL", "https://open.bigmodel.cn/api/paas/v4/chat/completions")
MODEL = os.environ.get("LLM_MODEL", "glm-5.3-flash")
KEY = os.environ.get("LLM_API_KEY", "")
CJK = re.compile(r"[\u4e00-\u9fff]")


def call(messages: list[dict], max_tokens: int = 2000) -> str:
    payload = {"model": MODEL, "messages": messages, "temperature": 0.2, "max_tokens": max_tokens}
    if "bigmodel.cn" in URL:
        payload["thinking"] = {"type": "disabled"}
    req = urllib.request.Request(
        URL, data=json.dumps(payload).encode(),
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=120) as resp:
        body = json.loads(resp.read().decode())
    out = body["choices"][0]["message"].get("content") or ""
    if not out:
        # streaming fallback: some endpoints ignore non-stream and return empty
        raise RuntimeError("empty content")
    return out.strip()


def translate_batch(titles: list[str]) -> list[str]:
    numbered = "\n".join(f"{i}. {t}" for i, t in enumerate(titles))
    prompt = (
        "Translate these podcast episode titles into natural English. Keep names, numbers and "
        "brand names intact. Output ONLY a JSON array of strings in the same order.\n\n" + numbered
    )
    raw = call([{"role": "user", "content": prompt}], max_tokens=3000)
    s = raw.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
    i, j = s.find("["), s.rfind("]")
    data = json.loads(s[i:j + 1]) if i >= 0 and j > i else []
    return [str(x).strip() for x in data]


def main() -> None:
    if not KEY:
        print("missing LLM_API_KEY"); sys.exit(1)
    todo = []
    for f in sorted(EN_DIR.glob("*.json")):
        try:
            d = json.loads(f.read_text())
        except Exception:
            continue
        title = (d.get("title") or "").strip()
        if not title or CJK.search(title):
            zh = json.loads((POD / f"{f.stem}.json").read_text())
            todo.append((f, d, zh.get("title") or zh.get("displayTitle") or ""))
    print(f"titles to fix: {len(todo)}")
    done = 0
    for i in range(0, len(todo), 10):
        chunk = todo[i:i + 10]
        try:
            out = translate_batch([t[2] for t in chunk])
        except Exception as exc:
            print("batch failed:", str(exc)[:120]); continue
        for (f, d, zh_title), en in zip(chunk, out):
            d["title"] = en or zh_title
            f.write_text(json.dumps(d, ensure_ascii=False, indent=2) + "\n")
            done += 1
        print(f"  {min(i + 10, len(todo))}/{len(todo)}")
    print(f"fixed titles: {done}")


if __name__ == "__main__":
    main()
