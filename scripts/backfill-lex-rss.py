#!/usr/bin/env python3
"""
Backfill missing Lex Fridman Podcast episodes from the official RSS feed
using faster-whisper + Zhipu GLM (glm-5.3-flash) bilingual pipeline.

Designed to run either locally or in parallel GitHub Actions matrix jobs,
writing per-episode artifacts into an output staging directory without
pushing from github-actions[bot].
"""

from __future__ import annotations

import argparse
import html as htmllib
import importlib.util
import json
import os
import re
import shutil
import sys
import tempfile
import time
import unicodedata
import urllib.request
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
EN_DIR = POD_DIR / "en"
COVER_DIR = ROOT / "public" / "covers"
RSS_URL = "https://lexfridman.com/feed/podcast/"
CATALOG_URL = "https://lexfridman.com/podcast/"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
CJK_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")


def load_bilingual_module():
    spec = importlib.util.spec_from_file_location(
        "ingest_bilingual", ROOT / "scripts" / "ingest-bilingual-podcast.py"
    )
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def http_get(url: str, timeout: int = 30) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}")


def download_file(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=180) as r, open(dest, "wb") as f:
                shutil.copyfileobj(r, f, length=1024 * 256)
            if dest.stat().st_size > 10000:
                return
        except Exception as e:
            print(f"[download] attempt {attempt+1} failed: {e}", flush=True)
            if attempt == 3:
                raise
            time.sleep(3 * (attempt + 1))


def norm_str(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


def slugify_part(text: str, max_len: int = 36) -> str:
    s = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:max_len].rstrip("-")
    return s or "episode"


def parse_catalog() -> tuple[dict, dict, dict]:
    raw = http_get(CATALOG_URL, timeout=30).decode("utf-8", "ignore")
    blocks = re.split(r'<div class="episode-item">', raw)[1:]
    by_url, by_num, by_title = {}, {}, {}
    for b in blocks:
        b = b[:2500]
        ep_m = re.search(r'href="(https://lexfridman\.com/[a-z0-9-]+/?)"[^>]*>Episode</a>', b)
        yt_m = re.search(r'youtube\.com/watch\?v=([A-Za-z0-9_-]{11})', b)
        num_m = re.search(r'<div class="ep-number">#(\d{1,4})</div>', b) or re.search(r'#(\d{1,4})\b', b[:400])
        person_m = re.search(r'<span class="ep-person">([^<]+)</span>', b)
        tag_m = re.search(r'<span class="ep-tagline">([^<]+)</span>', b)
        title_m = re.search(r'<div class="episode-title">\s*<a[^>]*>([\s\S]*?)</a>', b)
        entry = {
            "ep_num": int(num_m.group(1)) if num_m else None,
            "ep_url": ep_m.group(1).rstrip("/") if ep_m else "",
            "yt_id": yt_m.group(1) if yt_m else "",
            "person": htmllib.unescape(person_m.group(1).strip()) if person_m else "",
            "tagline": htmllib.unescape(tag_m.group(1).strip()) if tag_m else "",
            "title": htmllib.unescape(re.sub(r"<[^>]+>", "", title_m.group(1)).strip()) if title_m else "",
        }
        if entry["ep_url"]:
            by_url[entry["ep_url"]] = entry
        if entry["ep_num"] is not None:
            by_num[entry["ep_num"]] = entry
        if entry["title"]:
            by_title[norm_str(entry["title"])] = entry
    return by_url, by_num, by_title


