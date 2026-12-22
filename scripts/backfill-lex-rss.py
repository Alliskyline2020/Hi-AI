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
import subprocess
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


def is_single_guest(person: str) -> bool:
    if not person or not person.strip():
        return False
    low = person.lower()
    if any(sep in low for sep in (" and ", " & ", ",", "；", ";", " vs ", " vs. ", " with ")):
        return False
    return True


def compile_glossary_rules(slug: str):
    scripts_dir = Path(__file__).resolve().parent
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    import glossary
    gpath = scripts_dir / "tech_glossary.json"
    data = glossary.load_glossary(gpath)
    rules = glossary._iter_rules(data, episode=slug)
    return glossary._expand(rules)


def apply_compiled_glossary(text: str, compiled) -> str:
    if not isinstance(text, str) or not text:
        return text
    if "&#" in text or "&amp;" in text or "&quot;" in text or "&lt;" in text or "&gt;" in text or "&apos;" in text:
        text = htmllib.unescape(text)
    out = text
    sentinels = []
    for i, (src, rule, pat) in enumerate(compiled):
        token = f"\x00G{i}\x00"
        out, n = pat.subn(token, out)
        if n:
            sentinels.append((token, rule["to"]))
    for token, repl in sentinels:
        out = out.replace(token, repl)
    return out


def apply_glossary_to_episode_obj(obj: dict, compiled) -> None:
    DELIM = "\n<<<SEG_BREAK_98765>>>\n"
    if obj.get("transcript"):
        origs = [seg.get("original") or "" for seg in obj["transcript"]]
        texts = [seg.get("text") or "" for seg in obj["transcript"]]
        fixed_origs = apply_compiled_glossary(DELIM.join(origs), compiled).split(DELIM)
        fixed_texts = apply_compiled_glossary(DELIM.join(texts), compiled).split(DELIM)
        if len(fixed_origs) == len(origs):
            for seg, fo in zip(obj["transcript"], fixed_origs):
                if "original" in seg:
                    seg["original"] = fo
        if len(fixed_texts) == len(texts):
            for seg, ft in zip(obj["transcript"], fixed_texts):
                if "text" in seg:
                    seg["text"] = ft

    SKIP_KEYS = {"slug", "id", "showId", "audioUrl", "sourceUrl", "youtubeUrl", "cover", "date", "kind", "transcript"}

    def walk(node, key=None):
        if key in SKIP_KEYS:
            return node
        if isinstance(node, str):
            return apply_compiled_glossary(node, compiled)
        if isinstance(node, list):
            return [walk(x) for x in node]
        if isinstance(node, dict):
            return {k: walk(v, k) for k, v in node.items()}
        return node

    for k in list(obj.keys()):
        if k not in SKIP_KEYS:
            obj[k] = walk(obj[k], k)


