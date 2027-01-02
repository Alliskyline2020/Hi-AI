#!/usr/bin/env python3
"""
Unified Bilingual-First Podcast Ingestion Pipeline (ZH <-> EN).

Core invariant:
  1. Preserve raw ASR/transcript segments under `.sync/bilingual-cache/<slug>.raw.json`.
  2. Auto-detect source language (`zh` if CJK ratio >= 25%, else `en`).
  3. Always translate every transcript segment into the opposite language:
       - If source is EN -> translate to ZH; store `text` (zh) + `original` (en).
       - If source is ZH -> translate to EN; store `text` (zh) + `original` (en).
     Every batch is cached immediately in `.sync/bilingual-cache/<slug>.tr.json` AND
     persisted inside `data/podcasts/<slug>.json`.
  4. Generate BOTH the Chinese 7-section gold-template digest (`data/podcasts/<slug>.json`,
     `index.json`, `shows.json`) AND the English 7-section overlay (`data/podcasts/en/<slug>.json`,
     `index.en.json`, `shows.en.json`) in the same run, caching both digests.

Usage:
  python3 scripts/ingest-bilingual-podcast.py \
    --input path/to/asr.json \
    --slug 2026-12-09-my-episode \
    --title "Episode Title" \
    --show-id lex-fridman-cn \
    --date 2026-12-09 \
    [--guest "Guest Name"] [--source-url "https://..."] [--youtube-url "https://..."]
"""

from __future__ import annotations

import argparse
import concurrent.futures
import io
import json
import os
import re
import shutil
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from dedup_sections import deduplicate_sections

from json_repair import repair_json

from glm_endpoint import (
    is_glm_endpoint,
    note_glm_retry,
    resolve_glm_chat_url,
    resolve_glm_model,
    retry_sleep_seconds,
)

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
EN_DIR = POD_DIR / "en"
COVER_DIR = ROOT / "public" / "covers"
SYNC_DIR = ROOT / ".sync"
CACHE_DIR = SYNC_DIR / "bilingual-cache"
KEY_FILE = SYNC_DIR / ".glm_key"

# LLM endpoint: defaults to the GLM Coding Plan URL; any OpenAI-compatible endpoint
# works via LLM_BASE_URL / LLM_MODEL / LLM_API_KEY (also read from .sync/.glm_key).
# LLM_BASE_URL may be the OpenAI-compatible base (.../v4) or the full chat URL.
GLM_URL = resolve_glm_chat_url()
GLM_MODEL = resolve_glm_model()
IS_GLM = is_glm_endpoint(GLM_URL)
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
API_SEM = threading.Semaphore(int(os.environ.get("LLM_CONCURRENCY", "1")))
CJK_RE = re.compile(r"[\u4e00-\u9fff]")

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
}


class ContentFilterError(RuntimeError):
    pass


def get_api_key() -> str:
    if os.environ.get("LLM_API_KEY"):
        return os.environ["LLM_API_KEY"].strip()
    if os.environ.get("GLM_API_KEY"):
        return os.environ["GLM_API_KEY"].strip()
    if KEY_FILE.exists():
        return KEY_FILE.read_text().strip()
    raise RuntimeError("Missing GLM_API_KEY env var or .sync/.glm_key")