def fetch_rss_episodes() -> list[dict]:
    rss_bytes = http_get(RSS_URL, timeout=45)
    root = ET.fromstring(rss_bytes)
    items = root.findall(".//item")
    ns = {"itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd"}
    by_url, by_num, by_title = parse_catalog()

    eps = []
    for idx, it in enumerate(items):
        title = (it.findtext("title") or "").strip()
        link = (it.findtext("link") or "").strip().rstrip("/")
        pub = (it.findtext("pubDate") or "").strip()
        enc = it.find("enclosure")
        audio_url = enc.attrib.get("url", "") if enc is not None else ""
        dur = (it.findtext("itunes:duration", namespaces=ns) or "").strip()
        img_el = it.find("itunes:image", namespaces=ns)
        img_url = img_el.attrib.get("href", "") if img_el is not None else ""
        try:
            date_str = parsedate_to_datetime(pub).strftime("%Y-%m-%d")
        except Exception:
            date_str = "2020-01-01"
        m = re.match(r"^#(\d{1,4})\s*[–—-]\s*(.*)$", title)
        ep_num = int(m.group(1)) if m else None
        clean_title = m.group(2).strip() if m else title
        cat = by_url.get(link) or (by_num.get(ep_num) if ep_num is not None else None) or by_title.get(norm_str(clean_title)) or {}
        person = cat.get("person") or (clean_title.split(":")[0].strip() if ":" in clean_title else "")
        tagline = cat.get("tagline", "")
        yt_id = cat.get("yt_id", "")
        cover_url = f"https://i.ytimg.com/vi/{yt_id}/hqdefault.jpg" if yt_id else img_url
        eps.append({
            "rss_idx": idx,
            "ep_num": ep_num,
            "title": title,
            "clean_title": clean_title,
            "date": date_str,
            "duration": dur,
            "audio_url": audio_url,
            "link": link or (f"https://www.youtube.com/watch?v={yt_id}" if yt_id else ""),
            "yt_id": yt_id,
            "yt_url": f"https://www.youtube.com/watch?v={yt_id}" if yt_id else "",
            "person": person,
            "tagline": tagline,
            "cover_url": cover_url,
        })
    return eps


def transcribe_and_merge(audio_path: Path, model_name: str = "base.en") -> list[dict]:
    from faster_whisper import WhisperModel

    threads = max(1, min(4, os.cpu_count() or 4))
    print(f"[asr] Loading faster-whisper model={model_name} threads={threads}...", flush=True)
    model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=threads)
    t0 = time.time()
    segments_iter, info = model.transcribe(
        str(audio_path),
        language="en",
        vad_filter=True,
        beam_size=1,
        condition_on_previous_text=False,
    )
    raw_segs = []
    for seg in segments_iter:
        txt = (seg.text or "").strip()
        if not txt:
            continue
        raw_segs.append({"start": float(seg.start), "end": float(seg.end), "text": txt})
        if len(raw_segs) % 500 == 0:
            print(f"[asr] {len(raw_segs)} raw segments ({int(seg.end)}s audio, {int(time.time()-t0)}s elapsed)", flush=True)

    print(f"[asr] Done: {len(raw_segs)} raw segments in {int(time.time()-t0)}s", flush=True)

    # Merge short ASR chunks into natural ~30s / ~420-char paragraphs (no invented speaker labels)
    merged: list[dict] = []
    buf_text: list[str] = []
    buf_start: int | None = None
    buf_chars = 0

    def flush():
        nonlocal buf_text, buf_start, buf_chars
        if buf_text and buf_start is not None:
            merged.append({"timestamp": buf_start, "text": " ".join(buf_text).strip()})
        buf_text = []
        buf_start = None
        buf_chars = 0

    for s in raw_segs:
        st = int(s["start"])
        if buf_start is None:
            buf_start = st
        buf_text.append(s["text"])
        buf_chars += len(s["text"]) + 1
        ends_sentence = s["text"][-1:] in ".!?"
        if (buf_chars >= 380 and ends_sentence) or buf_chars >= 520 or (st - buf_start >= 40 and ends_sentence):
            flush()
    flush()
    print(f"[asr] Merged into {len(merged)} coherent segments", flush=True)
    return merged


