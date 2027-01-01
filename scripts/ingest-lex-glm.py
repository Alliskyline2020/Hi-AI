#!/usr/bin/env python3
"""
Ingest official-transcript episodes from https://lexfridman.com/podcast/
using Zhipu GLM (glm-5.3-flash, max concurrency 2):
  1. Scrape episode catalog + official speaker-labeled, timestamped transcripts.
  2. Skip episodes already in data/podcasts/index.json (by YouTube ID or #NNN).
  3. Download episode cover art to public/covers/pod-<slug>.jpg.
  4. Translate every transcript segment to Chinese (bilingual: text=zh, original=en)
     with incremental caching under .sync/lex-cache/.
  5. Generate 7-section gold-standard Chinese digest (北大张涛公开课 template,
     uncapped contrarian density) via glm-5.3-flash.
  6. Write data/podcasts/<slug>.json, upsert index.json & shows.json (under lex-fridman-cn).
"""

import argparse
import concurrent.futures
import html as htmllib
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
from dedup_sections import deduplicate_sections, find_section_duplicates
from glm_endpoint import resolve_glm_chat_url, resolve_glm_model

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
COVER_DIR = ROOT / "public" / "covers"
SYNC_DIR = ROOT / ".sync"
CACHE_DIR = SYNC_DIR / "lex-cache"
STATE_FILE = SYNC_DIR / "lex-state.json"
KEY_FILE = SYNC_DIR / ".glm_key"

GLM_URL = resolve_glm_chat_url()
MODEL = resolve_glm_model()
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

CATEGORIES = ["AI 前沿", "科技与产品", "金融与宏观", "军事与地缘"]
SHOW_META = {
    "show": "Lex Fridman Podcast",
    "showId": "lex-fridman-cn",
    "showName": "Lex Fridman Podcast",
    "showRaw": "Lex Fridman Podcast",
    "host": "Lex Fridman",
    "publisher": "Lex Fridman",
    "shelf": "科技媒体与长访谈",
}

API_SEM = threading.Semaphore(2)
PRINT_LOCK = threading.Lock()


def log(msg: str):
    with PRINT_LOCK:
        print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def get_api_key() -> str:
    k = os.environ.get("GLM_API_KEY", "").strip()
    if k:
        return k
    if KEY_FILE.exists():
        return KEY_FILE.read_text().strip()
    raise RuntimeError("Missing GLM_API_KEY env var or .sync/.glm_key")


def http_get(url: str, timeout: int = 25) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    raise RuntimeError("unreachable")


class ContentFilterError(RuntimeError):
    pass


def call_glm(messages, *, max_tokens: int = 16384, temperature: float = 0.2, json_mode: bool = True, api_key: str) -> str:
    payload = {
        "model": MODEL,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": True,
        "thinking": {"type": "disabled"},
    }
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    last_err = None
    for attempt in range(6):
        with API_SEM:
            req = urllib.request.Request(
                GLM_URL,
                data=data,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
            )
            try:
                chunks = []
                with urllib.request.urlopen(req, timeout=90) as resp:
                    for raw_line in resp:
                        line = raw_line.decode("utf-8", "ignore").strip()
                        if not line.startswith("data: ") or line == "data: [DONE]":
                            continue
                        ev = json.loads(line[6:])
                        if ev.get("error"):
                            err_s = json.dumps(ev["error"], ensure_ascii=False)
                            if '"1301"' in err_s or "敏感" in err_s:
                                raise ContentFilterError(err_s)
                            raise RuntimeError(err_s)
                        delta = (ev.get("choices") or [{}])[0].get("delta", {})
                        # Use only visible content; ignore reasoning_content.
                        if delta.get("content"):
                            chunks.append(delta["content"])
                content = "".join(chunks).strip()
                if not content:
                    raise ValueError("Empty streamed content")
                return content
            except ContentFilterError:
                raise
            except urllib.error.HTTPError as e:
                err_txt = e.read().decode("utf-8", "ignore")[:300]
                if '"1301"' in err_txt or "敏感" in err_txt:
                    raise ContentFilterError(err_txt)
                last_err = f"HTTP {e.code}: {err_txt}"
                wait = min(60, 4 * (2 ** attempt)) if e.code in (429, 500, 502, 503, 504) else 3
                log(f"  GLM retry {attempt+1}/6 ({last_err}), sleep {wait}s")
                time.sleep(wait)
            except Exception as e:
                last_err = str(e)
                wait = min(40, 3 * (2 ** attempt))
                log(f"  GLM retry {attempt+1}/6 ({last_err}), sleep {wait}s")
                time.sleep(wait)
    raise RuntimeError(f"GLM failed after retries: {last_err}")


def extract_json(text: str):
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        try:
            from json_repair import repair_json
            return json.loads(repair_json(text))
        except Exception:
            m = re.search(r"\{[\s\S]*\}", text)
            if m:
                return json.loads(m.group(0))
            raise