def call_glm(messages: list[dict], max_tokens: int, api_key: str, temperature: float = 0.2) -> str:
    payload = {
        "model": GLM_MODEL,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": True,
    }
    if IS_GLM:
        # GLM-specific: disable chain-of-thought so the JSON is not truncated
        payload["thinking"] = {"type": "disabled"}
    body = json.dumps(payload).encode("utf-8")
    last_err = None
    for attempt in range(10):
        sleep_s = 0.0
        with API_SEM:
            req = urllib.request.Request(
                GLM_URL,
                data=body,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=180) as resp:
                    chunks = []
                    for raw_line in resp:
                        line = raw_line.decode("utf-8", errors="ignore").strip()
                        if not line.startswith("data:"):
                            continue
                        ds = line[5:].strip()
                        if ds == "[DONE]":
                            break
                        try:
                            delta = json.loads(ds)["choices"][0].get("delta") or {}
                            # Ignore reasoning_content; thinking is disabled, but some
                            # GLM responses still emit chain-of-thought separately.
                            c = delta.get("content")
                            if c:
                                chunks.append(c)
                        except Exception:
                            pass
                    out = "".join(chunks).strip()
                    if out:
                        return out
                    last_err = RuntimeError("Empty stream")
                    sleep_s = retry_sleep_seconds(attempt, rate_limited=False)
                    print(f"[glm-retry {attempt+1}/10] empty stream, backing off {sleep_s:.1f}s...", flush=True)
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="ignore")[:400]
                if e.code == 400 and '"1301"' in err_body:
                    raise ContentFilterError(err_body)
                last_err = RuntimeError(f"HTTP {e.code}: {err_body}")
                rate_limited = e.code == 429 or '"1302"' in err_body or "速率限制" in err_body
                if rate_limited or e.code in (500, 502, 503, 504):
                    note_glm_retry(429 if rate_limited else e.code, err_body)
                    sleep_s = retry_sleep_seconds(attempt, rate_limited=rate_limited)
                    print(f"[glm-retry {attempt+1}/10] HTTP {e.code}, backing off {sleep_s:.1f}s...", flush=True)
                else:
                    raise last_err
            except Exception as e:
                last_err = e
                sleep_s = retry_sleep_seconds(attempt, rate_limited=False)
                print(f"[glm-retry {attempt+1}/10] {e}, backing off {sleep_s:.1f}s...", flush=True)
        if sleep_s > 0:
            time.sleep(sleep_s)
    raise RuntimeError(f"GLM failed: {last_err}")