def diarize_raw_segments(
    audio_path: Path,
    raw_segs: list[dict],
    guest_name: str,
    speaker_model_path: str,
) -> list[str | None]:
    """Assign real acoustic speaker labels using sherpa-onnx wespeaker embeddings."""
    if not raw_segs or not speaker_model_path or not Path(speaker_model_path).exists():
        return [None] * len(raw_segs)
    try:
        import numpy as np
        import sherpa_onnx
    except ImportError:
        print("[diar] sherpa-onnx not installed; skipping speaker diarization", flush=True)
        return [None] * len(raw_segs)

    t0 = time.time()
    from faster_whisper.audio import decode_audio
    samples = decode_audio(str(audio_path), sampling_rate=16000).astype(np.float32, copy=False)
    threads = max(1, min(4, os.cpu_count() or 4))
    cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=speaker_model_path, num_threads=threads)
    ext = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)

    def get_emb(start_s: float, end_s: float):
        s = max(0, int(start_s * 16000))
        e = min(len(samples), int(end_s * 16000))
        if e - s < 6400:  # <0.4s too short for reliable voiceprint
            return None
        if e - s > 8 * 16000:
            mid = (s + e) // 2
            s = mid - 4 * 16000
            e = mid + 4 * 16000
        st = ext.create_stream()
        st.accept_waveform(16000, samples[s:e])
        st.input_finished()
        if not ext.is_ready(st):
            return None
        v = np.array(ext.compute(st), dtype=np.float32)
        n = np.linalg.norm(v)
        return v / n if n > 0 else None

    # Lex solo intro anchor (5s..65s)
    lex_vecs = [get_emb(t, t + 10.0) for t in range(5, 65, 10)]
    lex_vecs = [v for v in lex_vecs if v is not None]
    if not lex_vecs:
        print("[diar] Could not extract intro anchor; leaving speakers unlabeled", flush=True)
        return [None] * len(raw_segs)
    intro_anchor = np.mean(lex_vecs, axis=0)
    intro_anchor /= np.linalg.norm(intro_anchor)

    # Group consecutive short raw segments into ~3-7s chunks for stable embeddings
    chunks: list[list[int]] = []
    cur: list[int] = []
    cur_start: float | None = None
    for idx, seg in enumerate(raw_segs):
        if cur_start is None:
            cur_start = seg["start"]
        cur.append(idx)
        dur = seg["end"] - cur_start
        gap_next = (raw_segs[idx + 1]["start"] - seg["end"]) if idx + 1 < len(raw_segs) else 999.0
        if dur >= 4.0 or (dur >= 1.8 and gap_next >= 0.45):
            chunks.append(cur)
            cur = []
            cur_start = None
    if cur:
        chunks.append(cur)

    chunk_embs = []
    for ch in chunks:
        s0 = raw_segs[ch[0]]["start"]
        e0 = raw_segs[ch[-1]]["end"]
        chunk_embs.append(get_emb(s0, e0))

    valid = [v for v in chunk_embs if v is not None]
    if len(valid) < 4:
        return [None] * len(raw_segs)

    single_guest = is_single_guest(guest_name)
    chunk_labels: list[str | None] = [None] * len(chunks)

    if single_guest:
        def kmeans2(seed_guest):
            lex_ref = intro_anchor.copy()
            guest_ref = seed_guest.copy()
            for _ in range(25):
                c0 = [v for v in valid if np.dot(v, lex_ref) >= np.dot(v, guest_ref)]
                c1 = [v for v in valid if np.dot(v, lex_ref) < np.dot(v, guest_ref)]
                if c0:
                    lex_ref = np.mean(c0, axis=0)
                    lex_ref /= np.linalg.norm(lex_ref)
                if c1:
                    guest_ref = np.mean(c1, axis=0)
                    guest_ref /= np.linalg.norm(guest_ref)
            if float(np.dot(intro_anchor, guest_ref)) > float(np.dot(intro_anchor, lex_ref)):
                lex_ref, guest_ref = guest_ref, lex_ref
            share1 = sum(1 for v in valid if np.dot(v, lex_ref) < np.dot(v, guest_ref)) / len(valid)
            return lex_ref, guest_ref, min(share1, 1.0 - share1)

        # Robust guest seed: a single outlier chunk (music, ad sting, intro effect) used to
        # hijack the guest centroid and collapse both speakers into the Lex cluster
        # (seen on #357 and #360). Seed from the mean of the 5th-25th percentile band of
        # similarity to the Lex intro anchor, which skips extreme outliers, and fall back
        # to a spherical k-means++ style seed if the minority share is still < 5%.
        sims_lex = np.array([float(np.dot(v, intro_anchor)) for v in valid])
        order = np.argsort(sims_lex)
        lo, hi = int(0.05 * len(order)), max(int(0.25 * len(order)), int(0.05 * len(order)) + 1)
        band = [valid[i] for i in order[lo:hi]]
        seed = np.mean(band, axis=0)
        seed /= np.linalg.norm(seed)
        lex_ref, guest_ref, minority = kmeans2(seed)
        if minority < 0.05:
            print(f"[diar] minority share {minority:.3f} < 0.05 after robust seed; retrying with alternate seeds", flush=True)
            for q in (0.35, 0.45, 0.15):
                alt = valid[int(order[min(len(order) - 1, int(q * len(order)))])]
                l2, g2, m2 = kmeans2(alt)
                if m2 > minority:
                    lex_ref, guest_ref, minority = l2, g2, m2
                if minority >= 0.05:
                    break
        sep = float(np.dot(lex_ref, guest_ref))
        print(f"[diar] minority speaker share={minority:.3f}", flush=True)
        if minority < 0.05:
            print("[diar] Warning: speaker clustering collapsed (minority < 5%); leaving unlabeled", flush=True)
            return [None] * len(raw_segs)
        print(f"[diar] 2-speaker clustering done in {time.time()-t0:.1f}s ({len(chunks)} chunks, cos={sep:.3f})", flush=True)
        if sep >= 0.78:
            print(f"[diar] Warning: speaker separation weak (cos={sep:.3f}); leaving unlabeled", flush=True)
            return [None] * len(raw_segs)
        for i, v in enumerate(chunk_embs):
            if v is None:
                chunk_labels[i] = chunk_labels[i - 1] if i > 0 else "Lex Fridman"
            else:
                chunk_labels[i] = "Lex Fridman" if float(np.dot(v, lex_ref)) >= float(np.dot(v, guest_ref)) else guest_name
    else:
        # Multi-guest episode: only label Lex Fridman when clearly matching intro anchor; never guess between guests
        print(f"[diar] Multi-guest episode ({guest_name}); labeling Lex Fridman only in {time.time()-t0:.1f}s", flush=True)
        for i, v in enumerate(chunk_embs):
            if v is not None and float(np.dot(v, intro_anchor)) >= 0.58:
                chunk_labels[i] = "Lex Fridman"
            else:
                chunk_labels[i] = None

    # Smooth isolated short 1-chunk speaker flips
    for i in range(1, len(chunk_labels) - 1):
        if chunk_labels[i - 1] == chunk_labels[i + 1] and chunk_labels[i] != chunk_labels[i - 1]:
            ch = chunks[i]
            if (raw_segs[ch[-1]]["end"] - raw_segs[ch[0]]["start"]) < 3.0:
                chunk_labels[i] = chunk_labels[i - 1]

    raw_labels: list[str | None] = [None] * len(raw_segs)
    for ch, lbl in zip(chunks, chunk_labels):
        for idx in ch:
            raw_labels[idx] = lbl
    return raw_labels