def scrape_catalog() -> list[dict]:
    raw = http_get("https://lexfridman.com/podcast/", timeout=25).decode("utf-8", "ignore")
    eps = []
    seen_tx = set()
    for m in re.finditer(r'href="(https://lexfridman\.com/[a-z0-9-]+-transcript)/?"', raw):
        tx_url = m.group(1)
        if tx_url in seen_tx:
            continue
        seen_tx.add(tx_url)
        ctx = raw[max(0, m.start() - 1800) : m.end() + 200]
        yt_m = re.findall(r'youtube\.com/watch\?v=([A-Za-z0-9_-]{11})', ctx)
        yt_id = yt_m[-1] if yt_m else ""
        ep_m = re.findall(r'href="(https://lexfridman\.com/[a-z0-9-]+/?)"', ctx)
        ep_urls = [u for u in ep_m if not u.endswith("-transcript") and u.rstrip("/") != "https://lexfridman.com/podcast"]
        ep_url = ep_urls[-1] if ep_urls else tx_url.replace("-transcript", "")
        thumb_m = re.findall(r'<img[^>]+src="(https://lexfridman\.com/files/thumbs_ai_podcast/[^"]+)"', ctx)
        thumb = thumb_m[-1] if thumb_m else (f"https://i.ytimg.com/vi/{yt_id}/hqdefault.jpg" if yt_id else "")
        person_m = re.findall(r'<div class="vid-person">([^<]*)</div>', ctx)
        person = htmllib.unescape(person_m[-1].strip()) if person_m else ""
        tag_m = re.findall(r'<div class="vid-tagline">\s*([^<]*?)\s*</div>', ctx)
        tagline = htmllib.unescape(tag_m[-1].strip()) if tag_m else ""
        eps.append({
            "tx_url": tx_url,
            "ep_url": ep_url,
            "yt_id": yt_id,
            "yt_url": f"https://www.youtube.com/watch?v={yt_id}" if yt_id else "",
            "thumb": thumb,
            "person": person,
            "tagline": tagline,
            "tx_slug": tx_url.rstrip("/").split("/")[-1].replace("-transcript", ""),
        })
    return eps


def fetch_transcript(item: dict) -> dict:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"{item['tx_slug']}.raw.json"
    if cache_path.exists():
        return json.loads(cache_path.read_text())

    raw = http_get(item["tx_url"], timeout=30).decode("utf-8", "ignore")
    title_m = re.search(r"<title>([^<]+)</title>", raw)
    full_title = htmllib.unescape(title_m.group(1)).strip() if title_m else item["person"]
    # Strip "Transcript for " prefix and " - Lex Fridman" suffix
    clean_title = re.sub(r"^Transcript for\s+", "", full_title)
    clean_title = re.sub(r"\s*[-–|]\s*Lex Fridman\s*$", "", clean_title).strip()
    ep_num_m = re.search(r"#(\d{1,4})\b", clean_title)
    ep_num = int(ep_num_m.group(1)) if ep_num_m else None

    pub_m = re.search(r'article:published_time"\s+content="([^"]+)"', raw) or re.search(r'"datePublished":"([^"]+)"', raw)
    date_str = pub_m.group(1)[:10] if pub_m else time.strftime("%Y-%m-%d")

    segs_raw = re.findall(
        r'<div class="ts-segment">\s*'
        r'<span class="ts-name">([^<]*)</span>\s*'
        r'<span class="ts-timestamp"><a href="[^"]*?t=(\d+)"[^>]*>([^<]*)</a>\s*</span>\s*'
        r'<span class="ts-text">([\s\S]*?)</span>\s*</div>',
        raw,
    )
    segments = []
    for spk, ts_s, _lbl, txt in segs_raw:
        spk_c = htmllib.unescape(re.sub(r"<[^>]+>", "", spk)).strip()
        txt_c = htmllib.unescape(re.sub(r"<[^>]+>", "", txt)).strip()
        txt_c = re.sub(r"\s+", " ", txt_c)
        if not txt_c:
            continue
        segments.append({
            "speaker": spk_c or "Lex Fridman",
            "timestamp": int(ts_s),
            "original": txt_c,
        })

    # Also grab YouTube ID from transcript timestamps if missing
    if not item["yt_id"]:
        yt_m = re.search(r"youtube\.com/watch\?v=([A-Za-z0-9_-]{11})", raw)
        if yt_m:
            item["yt_id"] = yt_m.group(1)
            item["yt_url"] = f"https://www.youtube.com/watch?v={yt_m.group(1)}"

    result = {
        **item,
        "englishTitle": clean_title,
        "ep_num": ep_num,
        "date": date_str,
        "segments": segments,
    }
    cache_path.write_text(json.dumps(result, ensure_ascii=False))
    return result


def existing_index_keys() -> tuple[set[str], set[int]]:
    idx_path = POD_DIR / "index.json"
    idx = json.loads(idx_path.read_text()) if idx_path.exists() else []
    yt_ids = set()
    ep_nums = set()
    for e in idx:
        for f in ("youtubeUrl", "sourceUrl"):
            v = e.get(f) or ""
            m = re.search(r"(?:v=|youtu\.be/)([A-Za-z0-9_-]{11})", v)
            if m:
                yt_ids.add(m.group(1))
        if "lex" in (e.get("showId") or "").lower() or "lex" in (e.get("showName") or "").lower():
            for f in ("displayTitle", "title", "englishTitle", "slug"):
                m = re.search(r"(?:#|lex-fridman-)(\d{2,4})\b", e.get(f) or "", re.I)
                if m:
                    ep_nums.add(int(m.group(1)))
    return yt_ids, ep_nums