def ensure_lex_titles(ep_obj: dict, en_obj: dict, ep: dict) -> None:
    ep_num = ep["ep_num"]
    zh_suffix = f" | Lex Fridman 播客 #{ep_num}" if ep_num is not None else " | Lex Fridman 播客"
    en_suffix = f" | Lex Fridman Podcast #{ep_num}" if ep_num is not None else " | Lex Fridman Podcast"

    zh_title = (ep_obj.get("displayTitle") or ep_obj.get("title") or "").strip()
    # Remove any duplicate/variant Lex suffix before appending canonical one
    zh_title = re.sub(r"\s*[|｜]\s*Lex\s*Fridman\s*(播客|Podcast).*$", "", zh_title, flags=re.I).strip()
    zh_title = f"{zh_title}{zh_suffix}"
    ep_obj["title"] = zh_title
    ep_obj["displayTitle"] = zh_title

    en_title = (en_obj.get("title") or ep["clean_title"] or "").strip()
    en_title = re.sub(r"^#\d+\s*[–—-]\s*", "", en_title).strip()
    en_title = re.sub(r"\s*[|｜]\s*Lex\s*Fridman\s*(Podcast|播客).*$", "", en_title, flags=re.I).strip()
    if CJK_RE.search(en_title) or not en_title:
        en_title = ep["clean_title"]
    en_title = f"{en_title}{en_suffix}"
    en_obj["title"] = en_title
    ep_obj["englishTitle"] = f"{ep['clean_title']}{en_suffix}"


def validate_pair(ep_obj: dict, en_obj: dict) -> list[str]:
    errs = []
    if not CJK_RE.search(ep_obj.get("title", "")):
        errs.append("zh title missing CJK")
    if not (ep_obj.get("summary") or "").strip():
        errs.append("zh summary empty")
    zh_contra = next((s for s in ep_obj.get("sections", []) if s.get("kind") == "contrarian"), None)
    if not zh_contra or len(zh_contra.get("items") or []) < 4:
        errs.append(f"zh contrarian < 4 ({len(zh_contra.get('items') or []) if zh_contra else 0})")
    if not ep_obj.get("transcript"):
        errs.append("empty transcript")
    if CJK_RE.search(en_obj.get("title", "")):
        errs.append("en title has CJK")
    if CJK_RE.search(en_obj.get("summary", "")):
        errs.append("en summary has CJK")
    en_contra = next((s for s in en_obj.get("sections", []) if s.get("kind") == "contrarian"), None)
    if not en_contra or len(en_contra.get("items") or []) < 4:
        errs.append(f"en contrarian < 4 ({len(en_contra.get('items') or []) if en_contra else 0})")
    return errs