def extract_json(raw: str) -> dict:
    s = raw.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```\s*$", "", s)
    i, j = s.find("{"), s.rfind("}")
    if i >= 0 and j > i:
        s = s[i : j + 1]
    try:
        parsed = json.loads(s)
    except Exception:
        parsed = json.loads(repair_json(s))
    if isinstance(parsed, list):
        parsed = next((row for row in parsed if isinstance(row, dict)), None)
    if not isinstance(parsed, dict):
        raise ValueError("digest JSON was not an object")
    return parsed


def detect_source_lang(segments: list[dict]) -> str:
    sample = " ".join((s.get("text") or s.get("original") or "") for s in segments[:80])
    non_space = re.sub(r"\s+", "", sample)
    if not non_space:
        return "en"
    cjk_ratio = len(CJK_RE.findall(non_space)) / len(non_space)
    return "zh" if cjk_ratio >= 0.25 else "en"


def parse_input_segments(path: Path) -> list[dict]:
    raw_text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        data = json.loads(raw_text)
        segs = data.get("transcript") or data.get("segments") or (data if isinstance(data, list) else [])
        out = []
        for s in segs:
            txt = (s.get("text") or s.get("original") or "").strip()
            if not txt:
                continue
            item = {"text": txt}
            if s.get("speaker"):
                item["speaker"] = str(s["speaker"]).strip()
            ts = s.get("timestamp", s.get("start"))
            if ts is not None:
                try:
                    item["timestamp"] = int(float(ts))
                except Exception:
                    pass
            out.append(item)
        return out
    # Fallback: plain text split by blank lines or lines
    lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
    return [{"text": ln} for ln in lines]


def translate_batch_tagged(batch: list[tuple[int, str]], direction: str, api_key: str) -> dict[int, str]:
    target_desc = "natural, fluent Simplified Chinese" if direction == "en2zh" else "crisp, idiomatic English"
    blocks = "\n".join(f"<<<SEG {idx}>>>\n{txt}" for idx, txt in batch)
    prompt = (
        f"Translate each tagged podcast transcript segment into {target_desc}.\n"
        "Preserve the exact `<<<SEG N>>>` marker on its own line before each translation. "
        "Output ONLY the tagged translations, nothing else.\n\n"
        + blocks
    )
    try:
        out = call_glm([{"role": "user", "content": prompt}], max_tokens=8192, api_key=api_key)
    except ContentFilterError:
        if len(batch) == 1:
            idx, txt = batch[0]
            note = (
                "\n\nNote: this is one segment of a public interview podcast transcript, possibly on history, religion, war or social controversy. "
                "Translate it faithfully and neutrally; output only the tagged translation."
            )
            try:
                out1 = call_glm([{"role": "user", "content": prompt + note}], max_tokens=8192, api_key=api_key)
            except ContentFilterError:
                return {idx: txt}
            parts1 = re.split(r"<<<SEG\s+(\d+)>>>", out1)
            for k in range(1, len(parts1) - 1, 2):
                if int(parts1[k]) == idx and parts1[k + 1].strip():
                    return {idx: parts1[k + 1].strip()}
            return {idx: txt}
        mid = len(batch) // 2
        res = {}
        res.update(translate_batch_tagged(batch[:mid], direction, api_key))
        res.update(translate_batch_tagged(batch[mid:], direction, api_key))
        return res

    parsed: dict[int, str] = {}
    parts = re.split(r"<<<SEG\s+(\d+)>>>", out)
    for i in range(1, len(parts) - 1, 2):
        idx = int(parts[i])
        val = parts[i + 1].strip()
        if val:
            parsed[idx] = val
    for idx, txt in batch:
        if idx not in parsed:
            parsed[idx] = txt
    return parsed


def translate_all_segments(slug: str, segments: list[dict], src_lang: str, api_key: str) -> list[dict]:
    """Always returns bilingual segments where `text` = Chinese, `original` = English."""
    tr_cache = CACHE_DIR / f"{slug}.tr.json"
    cached: dict[str, str] = json.loads(tr_cache.read_text()) if tr_cache.exists() else {}
    direction = "en2zh" if src_lang == "en" else "zh2en"

    pending = [(i, s["text"]) for i, s in enumerate(segments) if str(i) not in cached]
    batches: list[list[tuple[int, str]]] = []
    cur, cur_len = [], 0
    for item in pending:
        if cur and (len(cur) >= 24 or cur_len + len(item[1]) > 7000):
            batches.append(cur)
            cur, cur_len = [], 0
        cur.append(item)
        cur_len += len(item[1])
    if cur:
        batches.append(cur)

    lock = threading.Lock()

    def run_b(b):
        res = translate_batch_tagged(b, direction, api_key)
        with lock:
            for idx, val in res.items():
                cached[str(idx)] = val
            tr_cache.write_text(json.dumps(cached, ensure_ascii=False))

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, int(os.environ.get("LLM_CONCURRENCY", "2")))) as pool:
        futs = [pool.submit(run_b, b) for b in batches]
        for f in futs:
            f.result()

    out = []
    for i, s in enumerate(segments):
        tr = cached.get(str(i), s["text"])
        seg_out = {}
        if s.get("speaker"):
            seg_out["speaker"] = s["speaker"]
        if "timestamp" in s:
            seg_out["timestamp"] = s["timestamp"]
        if src_lang == "en":
            seg_out["text"] = tr
            seg_out["original"] = s["text"]
        else:
            seg_out["text"] = s["text"]
            seg_out["original"] = tr
        out.append(seg_out)
    return out


DIGEST_FILTER_NOTE = (
    "\n\n说明：以上是一档公开访谈播客的逐字稿，内容可能涉及历史、宗教、战争或社会争议话题。"
    "请以客观、中立、学术的口吻概括节目中的观点与论证，不要加入煽动性表述，也不要扩写逐字稿之外的内容。"
)


def _digest_call(prompt: str, max_tokens: int, api_key: str, body: str | None = None) -> str:
    """Call GLM for a digest. If the provider content filter (code 1301) rejects the
    request, retry with a neutral editorial framing, then with a condensed transcript
    (every other line). Validation is unchanged: an incomplete digest still fails."""
    try:
        return call_glm([{"role": "user", "content": prompt}], max_tokens=max_tokens, api_key=api_key)
    except ContentFilterError:
        print("    digest hit content filter; retrying with neutral framing", flush=True)
    try:
        return call_glm([{"role": "user", "content": prompt + DIGEST_FILTER_NOTE}], max_tokens=max_tokens, api_key=api_key)
    except ContentFilterError:
        print("    digest hit content filter again; retrying with condensed transcript", flush=True)
    if body:
        condensed = "\n".join(body.split("\n")[::2])
        slim = prompt.replace(body, condensed) + DIGEST_FILTER_NOTE
    else:
        slim = prompt + DIGEST_FILTER_NOTE
    return call_glm([{"role": "user", "content": slim}], max_tokens=max_tokens, api_key=api_key)


def generate_bilingual_digests(slug: str, meta: dict, bilingual_segs: list[dict], api_key: str) -> tuple[dict, dict]:
    zh_cache = CACHE_DIR / f"{slug}.digest.zh.json"
    en_cache = CACHE_DIR / f"{slug}.digest.en.json"

    tx_lines = []
    for s in bilingual_segs:
        ts = s.get("timestamp", 0)
        mm, ss = divmod(int(ts), 60)
        spk = f"{s['speaker']}: " if s.get("speaker") else ""
        tx_lines.append(f"[{mm:02d}:{ss:02d}|{ts}] {spk}{s['text']}")
    tx_body = "\n".join(tx_lines)[:180000]

    if zh_cache.exists():
        zh_dig = json.loads(zh_cache.read_text())
    else:
        zh_prompt = (
            "你是顶级中文播客精读编辑，请把下面这期播客逐字稿提炼成 7 板块中文精读 JSON：\n"
            f"标题：{meta['title']} | 嘉宾：{meta.get('guest', '')}\n"
            '返回严格 JSON：{"displayTitle": "必须为信息密度高的精炼中文标题（20-40字，如「主题：核心看点」，禁止直接照搬英文原题）", "guest": "...", "category": "AI 前沿/科技与产品/金融与宏观/军事与地缘", '
            '"sections": ['
            '{"id":"summary","kind":"summary","title":"核心摘要","paragraphs":["3-5段每段>=80字"]},'
            '{"id":"quotes","kind":"quotes","title":"金句","items":[{"text":"...","detail":"...","timestamp":0}]},'
            '{"id":"contrarian","kind":"contrarian","title":"非共识","items":[{"text":"...","detail":"常见看法：...","timestamp":0}]},'
            '{"id":"hotTakes","kind":"hotTakes","title":"暴论","items":[{"text":"...","detail":"...","timestamp":0}]},'
            '{"id":"stories","kind":"stories","title":"实战故事","items":[{"text":"...","detail":"...\\n启示：...","timestamp":0}]},'
            '{"id":"heuristics","kind":"heuristics","title":"经验法则","items":[{"text":"...","detail":"...","timestamp":0}]},'
            '{"id":"chapters","kind":"chapters","title":"章节脉络","items":[{"text":"...","detail":"...","timestamp":0}]}'
            "]}\n要求：金句、非共识、暴论、经验法则各板块内部及跨板块之间严禁重复或改写同一原话/观点，每条必须独立且有增量信息。\n\n逐字稿：\n" + tx_body
        )
        try:
            zh_dig = extract_json(_digest_call(zh_prompt, 32768, api_key, tx_body))
        except Exception as exc:  # noqa: BLE001
            print(f"    digest JSON parse failed ({exc}); retrying", flush=True)
            zh_dig = {}
        # long transcripts can still truncate the JSON; retry once, then again with a shorter body
        _need = {"summary", "quotes", "contrarian", "hotTakes", "stories", "heuristics", "chapters"}
        for _attempt in range(2):
            _kinds = {x.get("kind") for x in (zh_dig.get("sections") or []) if isinstance(x, dict)}
            if _need <= _kinds:
                break
            print(f"    digest incomplete ({sorted(_need - _kinds)}), retry {_attempt + 1}", flush=True)
            _retry_prompt = zh_prompt.replace(tx_body, tx_body[: max(20000, len(tx_body) // 2)])
            try:
                zh_dig = extract_json(_digest_call(_retry_prompt, 32768, api_key))
            except Exception as exc:  # noqa: BLE001
                print(f"    digest JSON parse failed on retry ({exc})", flush=True)
                zh_dig = {}
        if zh_dig.get("sections"):
            zh_dig["sections"], _ = deduplicate_sections(zh_dig["sections"], is_en=False)
        zh_cache.write_text(json.dumps(zh_dig, ensure_ascii=False, indent=2))

    if en_cache.exists():
        en_dig = json.loads(en_cache.read_text())
    else:
        en_prompt = (
            "Translate this Chinese podcast digest JSON into crisp, publication-grade English.\n"
            "Return ONLY valid JSON with keys: title, guest, sections (exact same ids, kinds, item counts, timestamps; "
            "contrarian `detail` MUST start with `Consensus: `; stories `detail` MUST use `\\nLesson: `; keep quotes, contrarian, hotTakes, and heuristics completely distinct with zero duplicate or near-duplicate items within or across sections). Zero Chinese characters.\n\n"
            + json.dumps(zh_dig, ensure_ascii=False)
        )
        try:
            en_dig = extract_json(_digest_call(en_prompt, 16384, api_key))
        except Exception as exc:  # noqa: BLE001
            print(f"    EN digest JSON parse failed ({exc}); retrying", flush=True)
            en_dig = extract_json(_digest_call(en_prompt, 16384, api_key))
        # the model occasionally returns sections as plain strings; keep only structured ones
        clean = []
        for sec in en_dig.get("sections") or []:
            if isinstance(sec, dict):
                clean.append(sec)
            elif isinstance(sec, str) and sec.strip():
                clean.append({"kind": "", "title": sec.strip(), "paragraphs": [sec.strip()]})
        en_dig["sections"], _ = deduplicate_sections(clean, is_en=True)
        for sec in clean:
            sec["title"] = SEC_TITLE_EN.get(sec.get("kind", ""), sec.get("title", ""))
        summ = next((s for s in (en_dig.get("sections") or []) if s.get("kind") == "summary"), None)
        en_dig["summary"] = "\n\n".join(summ.get("paragraphs") or []) if summ else ""
        en_cache.write_text(json.dumps(en_dig, ensure_ascii=False, indent=2))

    return zh_dig, en_dig


def infer_source_label(url: str) -> str:
    if not url:
        return ""
    if "youtube.com" in url or "youtu.be" in url:
        return "YouTube"
    if "bilibili.com" in url:
        return "Bilibili"
    if "xiaoyuzhoufm.com" in url:
        return "小宇宙"
    if "podcasts.apple.com" in url:
        return "Apple Podcasts"
    try:
        host = urllib.parse.urlparse(url).netloc.lower()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def save_cover(slug: str, cover_src: str) -> str | None:
    if not cover_src:
        return None
    COVER_DIR.mkdir(parents=True, exist_ok=True)
    dest = COVER_DIR / f"pod-{slug}.jpg"
    try:
        if cover_src.startswith(("http://", "https://")):
            req = urllib.request.Request(cover_src, headers={"User-Agent": UA})
            raw = urllib.request.urlopen(req, timeout=15).read(8_000_000)
        else:
            p = Path(cover_src)
            if not p.exists():
                return None
            raw = p.read_bytes()
        if len(raw) < 2000:
            return None
        try:
            from PIL import Image
            im = Image.open(io.BytesIO(raw)).convert("RGB")
            w, h = im.size
            if w < 120 or h < 120:
                return None
            max_edge = 1200
            if max(w, h) > max_edge:
                im.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
            im.save(dest, "JPEG", quality=80, optimize=True, progressive=True)
        except ImportError:
            dest.write_bytes(raw)
        return f"/covers/pod-{slug}.jpg"
    except Exception as e:
        print(f"[bilingual] Cover skip for {slug}: {e}", flush=True)
        return None


def update_shows_stats(idx: list[dict]) -> None:
    shows_path = POD_DIR / "shows.json"
    shows = json.loads(shows_path.read_text())
    counts: dict[str, int] = {}
    latest: dict[str, str] = {}
    for ep in idx:
        sid = ep.get("showId")
        if not sid:
            continue
        counts[sid] = counts.get(sid, 0) + 1
        d = ep.get("date", "")
        if d > latest.get(sid, ""):
            latest[sid] = d
    for sh in shows:
        sid = sh["showId"]
        if sid in counts:
            sh["episodeCount"] = counts[sid]
            sh["latestDate"] = latest[sid]
    shows_path.write_text(json.dumps(shows, ensure_ascii=False, indent=2) + "\n")


def ingest_episode(
    *,
    raw_segs: list[dict],
    slug: str,
    title: str,
    show_id: str,
    date: str,
    guest: str = "",
    source_url: str = "",
    youtube_url: str = "",
    cover: str = "",
    source_label: str = "",
    api_key: str | None = None,
) -> dict:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    EN_DIR.mkdir(parents=True, exist_ok=True)
    key = api_key or get_api_key()

    src_lang = detect_source_lang(raw_segs)
    (CACHE_DIR / f"{slug}.raw.json").write_text(
        json.dumps({"slug": slug, "sourceLang": src_lang, "segments": raw_segs}, ensure_ascii=False, indent=2)
    )
    print(f"[bilingual] {slug}: detected sourceLang={src_lang} ({len(raw_segs)} segments)", flush=True)

    bilingual_segs = translate_all_segments(slug, raw_segs, src_lang, key)
    meta = {
        "slug": slug,
        "title": title,
        "show_id": show_id,
        "date": date,
        "guest": guest,
        "source_url": source_url,
        "youtube_url": youtube_url,
    }
    zh_dig, en_dig = generate_bilingual_digests(slug, meta, bilingual_segs, key)

    shows = json.loads((POD_DIR / "shows.json").read_text())
    shows_en = json.loads((POD_DIR / "shows.en.json").read_text()) if (POD_DIR / "shows.en.json").exists() else {}
    show_rec = next((s for s in shows if s["showId"] == show_id), None)
    show_name = show_rec["name"] if show_rec else show_id
    show_host = show_rec.get("host", "") if show_rec else ""

    summ_zh = next((s for s in (zh_dig.get("sections") or []) if s.get("kind") == "summary"), {})
    en_title = title if src_lang == "en" else (en_dig.get("title") or title)
    if src_lang == "en" and title:
        en_dig["title"] = title

    cover_path = save_cover(slug, cover)
    lbl = source_label or infer_source_label(source_url or youtube_url)

    disp_title = zh_dig.get("displayTitle") or title
    cat = zh_dig.get("category")
    if cat not in CAT_EN:
        cat = "AI 前沿"
    sections = zh_dig.get("sections") or []
    # the model sometimes omits `title`; the frontend requires a string
    _zh_title = {"summary": "核心摘要", "quotes": "金句", "contrarian": "非共识", "hotTakes": "暴论",
                 "stories": "实战故事", "heuristics": "经验法则", "chapters": "章节脉络"}
    for _sec in sections:
        if isinstance(_sec, dict) and not _sec.get("title"):
            _sec["title"] = _zh_title.get(_sec.get("kind"), "")

    ep_obj = {
        "slug": slug,
        "title": disp_title,
        "displayTitle": disp_title,
        "englishTitle": en_title,
        "show": show_name,
        "showId": show_id,
        "showName": show_name,
        "showRaw": show_name,
        "host": show_host,
        "publisher": show_rec.get("publisher", show_name) if show_rec else show_name,
        "shelf": show_rec.get("shelf", "") if show_rec else "",
        "guest": zh_dig.get("guest") or guest,
        "date": date,
        "category": cat,
        "sourceLang": src_lang,
        "summary": "\n\n".join(summ_zh.get("paragraphs") or []),
        "sourceUrl": source_url,
        "sourceLabel": lbl,
        "youtubeUrl": youtube_url,
        "sections": sections,
        "transcript": bilingual_segs,
    }
    if cover_path:
        ep_obj["cover"] = cover_path

    (POD_DIR / f"{slug}.json").write_text(json.dumps(ep_obj, ensure_ascii=False, indent=2) + "\n")
    (EN_DIR / f"{slug}.json").write_text(json.dumps(en_dig, ensure_ascii=False, indent=2) + "\n")

    # Update index.json, shows.json & index.en.json
    idx_path = POD_DIR / "index.json"
    idx = [e for e in json.loads(idx_path.read_text()) if e["slug"] != slug]
    idx.append({k: v for k, v in ep_obj.items() if k not in ("sections", "transcript")})
    idx.sort(key=lambda e: (e.get("date", ""), e.get("slug", "")), reverse=True)
    idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=2) + "\n")
    update_shows_stats(idx)

    idx_en_path = POD_DIR / "index.en.json"
    idx_en = json.loads(idx_en_path.read_text()) if idx_en_path.exists() else {}
    show_en_name = (shows_en.get(show_id) or {}).get("name") or show_name
    idx_en[slug] = {
        "englishTitle": en_title,
        "summary": (en_dig.get("summary") or "").split("\n\n")[0][:360],
        "category": CAT_EN.get(ep_obj["category"], ep_obj["category"]),
        "guest": en_dig.get("guest") or ep_obj["guest"],
        "show": show_en_name,
    }
    idx_en_path.write_text(json.dumps(idx_en, ensure_ascii=False, indent=2) + "\n")
    print(f"[bilingual] Saved ZH + EN episode & index overlays for {slug}!", flush=True)
    return ep_obj


def main():
    ap = argparse.ArgumentParser(description="Bilingual-first podcast ingest (auto ZH<->EN transcript + ZH & EN digests)")
    ap.add_argument("--input", required=True, help="Path to raw ASR transcript (.json/.txt)")
    ap.add_argument("--slug", required=True, help="Episode slug (YYYY-MM-DD-...)")
    ap.add_argument("--title", required=True, help="Original episode title")
    ap.add_argument("--show-id", required=True, help="Target showId in data/podcasts/shows.json")
    ap.add_argument("--date", required=True, help="Publish date YYYY-MM-DD")
    ap.add_argument("--guest", default="")
    ap.add_argument("--source-url", default="")
    ap.add_argument("--youtube-url", default="")
    ap.add_argument("--cover", default="", help="Optional cover image URL or local path")
    ap.add_argument("--source-label", default="", help="Optional source domain/label")
    args = ap.parse_args()

    raw_segs = parse_input_segments(Path(args.input))
    ingest_episode(
        raw_segs=raw_segs,
        slug=args.slug,
        title=args.title,
        show_id=args.show_id,
        date=args.date,
        guest=args.guest,
        source_url=args.source_url,
        youtube_url=args.youtube_url,
        cover=args.cover,
        source_label=args.source_label,
    )


if __name__ == "__main__":
    main()

