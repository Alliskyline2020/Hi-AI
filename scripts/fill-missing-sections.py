#!/usr/bin/env python3
"""Fill missing digest sections for episodes whose zh digest was truncated.

One focused LLM call per missing section kind (small outputs, no truncation),
merged back into data/podcasts/<slug>.json in canonical order.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request
from pathlib import Path
from dedup_sections import deduplicate_sections

ROOT = Path(__file__).resolve().parent.parent
POD = ROOT / "data" / "podcasts"
URL = os.environ.get("LLM_BASE_URL", "https://open.bigmodel.cn/api/paas/v4/chat/completions")
MODEL = os.environ.get("LLM_MODEL", "glm-5.3-flash")
KEY = os.environ.get("LLM_API_KEY", "")
ORDER = ["summary", "quotes", "contrarian", "hotTakes", "stories", "heuristics", "chapters"]
TITLE = {"summary": "核心摘要", "quotes": "金句", "contrarian": "非共识", "hotTakes": "暴论",
         "stories": "实战故事", "heuristics": "经验法则", "chapters": "章节脉络"}
SPEC = {
    "quotes": '即逐字稿里最锋利、最可独立引用的原话（4-6条）。JSON 数组：[{"text":"原话","detail":"一句话说明语境与价值","timestamp":秒数}]',
    "contrarian": '即讲者明确反对的常见看法与他的判断（3-5条）。JSON 数组：[{"text":"反常识判断","detail":"常见看法：……","timestamp":秒数}]',
    "hotTakes": '即讲者犀利、带个人立场的暴论（3-5条）。JSON 数组：[{"text":"暴论","detail":"补一句解释","timestamp":秒数}]',
    "stories": '即讲者亲历的具体故事（3-5条）。JSON 数组：[{"text":"故事标题","detail":"故事经过\\n启示：……","timestamp":秒数}]',
    "heuristics": '即讲者给出的可操作经验法则（3-5条）。JSON 数组：[{"text":"法则","detail":"解释","timestamp":秒数}]',
    "chapters": '即按时间顺序的章节脉络（5-8条）。JSON 数组：[{"text":"章节主题","detail":"该段讲了什么","timestamp":秒数}]',
}


def call(prompt: str, max_tokens: int = 6000) -> str:
    payload = {"model": MODEL, "messages": [{"role": "user", "content": prompt}],
               "temperature": 0.25, "max_tokens": max_tokens}
    if "bigmodel.cn" in URL:
        payload["thinking"] = {"type": "disabled"}
    req = urllib.request.Request(URL, data=json.dumps(payload).encode(),
                                 headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
                                 method="POST")
    with urllib.request.urlopen(req, timeout=180) as resp:
        return (json.loads(resp.read().decode())["choices"][0]["message"].get("content") or "").strip()


def parse_array(raw: str) -> list[dict]:
    s = raw.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
    i, j = s.find("["), s.rfind("]")
    if i < 0 or j <= i:
        return []
    try:
        arr = json.loads(s[i:j + 1])
    except Exception:
        try:
            from json_repair import repair_json
            arr = json.loads(repair_json(s[i:j + 1]))
        except Exception:
            return []
    return [x for x in arr if isinstance(x, dict) and (x.get("text") or "").strip()]


def transcript_text(ep: dict, limit: int = 60000) -> str:
    lines = []
    for seg in ep.get("transcript") or []:
        ts = seg.get("timestamp")
        txt = (seg.get("text") or "").strip()
        if txt:
            lines.append(f"[{ts}s] {txt}" if ts is not None else txt)
    body = "\n".join(lines)
    if len(body) <= limit:
        return body
    head = body[: int(limit * 0.65)]
    tail = body[-int(limit * 0.35):]
    return head + "\n……（中略）……\n" + tail


def main() -> None:
    if not KEY:
        print("missing LLM_API_KEY"); sys.exit(1)
    slugs = [a for a in sys.argv[1:] if not a.startswith("-")]
    if not slugs:
        idx = json.loads((POD / "index.json").read_text())
        slugs = [e["slug"] for e in idx if e.get("showId") == "zhang-xiaojun"]
    for slug in slugs:
        f = POD / f"{slug}.json"
        if not f.exists():
            continue
        ep = json.loads(f.read_text())
        secs = {s.get("kind"): s for s in ep.get("sections") or []}
        missing = [k for k in ORDER if k not in secs]
        missing = [k for k in missing if k != "summary" or not (ep.get("summary") or "").strip()]
        if not missing:
            print(f"{slug}: complete"); continue
        print(f"{slug}: filling {missing}", flush=True)
        body = transcript_text(ep)
        for kind in missing:
            if kind == "summary":
                prompt = (f"下面是播客《{ep.get('title')}》的逐字稿节选。请写 3-4 段中文核心摘要，每段>=80字，"
                          f"直接输出 JSON 数组字符串：[\"第一段\",\"第二段\"]。\n\n{body}")
                raw = call(prompt, 4000)
                s = raw.strip().strip("`").strip()
                i, j = s.find("["), s.rfind("]")
                try:
                    paras = [str(x).strip() for x in json.loads(s[i:j + 1])] if i >= 0 else []
                except Exception:
                    paras = []
                if paras:
                    secs["summary"] = {"id": "summary-0", "title": "核心摘要", "kind": "summary", "paragraphs": paras}
                    ep["summary"] = "\n\n".join(paras)
                continue
            existing_texts = [it.get("text", "") for s in secs.values() for it in (s.get("items") or []) if isinstance(it, dict) and it.get("text")]
            avoid_block = ("\n请严格避免与以下已有板块条目重复或同义改写：\n- " + "\n- ".join(existing_texts[:40])) if existing_texts else ""
            prompt = (f"下面是播客《{ep.get('title')}》的逐字稿节选。请只输出 {SPEC[kind]}。"
                      f"timestamp 用逐字稿里方括号标注的秒数，只能引用真实出现的内容；各条目之间及与其他板块严禁重复。{avoid_block}\n\n{body}")
            items = parse_array(call(prompt))
            if not items:
                print(f"  {kind}: empty, skipped"); continue
            clean = []
            for it in items[:8]:
                clean.append({"text": str(it.get("text", "")).strip(),
                              "detail": str(it.get("detail", "")).strip(),
                              "timestamp": int(it["timestamp"]) if str(it.get("timestamp", "")).isdigit() else 0})
            secs[kind] = {"id": f"{kind}-{len(secs)}", "title": TITLE[kind], "kind": kind, "items": clean}
            print(f"  {kind}: +{len(clean)} items", flush=True)
        ep["sections"], _ = deduplicate_sections([secs[k] for k in ORDER if k in secs], is_en=False)
        f.write_text(json.dumps(ep, ensure_ascii=False, indent=2) + "\n")
        print(f"{slug}: saved ({len(ep['sections'])} sections)")


if __name__ == "__main__":
    main()