def download_cover(slug: str, thumb_url: str, yt_id: str) -> str | None:
    COVER_DIR.mkdir(parents=True, exist_ok=True)
    out = COVER_DIR / f"pod-{slug}.jpg"
    if out.exists() and out.stat().st_size > 2000:
        return f"/covers/pod-{slug}.jpg"
    urls = [u for u in (thumb_url, f"https://i.ytimg.com/vi/{yt_id}/hqdefault.jpg" if yt_id else "") if u]
    for u in urls:
        try:
            data = http_get(u, timeout=15)
            if len(data) > 2000:
                out.write_bytes(data)
                return f"/covers/pod-{slug}.jpg"
        except Exception:
            continue
    return None


def translate_segments(raw_ep: dict, api_key: str) -> list[dict]:
    """Translate all English segments into Chinese in batched calls with caching."""
    tr_path = CACHE_DIR / f"{raw_ep['tx_slug']}.tr.json"
    translated: dict[str, str] = json.loads(tr_path.read_text()) if tr_path.exists() else {}
    segs = raw_ep["segments"]

    # Build batches of ~7500 chars / max 30 segments
    batches = []
    cur = []
    cur_chars = 0
    for i, s in enumerate(segs):
        if str(i) in translated and translated[str(i)].strip():
            continue
        seg_len = len(s["original"])
        if cur and (cur_chars + seg_len > 7500 or len(cur) >= 30):
            batches.append(cur)
            cur = []
            cur_chars = 0
        cur.append((i, s))
        cur_chars += seg_len
    if cur:
        batches.append(cur)

    if batches:
        log(f"  Translating {sum(len(b) for b in batches)}/{len(segs)} segments in {len(batches)} batches...")
        tr_lock = threading.Lock()

        def run_batch(batch):
            if DEADLINE and time.time() >= DEADLINE:
                return
            blocks_in = "\n\n".join(f"<<<SEG {i}>>>\n{s['original']}" for i, s in batch)
            prompt = (
                "你是专业中英播客译者。请把下面每个 <<<SEG 序号>>> 后的英文播客逐字稿精准、自然地翻译成简体中文。\n"
                "要求：\n"
                "1. 忠实原意，口语自然流畅，保留专有名词/技术术语/人名（必要时括号保留英文）。\n"
                "2. 不要省略内容，不要合并或拆分段落，严格按原序号输出：\n"
                "<<<SEG 序号>>>\n"
                "中文译文\n"
                "3. 只输出上述标记与译文，不要输出任何额外解释。\n\n"
                + blocks_in
            )
            for retry in range(3):
                try:
                    raw_out = call_glm(
                        [{"role": "user", "content": prompt}],
                        max_tokens=16384,
                        temperature=0.15,
                        json_mode=False,
                        api_key=api_key,
                    )
                except ContentFilterError:
                    if len(batch) > 1:
                        mid = len(batch) // 2
                        log(f"    content filter 1301 on batch({len(batch)}), bisecting into {mid}+{len(batch)-mid}")
                        run_batch(batch[:mid])
                        run_batch(batch[mid:])
                        return
                    i, s = batch[0]
                    log(f"    content filter 1301 on single seg {i}, keeping original English")
                    with tr_lock:
                        translated[str(i)] = s["original"]
                        tr_path.write_text(json.dumps(translated, ensure_ascii=False))
                    return
                got = {}
                for m in re.finditer(r"<<<SEG\s+(\d+)>>>\s*([\s\S]*?)(?=<<<SEG\s+\d+>>>|\Z)", raw_out):
                    txt = m.group(2).strip()
                    if txt:
                        got[str(int(m.group(1)))] = txt
                if len(got) >= max(1, int(len(batch) * 0.85)):
                    with tr_lock:
                        translated.update(got)
                        tr_path.write_text(json.dumps(translated, ensure_ascii=False))
                    return
                log(f"    batch tag parse retry {retry+1}: got {len(got)}/{len(batch)}")
            # Fallback: translate remaining individually if batch failed
            for i, s in batch:
                if str(i) in translated or (DEADLINE and time.time() >= DEADLINE):
                    continue
                p2 = f"把下面英文播客片段准确翻译成简体中文，只输出译文，不要任何解释：\n\n{s['original']}"
                try:
                    zh = call_glm([{"role": "user", "content": p2}], max_tokens=4096, temperature=0.15, json_mode=False, api_key=api_key).strip()
                except ContentFilterError:
                    log(f"    content filter 1301 on single seg {i}, keeping original English")
                    zh = s["original"]
                if zh:
                    with tr_lock:
                        translated[str(i)] = zh
                        tr_path.write_text(json.dumps(translated, ensure_ascii=False))

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            futs = [pool.submit(run_batch, b) for b in batches]
            for f in concurrent.futures.as_completed(futs):
                f.result()

    if DEADLINE and time.time() >= DEADLINE:
        missing = sum(1 for i in range(len(segs)) if str(i) not in translated)
        if missing > 0:
            raise TimeoutError(f"Time budget reached with {missing}/{len(segs)} segs remaining (cached)")

    # Fill any tiny stragglers if missing
    out_segs = []
    for i, s in enumerate(segs):
        zh = translated.get(str(i), "").strip() or s["original"]
        out_segs.append({
            "speaker": s["speaker"],
            "text": zh,
            "original": s["original"],
            "timestamp": s["timestamp"],
        })
    return out_segs