def transcribe_and_merge(
    audio_path: Path,
    model_name: str = "small.en",
    ep: dict | None = None,
    speaker_model_path: str = "",
    slug: str = "",
) -> list[dict]:
    from faster_whisper import WhisperModel

    threads = max(1, min(4, os.cpu_count() or 4))
    guest = (ep or {}).get("person", "").strip()
    clean_title = (ep or {}).get("clean_title", "").strip()
    prompt = f"Lex Fridman Podcast, lexfridman.com. Conversation with {guest}: {clean_title}." if guest else "Lex Fridman Podcast, lexfridman.com."

    print(f"[asr] Loading faster-whisper model={model_name} threads={threads}...", flush=True)
    model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=threads)
    t0 = time.time()
    segments_iter, info = model.transcribe(
        str(audio_path),
        language="en",
        vad_filter=True,
        beam_size=1,
        condition_on_previous_text=False,
        initial_prompt=prompt,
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

    # Real acoustic speaker diarization
    raw_speakers = diarize_raw_segments(audio_path, raw_segs, guest, speaker_model_path)

    # Apply glossary to raw English before merging & GLM translation
    compiled = compile_glossary_rules(slug)
    DELIM = "\n<<<RAW_SEG_98765>>>\n"
    if raw_segs:
        fixed = apply_compiled_glossary(DELIM.join(s["text"] for s in raw_segs), compiled).split(DELIM)
        if len(fixed) == len(raw_segs):
            for s, ft in zip(raw_segs, fixed):
                s["text"] = ft

    # Merge short ASR chunks into natural ~30s / ~420-char paragraphs, flushing cleanly on speaker change
    merged: list[dict] = []
    buf_text: list[str] = []
    buf_start: int | None = None
    buf_speaker: str | None = None
    buf_chars = 0

    def flush():
        nonlocal buf_text, buf_start, buf_speaker, buf_chars
        if buf_text and buf_start is not None:
            seg_obj: dict = {"timestamp": buf_start, "text": " ".join(buf_text).strip()}
            if buf_speaker:
                seg_obj["speaker"] = buf_speaker
            merged.append(seg_obj)
        buf_text = []
        buf_start = None
        buf_speaker = None
        buf_chars = 0

    for s, spk in zip(raw_segs, raw_speakers):
        st = int(s["start"])
        if buf_text and spk != buf_speaker:
            flush()
        if buf_start is None:
            buf_start = st
            buf_speaker = spk
        buf_text.append(s["text"])
        buf_chars += len(s["text"]) + 1
        ends_sentence = s["text"][-1:] in ".!?"
        if (buf_chars >= 380 and ends_sentence) or buf_chars >= 520 or (st - buf_start >= 40 and ends_sentence):
            flush()
    flush()
    labeled = sum(1 for m in merged if m.get("speaker"))
    print(f"[asr] Merged into {len(merged)} coherent segments ({labeled} speaker-labeled)", flush=True)
    return merged


def ensure_lex_titles(ep_obj: dict, en_obj: dict, ep: dict) -> None:
    ep_num = ep["ep_num"]
    zh_suffix = f" | Lex Fridman 播客 #{ep_num}" if ep_num is not None else " | Lex Fridman 播客"
    en_suffix = f" | Lex Fridman Podcast #{ep_num}" if ep_num is not None else " | Lex Fridman Podcast"

    zh_title = (ep_obj.get("displayTitle") or ep_obj.get("title") or "").strip()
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


FORBIDDEN_RE = re.compile(r"黎信华|Li Xinhua|faster-whisper|diarization|Whisper\s*转写|字幕误差", re.I)


def validate_pair(ep_obj: dict, en_obj: dict) -> list[str]:
    errs = []
    if not CJK_RE.search(ep_obj.get("title", "")):
        errs.append("zh title missing CJK")
    if not (ep_obj.get("summary") or "").strip():
        errs.append("zh summary empty")
    zh_contra = next((s for s in ep_obj.get("sections", []) if s.get("kind") == "contrarian"), None)
    if not zh_contra or len(zh_contra.get("items") or []) < 4:
        errs.append(f"zh contrarian < 4 ({len(zh_contra.get('items') or []) if zh_contra else 0})")
    if CJK_RE.search(en_obj.get("title", "")):
        errs.append("en title has CJK")
    if CJK_RE.search(en_obj.get("summary", "")):
        errs.append("en summary has CJK")
    en_contra = next((s for s in en_obj.get("sections", []) if s.get("kind") == "contrarian"), None)
    if not en_contra or len(en_contra.get("items") or []) < 4:
        errs.append(f"en contrarian < 4 ({len(en_contra.get('items') or []) if en_contra else 0})")
    blob = json.dumps(ep_obj, ensure_ascii=False) + json.dumps(en_obj, ensure_ascii=False)
    if FORBIDDEN_RE.search(blob):
        errs.append(f"forbidden text matched: {FORBIDDEN_RE.findall(blob)[:3]}")
    return errs


def process_episode(ep: dict, model_name: str, speaker_model_path: str, out_dir: Path | None, ib) -> str:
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
        segs = transcribe_and_merge(
            audio_path,
            model_name=model_name,
            ep=ep,
            speaker_model_path=speaker_model_path,
            slug=slug,
        )

    guest_str = f"{ep['person']}（{ep['tagline']}）" if (ep["person"] and ep["tagline"]) else ep["person"]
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

    zh_path = POD_DIR / f"{slug}.json"
    en_path = EN_DIR / f"{slug}.json"
    compiled = compile_glossary_rules(slug)

    def postprocess():
        ep_obj = json.loads(zh_path.read_text(encoding="utf-8"))
        en_obj = json.loads(en_path.read_text(encoding="utf-8"))
        ensure_lex_titles(ep_obj, en_obj, ep)
        ep_obj["show"] = "Lex Fridman Podcast"
        ep_obj["showId"] = "lex-fridman-cn"
        ep_obj["showName"] = "Lex Fridman Podcast"
        ep_obj["showRaw"] = "Lex Fridman Podcast"
        ep_obj["host"] = "Lex Fridman"
        ep_obj["publisher"] = "Lex Fridman"
        apply_glossary_to_episode_obj(ep_obj, compiled)
        apply_glossary_to_episode_obj(en_obj, compiled)
        spks = sorted({s.get("speaker") for s in ep_obj.get("transcript", []) if s.get("speaker")})
        if spks:
            ep_obj["speakers"] = spks
        zh_path.write_text(json.dumps(ep_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        en_path.write_text(json.dumps(en_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return ep_obj, en_obj

    ep_obj, en_obj = postprocess()
    errs = validate_pair(ep_obj, en_obj)
    if errs:
        print(f"[warn] First-pass validation issues for {slug}: {errs}; retrying digest...", flush=True)
        for cache_p in (ib.CACHE_DIR / f"{slug}.digest.zh.json", ib.CACHE_DIR / f"{slug}.digest.en.json"):
            if cache_p.exists():
                cache_p.unlink()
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
        ep_obj, en_obj = postprocess()
        errs = validate_pair(ep_obj, en_obj)
        if errs:
            raise RuntimeError(f"Validation failed after retry for {slug}: {errs}")
    print(f"[ok] Validated {slug}: {len(ep_obj['transcript'])} segs, speakers={ep_obj.get('speakers')}", flush=True)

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
    ap.add_argument("--model", default="small.en", help="faster-whisper model (small.en, medium.en, base.en)")
    ap.add_argument("--speaker-model", default="", help="Path to sherpa-onnx speaker embedding ONNX model")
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
        process_episode(ep, model_name=args.model, speaker_model_path=args.speaker_model, out_dir=out_dir, ib=ib)


if __name__ == "__main__":
    main()