def process_episode(ep: dict, model_name: str, out_dir: Path | None, ib) -> str:
    ep_num = ep["ep_num"]
    part = slugify_part(ep["person"] or ep["clean_title"], max_len=34)
    if ep_num is not None:
        slug = f"{ep['date']}-lex-{ep_num}-{part}"
    else:
        slug = f"{ep['date']}-lex-{part}"

    print(f"\n=== Processing #{ep_num} ({ep['date']}) -> {slug} ===", flush=True)
    with tempfile.TemporaryDirectory() as td:
        audio_path = Path(td) / "episode.mp3"
        print(f"[download] {ep['audio_url']}", flush=True)
        download_file(ep["audio_url"], audio_path)
        print(f"[download] {audio_path.stat().st_size / 1e6:.1f} MB", flush=True)
        segs = transcribe_and_merge(audio_path, model_name=model_name)

    guest_str = f"{ep['person']}（{ep['tagline']}）" if (ep["person"] and ep["tagline"]) else ep["person"]
    ep_obj = ib.ingest_episode(
        raw_segs=segs,
        slug=slug,
        title=ep["title"],
        show_id="lex-fridman-cn",
        date=ep["date"],
        guest=guest_str,
        source_url=ep["link"],
        youtube_url=ep["yt_url"],
        cover=ep["cover_url"],
        source_label="Lex Fridman",
    )

    # Post-process canonical Lex titles & validate
    zh_path = POD_DIR / f"{slug}.json"
    en_path = EN_DIR / f"{slug}.json"
    ep_obj = json.loads(zh_path.read_text())
    en_obj = json.loads(en_path.read_text())
    ensure_lex_titles(ep_obj, en_obj, ep)

    # Ensure show metadata matches existing Lex episodes
    ep_obj["show"] = "Lex Fridman Podcast"
    ep_obj["showId"] = "lex-fridman-cn"
    ep_obj["showName"] = "Lex Fridman Podcast"
    ep_obj["showRaw"] = "Lex Fridman Podcast"
    ep_obj["host"] = "Lex Fridman"
    ep_obj["publisher"] = "Lex Fridman"

    zh_path.write_text(json.dumps(ep_obj, ensure_ascii=False, indent=2) + "\n")
    en_path.write_text(json.dumps(en_obj, ensure_ascii=False, indent=2) + "\n")

    errs = validate_pair(ep_obj, en_obj)
    if errs:
        print(f"[warn] First-pass validation issues for {slug}: {errs}; retrying digest...", flush=True)
        for p in (ib.CACHE_DIR / f"{slug}.digest.zh.json", ib.CACHE_DIR / f"{slug}.digest.en.json"):
            if p.exists():
                p.unlink()
        ib.ingest_episode(
            raw_segs=segs,
            slug=slug,
            title=ep["title"],
            show_id="lex-fridman-cn",
            date=ep["date"],
            guest=guest_str,
            source_url=ep["link"],
            youtube_url=ep["yt_url"],
            cover=ep["cover_url"],
            source_label="Lex Fridman",
        )
        ep_obj = json.loads(zh_path.read_text())
        en_obj = json.loads(en_path.read_text())
        ensure_lex_titles(ep_obj, en_obj, ep)
        ep_obj["show"] = "Lex Fridman Podcast"
        ep_obj["showId"] = "lex-fridman-cn"
        ep_obj["showName"] = "Lex Fridman Podcast"
        ep_obj["showRaw"] = "Lex Fridman Podcast"
        ep_obj["host"] = "Lex Fridman"
        ep_obj["publisher"] = "Lex Fridman"
        zh_path.write_text(json.dumps(ep_obj, ensure_ascii=False, indent=2) + "\n")
        en_path.write_text(json.dumps(en_obj, ensure_ascii=False, indent=2) + "\n")
        errs = validate_pair(ep_obj, en_obj)
        if errs:
            raise RuntimeError(f"Validation failed after retry for {slug}: {errs}")
    print(f"[ok] Validated {slug}: {len(ep_obj['transcript'])} segs", flush=True)

    if out_dir is not None:
        (out_dir / "data" / "podcasts" / "en").mkdir(parents=True, exist_ok=True)
        (out_dir / "public" / "covers").mkdir(parents=True, exist_ok=True)
        shutil.copy2(zh_path, out_dir / "data" / "podcasts" / f"{slug}.json")
        shutil.copy2(en_path, out_dir / "data" / "podcasts" / "en" / f"{slug}.json")
        cov = COVER_DIR / f"pod-{slug}.jpg"
        if cov.exists():
            shutil.copy2(cov, out_dir / "public" / "covers" / f"pod-{slug}.jpg")

    return slug


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--targets", required=True, help="Comma-separated episode numbers (e.g. 386,384) or rss:<idx>")
    ap.add_argument("--model", default="base.en", help="faster-whisper model (base.en, small.en)")
    ap.add_argument("--out-dir", default="", help="Optional staging directory to copy generated files for artifact upload")
    args = ap.parse_args()

    ib = load_bilingual_module()
    rss_eps = fetch_rss_episodes()
    by_num = {e["ep_num"]: e for e in rss_eps if e["ep_num"] is not None}
    by_idx = {e["rss_idx"]: e for e in rss_eps}

    selected = []
    for tok in [t.strip() for t in args.targets.split(",") if t.strip()]:
        if tok.startswith(("rss:", "rss-")):
            idx = int(tok[4:])
            if idx in by_idx:
                selected.append(by_idx[idx])
            else:
                raise SystemExit(f"RSS index not found: {tok}")
        else:
            num = int(tok.lstrip("#"))
            if num in by_num:
                selected.append(by_num[num])
            else:
                raise SystemExit(f"Episode number not found in RSS: #{num}")

    out_dir = Path(args.out_dir) if args.out_dir else None
    for ep in selected:
        process_episode(ep, model_name=args.model, out_dir=out_dir, ib=ib)


if __name__ == "__main__":
    main()
