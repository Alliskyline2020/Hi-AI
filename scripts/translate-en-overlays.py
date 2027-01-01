#!/usr/bin/env python3
"""
Translate missing podcast digests (data/podcasts/*.json) into English overlays:
  - data/podcasts/en/<slug>.json
  - data/podcasts/index.en.json

Uses Zhipu GLM-5.3-flash (max concurrency 2, streaming, thinking disabled).
Transcripts are NOT translated here because English originals already live in
`transcript[].original` and EpisodePage displays them automatically in EN mode.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from json_repair import repair_json

from glm_endpoint import resolve_glm_chat_url, resolve_glm_model

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
EN_DIR = POD_DIR / "en"
SYNC_DIR = ROOT / ".sync"
KEY_FILE = SYNC_DIR / ".glm_key"
FAIL_FILE = SYNC_DIR / "en-overlay-failed.json"

GLM_URL = resolve_glm_chat_url()
GLM_MODEL = resolve_glm_model()

API_SEM = threading.Semaphore(2)
INDEX_LOCK = threading.Lock()
GIT_LOCK = threading.Lock()
PRINT_LOCK = threading.Lock()

CAT_EN = {
    "AI 前沿": "AI",
    "科技与产品": "Tech",
    "金融与宏观": "Finance & Macro",
    "军事与地缘": "Defense & Geopolitics",
}

SEC_TITLE_EN = {
    "summary": "Overview",
    "quotes": "Pull Quotes",
    "contrarian": "Contrarian",
    "hotTakes": "Sharp Takes",
    "stories": "Stories",
    "heuristics": "Playbook",
    "chapters": "Chapters",
    "viewpoints": "Key Viewpoints",
    "takeaways": "Takeaways",
}


class ContentFilterError(RuntimeError):
    pass


def log(msg: str):
    with PRINT_LOCK:
        ts = time.strftime("%H:%M:%S")
        print(f"[{ts}] {msg}", flush=True)


def get_api_key() -> str:
    if os.environ.get("GLM_API_KEY"):
        return os.environ["GLM_API_KEY"].strip()
    if KEY_FILE.exists():
        return KEY_FILE.read_text().strip()
    raise RuntimeError("Missing GLM API key")


def call_glm(messages: list[dict], max_tokens: int, api_key: str) -> str:
    payload = {
        "model": GLM_MODEL,
        "messages": messages,
        "temperature": 0.2,
        "max_tokens": max_tokens,
        "stream": True,
        "thinking": {"type": "disabled"},
    }
    body = json.dumps(payload).encode("utf-8")
    last_err = None
    for attempt in range(5):
        with API_SEM:
            req = urllib.request.Request(
                GLM_URL,
                data=body,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=90) as resp:
                    chunks = []
                    for raw_line in resp:
                        line = raw_line.decode("utf-8", errors="ignore").strip()
                        if not line or not line.startswith("data:"):
                            continue
                        data_str = line[5:].strip()
                        if data_str == "[DONE]":
                            break
                        try:
                            ev = json.loads(data_str)
                            delta = ev.get("choices", [{}])[0].get("delta", {})
                            c = delta.get("content")
                            if c:
                                chunks.append(c)
                        except Exception:
                            pass
                    out = "".join(chunks).strip()
                    if out:
                        return out
                    last_err = RuntimeError("Empty stream response")
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="ignore")[:400]
                if e.code == 400 and '"1301"' in err_body:
                    raise ContentFilterError(err_body)
                last_err = RuntimeError(f"HTTP {e.code}: {err_body}")
                wait = min(20, 2 ** attempt * 1.5)
                if e.code in (429, 500, 502, 503, 504):
                    time.sleep(wait)
                    continue
                raise last_err
            except Exception as e:
                last_err = e
                time.sleep(min(15, 2 ** attempt * 1.5))
    raise RuntimeError(f"GLM failed after retries: {last_err}")


def extract_json(raw: str) -> dict:
    s = raw.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```\s*$", "", s)
    i = s.find("{")
    j = s.rfind("}")
    if i >= 0 and j > i:
        s = s[i : j + 1]
    try:
        return json.loads(s)
    except Exception:
        return json.loads(repair_json(s))


def translate_episode(slug: str, shows_en: dict, api_key: str) -> tuple[dict, dict]:
    ep = json.loads((POD_DIR / f"{slug}.json").read_text())
    compact_sections = []
    for sec in ep.get("sections") or []:
        s_out = {"id": sec.get("id", sec["kind"]), "kind": sec["kind"]}
        if sec.get("paragraphs"):
            s_out["paragraphs"] = sec["paragraphs"]
        if sec.get("items"):
            s_out["items"] = [
                {"text": it.get("text", ""), "detail": it.get("detail", "")}
                for it in sec["items"]
            ]
        compact_sections.append(s_out)

    src_payload = {
        "displayTitle": ep.get("displayTitle", ""),
        "englishTitle": ep.get("englishTitle", ""),
        "guest": ep.get("guest", ""),
        "sections": compact_sections,
    }

    prompt = (
        "Translate this Chinese podcast digest JSON into crisp, idiomatic, publication-grade English.\n"
        "Return ONLY valid JSON with exact keys: title, guest, sections.\n"
        "Rules:\n"
        "1. If englishTitle is already a natural English episode title, use/polish it for `title`; otherwise translate `displayTitle` into crisp English.\n"
        "2. Translate `guest` into concise English (e.g. 'Name (Role)').\n"
        "3. Keep the EXACT same number and order of `sections`, and the EXACT same number and order of `paragraphs` and `items` inside each section.\n"
        "4. For `contrarian` items, each `detail` MUST start with `Consensus: ` (replacing `常见看法：`).\n"
        "5. For `stories` items, separate the story body and takeaway with `\\nLesson: ` (replacing `\\n启示：`).\n"
        "6. Output concise, natural English with zero Chinese characters left.\n\n"
        + json.dumps(src_payload, ensure_ascii=False)
    )

    raw_out = call_glm([{"role": "user", "content": prompt}], max_tokens=16384, api_key=api_key)
    obj = extract_json(raw_out)
    if not isinstance(obj, dict) or not obj.get("sections"):
        raise RuntimeError("Invalid translated JSON structure")

    # Re-attach exact ids, English section titles, and original timestamps
    orig_secs = ep.get("sections") or []
    en_secs = obj.get("sections") or []
    merged_secs = []
    for i, osec in enumerate(orig_secs):
        kind = osec["kind"]
        esec = next((s for s in en_secs if isinstance(s, dict) and s.get("kind") == kind), None)
        if not esec and i < len(en_secs) and isinstance(en_secs[i], dict):
            esec = en_secs[i]
        out_sec = {
            "id": osec.get("id", kind),
            "kind": kind,
            "title": SEC_TITLE_EN.get(kind, esec.get("title", kind) if esec else kind),
        }
        if osec.get("paragraphs"):
            paras = (esec.get("paragraphs") if esec else None) or []
            out_sec["paragraphs"] = [str(p).strip() for p in paras if str(p).strip()] or osec["paragraphs"]
        if osec.get("items"):
            eitems = (esec.get("items") if esec else None) or []
            out_items = []
            for j, oit in enumerate(osec["items"]):
                eit = eitems[j] if j < len(eitems) and isinstance(eitems[j], dict) else {}
                det = str(eit.get("detail") or "").strip()
                if kind == "contrarian" and det and not det.lower().startswith("consensus:"):
                    det = "Consensus: " + re.sub(r"^(?:common view|mainstream view|conventional wisdom)[:：]\s*", "", det, flags=re.I)
                if kind == "stories" and det:
                    det = re.sub(r"\n?启示[:：]\s*", "\nLesson: ", det)
                    if "\nLesson:" not in det and "Lesson:" in det:
                        det = det.replace("Lesson:", "\nLesson:", 1)
                item_out = {"text": str(eit.get("text") or oit.get("text", "")).strip()}
                if det:
                    item_out["detail"] = det
                if "timestamp" in oit and oit["timestamp"] is not None:
                    item_out["timestamp"] = oit["timestamp"]
                if oit.get("timestampLabel"):
                    item_out["timestampLabel"] = oit["timestampLabel"]
                out_items.append(item_out)
            out_sec["items"] = out_items
        merged_secs.append(out_sec)

    summ_sec = next((s for s in merged_secs if s["kind"] == "summary"), None)
    en_summary = "\n\n".join(summ_sec.get("paragraphs") or []) if summ_sec else str(obj.get("summary") or "")
    en_title = str(obj.get("title") or ep.get("englishTitle") or ep.get("displayTitle") or "").strip()
    en_guest = str(obj.get("guest") or ep.get("guest") or "").strip()

    ep_en = {
        "title": en_title,
        "summary": en_summary,
        "guest": en_guest,
        "sections": merged_secs,
    }
    show_id = ep.get("showId") or ""
    show_en_name = (shows_en.get(show_id) or {}).get("name") or ep.get("showName") or ep.get("show") or ""
    idx_en_entry = {
        "englishTitle": en_title,
        "summary": en_summary.split("\n\n")[0][:360] if en_summary else "",
        "category": CAT_EN.get(ep.get("category", ""), ep.get("category", "")),
        "guest": en_guest,
        "show": show_en_name,
    }
    return ep_en, idx_en_entry


def git_push_batch(count: int):
    with GIT_LOCK:
        log(f"Building and pushing batch of {count} English overlays...")
        subprocess.run(["npm", "run", "build"], cwd=ROOT, check=True)
        subprocess.run(["git", "add", "data/podcasts/en/", "data/podcasts/index.en.json"], cwd=ROOT, check=True)
        diff = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=ROOT)
        if diff.returncode == 0:
            return
        subprocess.run(
            ["git", "commit", "-m", f"i18n: add {count} English podcast digest overlays"],
            cwd=ROOT,
            check=True,
        )
        subprocess.run(["git", "push", "origin", "main"], cwd=ROOT, check=True)
        log("Pushed English overlays to origin/main!")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch-push", type=int, default=20)
    ap.add_argument("--max-minutes", type=float, default=4.8)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    deadline = time.time() + args.max_minutes * 60 if args.max_minutes > 0 else 0.0
    api_key = get_api_key()
    EN_DIR.mkdir(parents=True, exist_ok=True)
    SYNC_DIR.mkdir(parents=True, exist_ok=True)

    idx = json.loads((POD_DIR / "index.json").read_text())
    idx_en_path = POD_DIR / "index.en.json"
    idx_en = json.loads(idx_en_path.read_text()) if idx_en_path.exists() else {}
    shows_en = json.loads((POD_DIR / "shows.en.json").read_text())
    failed = json.loads(FAIL_FILE.read_text()) if FAIL_FILE.exists() else {}

    todo = []
    for item in idx:
        slug = item["slug"]
        en_file = EN_DIR / f"{slug}.json"
        if not en_file.exists() or slug not in idx_en:
            todo.append(slug)

    # Defer previously failed (e.g. 1301) slugs to the back
    todo.sort(key=lambda s: s in failed)
    if args.limit > 0:
        todo = todo[: args.limit]

    log(f"English overlay queue: {len(todo)} missing episodes (concurrency=2)")
    if not todo:
        log("All English overlays complete!")
        return

    done_in_wave = 0
    pending_push = 0
    stop_flag = threading.Event()
    work_iter = iter(todo)
    iter_lock = threading.Lock()

    def worker():
        nonlocal done_in_wave, pending_push
        while not stop_flag.is_set():
            if deadline and time.time() >= deadline:
                stop_flag.set()
                break
            with iter_lock:
                slug = next(work_iter, None)
            if slug is None:
                break
            t0 = time.time()
            try:
                ep_en, idx_entry = translate_episode(slug, shows_en, api_key)
                (EN_DIR / f"{slug}.json").write_text(json.dumps(ep_en, ensure_ascii=False, indent=2) + "\n")
                with INDEX_LOCK:
                    idx_en[slug] = idx_entry
                    idx_en_path.write_text(json.dumps(idx_en, ensure_ascii=False, indent=2) + "\n")
                    if slug in failed:
                        del failed[slug]
                        FAIL_FILE.write_text(json.dumps(failed, ensure_ascii=False, indent=2))
                    done_in_wave += 1
                    pending_push += 1
                    cur_pending = pending_push
                    cur_done = done_in_wave
                log(f"OK   {slug} ({time.time()-t0:.1f}s) | wave={cur_done}/{len(todo)} | total_en={len(idx_en)}")
                if args.batch_push > 0 and cur_pending >= args.batch_push:
                    with INDEX_LOCK:
                        n_push = pending_push
                        pending_push = 0
                    if n_push > 0:
                        git_push_batch(n_push)
            except Exception as e:
                log(f"ERR  {slug}: {str(e)[:200]}")
                with INDEX_LOCK:
                    failed[slug] = str(e)[:300]
                    FAIL_FILE.write_text(json.dumps(failed, ensure_ascii=False, indent=2))

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(worker) for _ in range(2)]
        for f in futs:
            f.result()

    if pending_push > 0:
        git_push_batch(pending_push)
    log(f"Wave finished: +{done_in_wave} episodes | total_en={len(idx_en)} | failed={len(failed)}")


if __name__ == "__main__":
    main()