def fmt_clock(sec: int) -> str:
    h, rem = divmod(max(0, int(sec)), 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def build_digest_transcript(segs: list[dict], max_chars: int = 240000) -> str:
    """Format timestamped transcript for digest generation; evenly sample if ultra-long."""
    lines = [f"[{fmt_clock(s['timestamp'])}|{s['timestamp']}] {s['speaker']}: {s['original']}" for s in segs]
    joined = "\n".join(lines)
    if len(joined) <= max_chars:
        return joined
    # Evenly keep lines to stay under max_chars while covering 100% of timeline
    ratio = max_chars / len(joined)
    kept = []
    acc = 0.0
    for ln in lines:
        acc += ratio
        if acc >= 1.0:
            kept.append(ln)
            acc -= 1.0
    return "\n".join(kept)


def validate_digest(d: dict) -> list[str]:
    errs = []
    if not d.get("displayTitle"):
        errs.append("missing displayTitle")
    if d.get("category") not in CATEGORIES:
        errs.append(f"invalid category: {d.get('category')}")
    secs = d.get("sections") or []
    by_kind = {s.get("kind"): s for s in secs if isinstance(s, dict)}
    need = ["summary", "quotes", "contrarian", "hotTakes", "stories", "heuristics", "chapters"]
    for k in need:
        if k not in by_kind:
            errs.append(f"missing section {k}")
    summ = by_kind.get("summary", {})
    paras = [p for p in (summ.get("paragraphs") or []) if isinstance(p, str) and len(p.strip()) >= 40]
    if len(paras) < 3:
        errs.append(f"summary paragraphs < 3 ({len(paras)})")
    contra = by_kind.get("contrarian", {}).get("items") or []
    if len(contra) < 8:
        errs.append(f"contrarian < 8 ({len(contra)})")
    for it in contra:
        if not (it.get("detail") or "").startswith("常见看法："):
            errs.append("contrarian detail missing 常见看法：")
            break
    stories = by_kind.get("stories", {}).get("items") or []
    if len(stories) < 4:
        errs.append(f"stories < 4 ({len(stories)})")
    for it in stories:
        if "\n启示：" not in (it.get("detail") or ""):
            errs.append("story detail missing \\n启示：")
            break
    return errs


def generate_digest(raw_ep: dict, api_key: str) -> dict:
    dig_path = CACHE_DIR / f"{raw_ep['tx_slug']}.digest.json"
    if dig_path.exists():
        cached = json.loads(dig_path.read_text())
        if not validate_digest(cached):
            return cached

    tx_text = build_digest_transcript(raw_ep["segments"])
    char_len = sum(len(s["original"]) for s in raw_ep["segments"])
    target_contra = "14–22 条" if char_len > 150000 else ("12–18 条" if char_len > 70000 else "9–14 条")

    prompt = f"""你是顶级中文播客精读编辑，请把下面这期 Lex Fridman 播客完整英文逐字稿提炼成「北大张涛公开课」风格的深度中文精读 JSON。

节目信息：
- 英文原标题：{raw_ep['englishTitle']}
- 嘉宾：{raw_ep['person']} {('(' + raw_ep['tagline'] + ')') if raw_ep['tagline'] else ''}
- 期号：{('#' + str(raw_ep['ep_num'])) if raw_ep['ep_num'] else '无'}
- 逐字稿总长度：约 {char_len} 英文字符

必须严格返回以下 JSON 结构（所有内容用精准、有洞察的简体中文，严禁空话套话）：
{{
  "displayTitle": "中文精读标题（信达雅，若有期号末尾附 | Lex Fridman 播客 #期号）",
  "guest": "嘉宾姓名与简短身份（中文，保留英文原名）",
  "category": "必须从这4个里选一个：AI 前沿 / 科技与产品 / 金融与宏观 / 军事与地缘",
  "sections": [
    {{
      "id": "summary", "kind": "summary", "title": "核心摘要",
      "paragraphs": ["3到5段扎实连贯的中文摘要，每段至少80字，覆盖全片主线、核心论点与关键结论"]
    }},
    {{
      "id": "quotes", "kind": "quotes", "title": "金句",
      "items": [
        {{"text": "凝练有力的中文金句（忠于原话）", "detail": "一句话说明语境或背景（写明说话人）", "timestamp": 123}}
      ]
    }},
    {{
      "id": "contrarian", "kind": "contrarian", "title": "非共识",
      "items": [
        {{"text": "讲者/嘉宾真正反共识的判断与论据", "detail": "常见看法：大众或行业普遍默认的前提或做法", "timestamp": 456}}
      ]
    }},
    {{
      "id": "hotTakes", "kind": "hotTakes", "title": "暴论",
      "items": [
        {{"text": "犀利、有争议性的一句话论断", "detail": "背后的论据与语境", "timestamp": 789}}
      ]
    }},
    {{
      "id": "stories", "kind": "stories", "title": "实战故事",
      "items": [
        {{"text": "故事标题", "detail": "具体人物、时间、细节与经过（100字左右）\\n启示：提炼出的可复用洞见", "timestamp": 1011}}
      ]
    }},
    {{
      "id": "heuristics", "kind": "heuristics", "title": "经验法则",
      "items": [
        {{"text": "可执行的方法论/心智模型标题", "detail": "具体做法与适用边界", "timestamp": 1213}}
      ]
    }},
    {{
      "id": "chapters", "kind": "chapters", "title": "章节脉络",
      "items": [
        {{"text": "章节主题", "detail": "本节核心讨论内容简述", "timestamp": 0}}
      ]
    }}
  ]
}}

质量硬标准：
1. 非共识（contrarian）不要压低条数，本集请充分挖掘 {target_contra}；每条 detail 必须以「常见看法：」开头，严禁机械模板。
2. 金句 12–18 条，暴论 8–14 条，实战故事 8–14 个（每条 detail 必须包含 `\\n启示：`），经验法则 10–16 条，章节脉络 10–18 章（按时间递增）。
3. 每条 item 的 timestamp 必须是整数秒数，取自逐字稿中 `[MM:SS|秒数]` 的真实秒数。
4. 每条 detail 精炼凝练（故事 80–120 字，其余 30–60 字），务必完整输出全部 7 个板块（不要中途截断）。
5. 严格去重：金句（quotes）、非共识（contrarian）、暴论（hotTakes）、经验法则（heuristics）各板块内部以及跨板块之间严禁重复或同义改写同一观点/原话，每条必须对应逐字稿中不同的切入点或语句。

完整逐字稿：
{tx_text}
"""
    def make_prompt(body_text: str) -> str:
        return prompt_header + body_text

    prompt_header = prompt[:prompt.index(tx_text)]
    cur_tx = tx_text

    def summarize_safe_chunks(text: str) -> str:
        lines = text.splitlines()
        chunks, cur, cur_len = [], [], 0
        for ln in lines:
            if cur and cur_len + len(ln) > 12000:
                chunks.append("\n".join(cur))
                cur, cur_len = [], 0
            cur.append(ln)
            cur_len += len(ln) + 1
        if cur:
            chunks.append("\n".join(cur))

        def summarize_one(chunk: str, depth: int = 0) -> str:
            p = (
                "请用客观学术的简体中文，将以下英文播客片段提炼为详细要点（保留关键人物、故事细节、核心论点、反共识观点与原始时间戳 `[MM:SS|秒数]`，800-1200字）：\n\n"
                + chunk
            )
            try:
                return call_glm([{"role": "user", "content": p}], max_tokens=2048, temperature=0.2, json_mode=False, api_key=api_key)
            except ContentFilterError:
                clines = chunk.splitlines()
                if depth < 2 and len(clines) >= 4:
                    mid = len(clines) // 2
                    a = summarize_one("\n".join(clines[:mid]), depth + 1)
                    b = summarize_one("\n".join(clines[mid:]), depth + 1)
                    return "\n".join(x for x in (a, b) if x)
                return ""

        parts = []
        for idx, ch in enumerate(chunks):
            res = summarize_one(ch)
            if res:
                parts.append(f"=== Part {idx+1} ===\n{res}")
        return "\n\n".join(parts)

    last_errs = []
    used_safe_fallback = False
    for attempt in range(3):
        try:
            raw_out = call_glm(
                [{"role": "user", "content": make_prompt(cur_tx)}],
                max_tokens=24576,
                temperature=0.3 if attempt == 0 else 0.2,
                json_mode=True,
                api_key=api_key,
            )
        except ContentFilterError as cfe:
            if not used_safe_fallback:
                log(f"  Digest hit content filter 1301 on {raw_ep['tx_slug']}, building safe chunked summary...")
                used_safe_fallback = True
                cur_tx = summarize_safe_chunks(tx_text)
                if not cur_tx.strip():
                    raise RuntimeError(f"All digest chunks filtered by 1301: {cfe}")
                continue
            last_errs = [str(cfe)]
            log(f"  Digest content filter retry {attempt+1}/3: {cfe}")
            continue
        try:
            d = extract_json(raw_out)
            # Auto-repair minor formatting issues
            for s in d.get("sections") or []:
                if s.get("kind") == "contrarian":
                    for it in s.get("items") or []:
                        det = (it.get("detail") or "").strip()
                        if det and not det.startswith("常见看法："):
                            it["detail"] = "常见看法：" + re.sub(r"^(?:常见共识|主流看法|共识)[:：]\s*", "", det)
                if s.get("kind") == "stories":
                    for it in s.get("items") or []:
                        det = (it.get("detail") or "").strip()
                        if "\n启示：" not in det and "启示：" in det:
                            it["detail"] = det.replace("启示：", "\n启示：", 1)
                    valid_st = [it for it in (s.get("items") or []) if "\n启示：" in (it.get("detail") or "")]
                    if len(valid_st) >= 4:
                        s["items"] = valid_st
                for it in s.get("items") or []:
                    if "timestamp" in it and it["timestamp"] is not None:
                        try:
                            it["timestamp"] = int(it["timestamp"])
                        except Exception:
                            it["timestamp"] = 0
            if d.get("category") not in CATEGORIES:
                d["category"] = "AI 前沿"
            # If only trailing sections (e.g. heuristics/chapters) were truncated, fetch just those in a quick follow-up
            present = {s.get("kind") for s in (d.get("sections") or []) if isinstance(s, dict)}
            missing_tail = [k for k in ("heuristics", "chapters") if k not in present]
            if missing_tail and {"summary", "quotes", "contrarian"}.issubset(present):
                tail_prompt = (
                    f"根据下面这期 Lex Fridman 播客（{raw_ep['englishTitle']}）逐字稿，补齐缺失的板块：{', '.join(missing_tail)}。\n"
                    '只返回 JSON：{"sections": ['
                    '{"id": "heuristics", "kind": "heuristics", "title": "经验法则", "items": [{"text": "标题", "detail": "做法(30-50字)", "timestamp": 123}]},'
                    '{"id": "chapters", "kind": "chapters", "title": "章节脉络", "items": [{"text": "章节主题", "detail": "简述(30-50字)", "timestamp": 0}]}'
                    "]}（只输出缺失的板块，每板块 10-14 条，timestamp 为整数秒）。\n\n"
                    + tx_text[:180000]
                )
                try:
                    tail_obj = extract_json(call_glm([{"role": "user", "content": tail_prompt}], max_tokens=8192, temperature=0.2, json_mode=True, api_key=api_key))
                    tail_secs = (tail_obj.get("sections") if isinstance(tail_obj, dict) else tail_obj) or []
                    for ts in tail_secs:
                        if isinstance(ts, dict) and ts.get("kind") in missing_tail:
                            for it in ts.get("items") or []:
                                try:
                                    it["timestamp"] = int(it.get("timestamp") or 0)
                                except Exception:
                                    it["timestamp"] = 0
                            d["sections"].append(ts)
                except Exception as te:
                    log(f"  Tail-section fill error: {te}")
            if d.get("sections"):
                d["sections"], _dedup_rm = deduplicate_sections(d["sections"], is_en=False)
                if _dedup_rm:
                    log(f"  Deduplicated {len(_dedup_rm)} overlapping items across ZH sections")
            errs = validate_digest(d)
            _core_dups = find_section_duplicates(d.get("sections") or [], is_en=False)
            if _core_dups:
                errs.append(f"core section duplicates remain ({len(_core_dups)})")
            if not errs:
                dig_path.write_text(json.dumps(d, ensure_ascii=False, indent=2))
                return d
            last_errs = errs
            log(f"  Digest validation retry {attempt+1}/3: {errs}")
        except Exception as e:
            last_errs = [str(e)]
            log(f"  Digest parse retry {attempt+1}/3: {e}")
    raise RuntimeError(f"Digest failed validation: {last_errs}")


INDEX_LOCK = threading.Lock()
GIT_LOCK = threading.Lock()


def upsert_index_and_shows(ep_obj: dict):
    with INDEX_LOCK:
        idx_path = POD_DIR / "index.json"
        shows_path = POD_DIR / "shows.json"
        idx = json.loads(idx_path.read_text())
        shows = json.loads(shows_path.read_text())

        meta = {
            "slug": ep_obj["slug"],
            "title": ep_obj["title"],
            "displayTitle": ep_obj["displayTitle"],
            "englishTitle": ep_obj.get("englishTitle", ""),
            "show": ep_obj["show"],
            "guest": ep_obj["guest"],
            "date": ep_obj["date"],
            "category": ep_obj["category"],
            "summary": ep_obj["summary"],
            "sourceUrl": ep_obj["sourceUrl"],
            "sourceLabel": ep_obj["sourceLabel"],
            "showId": SHOW_META["showId"],
            "showName": SHOW_META["showName"],
            "host": SHOW_META["host"],
            "publisher": SHOW_META["publisher"],
            "shelf": SHOW_META["shelf"],
            "showRaw": SHOW_META["showRaw"],
            "youtubeUrl": ep_obj.get("youtubeUrl", ""),
        }
        if ep_obj.get("cover"):
            meta["cover"] = ep_obj["cover"]

        pos = next((i for i, e in enumerate(idx) if e["slug"] == ep_obj["slug"]), None)
        if pos is not None:
            idx[pos] = {**idx[pos], **meta}
        else:
            idx.append(meta)

        idx.sort(key=lambda e: (e.get("date") or "", e.get("slug") or ""), reverse=True)

        for s in shows:
            rows = [e for e in idx if e.get("showId") == s["showId"]]
            s["episodeCount"] = len(rows)
            s["latestDate"] = max((r.get("date") or "" for r in rows), default="")

        idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=2) + "\n")
        shows_path.write_text(json.dumps(shows, ensure_ascii=False, indent=2) + "\n")


def git_publish(count: int, slugs: list[str]):
    with GIT_LOCK:
        try:
            log(f"Building and pushing batch of {count} episodes...")
            with INDEX_LOCK:
                subprocess.run(["npm", "run", "build"], cwd=ROOT, check=True)
                subprocess.run(["git", "add", "data/podcasts", "public/covers"], cwd=ROOT, check=True)
                diff_chk = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=ROOT)
                if diff_chk.returncode == 0:
                    log("Nothing staged to commit, skipping push.")
                    return
                msg = f"podcasts: ingest {count} Lex Fridman bilingual episodes ({slugs[0]} .. {slugs[-1]})"
                subprocess.run(["git", "commit", "-m", msg], cwd=ROOT, check=True)
            subprocess.run(["git", "push", "origin", "main"], cwd=ROOT, check=True)
            log("Pushed to origin/main!")
        except Exception as e:
            log(f"Publish WARNING (will retry next batch): {e}")


def process_one(raw_ep: dict, cover: str | None, api_key: str) -> dict:
    t0 = time.time()
    ep_num = raw_ep["ep_num"]
    slug_tail = f"lex-{ep_num}-{raw_ep['tx_slug']}" if ep_num else f"lex-{raw_ep['tx_slug']}"
    slug = f"{raw_ep['date']}-{slug_tail}"[:72].rstrip("-")
    log(f"Start {slug} ({len(raw_ep['segments'])} segs, {sum(len(s['original']) for s in raw_ep['segments'])} chars)")

    # Overlap digest generation and transcript translation on the shared 2-slot GLM semaphore
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ep_pool:
        dig_fut = ep_pool.submit(generate_digest, raw_ep, api_key)
        tr_fut = ep_pool.submit(translate_segments, raw_ep, api_key)
        digest = dig_fut.result()
        transcript = tr_fut.result()

    summ_sec = next(s for s in digest["sections"] if s["kind"] == "summary")
    summary_text = "\n\n".join(summ_sec["paragraphs"])

    ep_obj = {
        "slug": slug,
        "title": digest["displayTitle"],
        "displayTitle": digest["displayTitle"],
        "englishTitle": raw_ep["englishTitle"],
        "show": SHOW_META["show"],
        "showId": SHOW_META["showId"],
        "showName": SHOW_META["showName"],
        "showRaw": SHOW_META["showRaw"],
        "host": SHOW_META["host"],
        "publisher": SHOW_META["publisher"],
        "guest": digest.get("guest") or raw_ep["person"],
        "date": raw_ep["date"],
        "category": digest["category"],
        "summary": summary_text,
        "sourceUrl": raw_ep["ep_url"],
        "sourceLabel": "lexfridman.com",
        "youtubeUrl": raw_ep["yt_url"],
        "sections": digest["sections"],
        "transcript": transcript,
    }
    if cover:
        ep_obj["cover"] = cover

    (POD_DIR / f"{slug}.json").write_text(json.dumps(ep_obj, ensure_ascii=False, indent=2) + "\n")
    upsert_index_and_shows(ep_obj)

    # Bilingual-first: automatically emit English digest overlay + index.en.json in the same run
    try:
        import importlib.util
        spec = importlib.util.spec_from_file_location("en_ov", ROOT / "scripts" / "translate-en-overlays.py")
        en_ov = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(en_ov)
        en_dir = POD_DIR / "en"
        en_dir.mkdir(parents=True, exist_ok=True)
        shows_en = json.loads((POD_DIR / "shows.en.json").read_text()) if (POD_DIR / "shows.en.json").exists() else {}
        ep_en, idx_entry = en_ov.translate_episode(slug, shows_en, api_key)
        (en_dir / f"{slug}.json").write_text(json.dumps(ep_en, ensure_ascii=False, indent=2) + "\n")
        with INDEX_LOCK:
            idx_en_p = POD_DIR / "index.en.json"
            idx_en = json.loads(idx_en_p.read_text()) if idx_en_p.exists() else {}
            idx_en[slug] = idx_entry
            idx_en_p.write_text(json.dumps(idx_en, ensure_ascii=False, indent=2) + "\n")
    except Exception as en_err:
        log(f"  Warning: EN overlay generation deferred for {slug}: {en_err}")

    contra_n = len(next(s for s in digest["sections"] if s["kind"] == "contrarian")["items"])
    log(f"Done  {slug} in {time.time()-t0:.1f}s | contra={contra_n} | segs={len(transcript)} | cat={ep_obj['category']}")
    return {"slug": slug, "tx_slug": raw_ep["tx_slug"], "ep_num": ep_num, "contra": contra_n, "segs": len(transcript)}


DEADLINE: float = 0.0


def main():
    global DEADLINE
    import queue

    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="Max episodes to process (0 = all)")
    ap.add_argument("--batch-push", type=int, default=3, help="Commit & push every N episodes (0 = no push)")
    ap.add_argument("--max-minutes", type=float, default=0, help="Graceful stop after N minutes (0 = unlimited)")
    ap.add_argument("--skip-existing", action="store_true", default=True)
    args = ap.parse_args()
    DEADLINE = time.time() + args.max_minutes * 60 if args.max_minutes > 0 else 0.0

    api_key = get_api_key()
    SYNC_DIR.mkdir(parents=True, exist_ok=True)
    state = json.loads(STATE_FILE.read_text()) if STATE_FILE.exists() else {"completed": {}, "failed": {}}
    state_lock = threading.Lock()

    yt_ids, ep_nums = existing_index_keys()
    catalog = scrape_catalog()
    log(f"Scraped {len(catalog)} official-transcript episodes from lexfridman.com")

    todo = []
    for item in catalog:
        if item["tx_slug"] in state["completed"]:
            continue
        if item["yt_id"] and item["yt_id"] in yt_ids:
            continue
        todo.append(item)

    # Defer previously failed episodes (e.g. 1301-blocked) to the end of the queue
    todo.sort(key=lambda it: it["tx_slug"] in state["failed"])

    if args.limit > 0:
        todo = todo[: args.limit]
    log(f"Queue size: {len(todo)} episodes (pipelined: prefetch + 2-slot GLM overlap + async publish)")

    # Stage 1: Background prefetcher (transcripts + covers) so GLM workers never wait on network I/O
    ready_q: queue.Queue = queue.Queue(maxsize=6)
    SENTINEL = None

    def prefetcher():
        for item in todo:
            try:
                raw_ep = fetch_transcript(item)
                if raw_ep["ep_num"] and raw_ep["ep_num"] in ep_nums:
                    log(f"Skip #{raw_ep['ep_num']} ({item['tx_slug']}) — already in site")
                    with state_lock:
                        state["completed"][item["tx_slug"]] = {"skipped": True, "ep_num": raw_ep["ep_num"]}
                        STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2))
                    continue
                if not raw_ep["segments"]:
                    log(f"Skip {item['tx_slug']} — 0 segments found")
                    continue
                ep_num = raw_ep["ep_num"]
                slug_tail = f"lex-{ep_num}-{raw_ep['tx_slug']}" if ep_num else f"lex-{raw_ep['tx_slug']}"
                slug = f"{raw_ep['date']}-{slug_tail}"[:72].rstrip("-")
                cover = download_cover(slug, raw_ep["thumb"], raw_ep["yt_id"])
                ready_q.put((raw_ep, cover))
            except Exception as e:
                log(f"Prefetch ERROR on {item['tx_slug']}: {e}")
                with state_lock:
                    state["failed"][item["tx_slug"]] = f"prefetch: {e}"
                    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2))
        for _ in range(2):
            ready_q.put(SENTINEL)

    pf_thread = threading.Thread(target=prefetcher, daemon=True)
    pf_thread.start()

    # Stage 3: Async publisher pool (1 thread) so git build/push doesn't stall GLM workers
    pub_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    pub_futs = []
    batch_slugs: list[str] = []
    done_counter = [0]

    # Stage 2: 2 concurrent episode workers sharing API_SEM(2) so both GLM slots stay 100% saturated
    def worker():
        while True:
            if DEADLINE and time.time() >= DEADLINE:
                return
            entry = ready_q.get()
            if entry is SENTINEL:
                return
            raw_ep, cover = entry
            if DEADLINE and time.time() >= DEADLINE:
                return
            try:
                res = process_one(raw_ep, cover, api_key)
                to_push = None
                with state_lock:
                    state["completed"][raw_ep["tx_slug"]] = res
                    state["failed"].pop(raw_ep["tx_slug"], None)
                    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2))
                    if raw_ep["ep_num"]:
                        ep_nums.add(raw_ep["ep_num"])
                    done_counter[0] += 1
                    batch_slugs.append(res["slug"])
                    log(f"Progress: {done_counter[0]}/{len(todo)} (total done: {len(state['completed'])})")
                    if args.batch_push > 0 and len(batch_slugs) >= args.batch_push:
                        to_push = list(batch_slugs)
                        batch_slugs.clear()
                if to_push:
                    pub_futs.append(pub_pool.submit(git_publish, len(to_push), to_push))
            except TimeoutError as e:
                log(f"Paused {raw_ep['tx_slug']} cleanly: {e}")
                return
            except Exception as e:
                log(f"ERROR on {raw_ep['tx_slug']}: {e}")
                with state_lock:
                    state["failed"][raw_ep["tx_slug"]] = str(e)
                    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2))

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as w_pool:
        wfuts = [w_pool.submit(worker) for _ in range(2)]
        for f in wfuts:
            f.result()

    if not (DEADLINE and time.time() >= DEADLINE):
        pf_thread.join(timeout=5)
    if args.batch_push > 0 and batch_slugs:
        pub_futs.append(pub_pool.submit(git_publish, len(batch_slugs), list(batch_slugs)))
    for f in pub_futs:
        f.result()
    pub_pool.shutdown(wait=True)
    log("Wave complete!" if (DEADLINE and time.time() >= DEADLINE) else "All Lex Fridman episodes completed!")


if __name__ == "__main__":
    main()
