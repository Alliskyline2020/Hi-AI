#!/usr/bin/env python3
"""
Backfill missing cover thumbnails for data/news.json by extracting og:image /
twitter:image / JSON-LD image from each article URL, resizing to <=960px JPEG q80
under public/covers/<id>.jpg.
"""

from __future__ import annotations

import concurrent.futures
import html
import io
import json
import re
import threading
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
NEWS_PATH = ROOT / "data" / "news.json"
COVERS_DIR = ROOT / "public" / "covers"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

SKIP_IMG_RE = re.compile(
    r"(favicon|sprite|logo[-_.]|default[-_]og|placeholder|1x1|pixel\.gif|\.svg(\?|$)|/ads?/|doubleclick|gravatar)",
    re.I,
)


def extract_image_candidates(page_html: str, base_url: str) -> list[str]:
    cands: list[str] = []
    # 1. og:image / twitter:image meta tags
    meta_pats = [
        r'<meta[^>]+property=["\']og:image(?::secure_url)?["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image(?::secure_url)?["\']',
        r'<meta[^>]+name=["\']twitter:image(?::src)?["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']twitter:image(?::src)?["\']',
    ]
    for pat in meta_pats:
        for m in re.finditer(pat, page_html, re.I):
            u = html.unescape(m.group(1)).strip()
            if u:
                cands.append(urllib.parse.urljoin(base_url, u))

    # 2. JSON-LD "image"
    for m in re.finditer(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', page_html, re.I | re.S):
        try:
            obj = json.loads(m.group(1))
            stack = [obj]
            while stack:
                cur = stack.pop()
                if isinstance(cur, list):
                    stack.extend(cur)
                elif isinstance(cur, dict):
                    img = cur.get("image") or cur.get("thumbnailUrl")
                    if isinstance(img, str) and img.startswith("http"):
                        cands.append(img)
                    elif isinstance(img, dict) and isinstance(img.get("url"), str):
                        cands.append(urllib.parse.urljoin(base_url, img["url"]))
                    elif isinstance(img, list):
                        for x in img[:3]:
                            if isinstance(x, str) and x.startswith("http"):
                                cands.append(x)
                            elif isinstance(x, dict) and isinstance(x.get("url"), str):
                                cands.append(urllib.parse.urljoin(base_url, x["url"]))
                    for v in cur.values():
                        if isinstance(v, (dict, list)):
                            stack.append(v)
        except Exception:
            pass

    # Deduplicate preserving order
    seen = set()
    out = []
    for u in cands:
        if u not in seen and u.startswith("http") and not SKIP_IMG_RE.search(u):
            seen.add(u)
            out.append(u)
    return out[:4]


def fetch_and_save_cover(item: dict) -> tuple[str, str | None, str]:
    item_id = item["id"]
    url = (item.get("url") or "").strip()
    if not url:
        return item_id, None, "no-url"

    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=12) as resp:
            final_url = resp.geturl()
            raw_html = resp.read(250_000).decode("utf-8", errors="ignore")
    except Exception as e:
        return item_id, None, f"html-err:{type(e).__name__}"

    cands = extract_image_candidates(raw_html, final_url)
    if not cands:
        return item_id, None, "no-og-image"

    for img_url in cands:
        try:
            req = urllib.request.Request(
                img_url,
                headers={**HEADERS, "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8", "Referer": final_url},
            )
            raw_img = urllib.request.urlopen(req, timeout=12).read(6_000_000)
            if len(raw_img) < 3500:
                continue
            im = Image.open(io.BytesIO(raw_img)).convert("RGB")
            w, h = im.size
            if w < 240 or h < 135:
                continue
            max_w = 960
            if w > max_w:
                im = im.resize((max_w, int(h * max_w / w)), Image.Resampling.LANCZOS)
            COVERS_DIR.mkdir(parents=True, exist_ok=True)
            dest = COVERS_DIR / f"{item_id}.jpg"
            im.save(dest, "JPEG", quality=80, optimize=True)
            return item_id, f"/covers/{item_id}.jpg", "ok"
        except Exception:
            continue
    return item_id, None, "img-download-failed"


def main():
    news = json.loads(NEWS_PATH.read_text())
    todo = [
        it for it in news
        if not it.get("cover") or not (ROOT / "public" / it["cover"].lstrip("/")).exists()
    ]
    print(f"Backfilling covers for {len(todo)}/{len(news)} news items (16 workers)...", flush=True)

    lock = threading.Lock()
    by_id = {it["id"]: it for it in news}
    stats = {"ok": 0, "fail": 0}
    done = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        futs = [pool.submit(fetch_and_save_cover, it) for it in todo]
        for fut in concurrent.futures.as_completed(futs):
            item_id, cover_path, status = fut.result()
            with lock:
                done += 1
                if cover_path:
                    by_id[item_id]["cover"] = cover_path
                    stats["ok"] += 1
                else:
                    stats["fail"] += 1
                if done % 40 == 0 or done == len(todo):
                    print(f"  Progress: {done}/{len(todo)} | ok={stats['ok']} fail={stats['fail']}", flush=True)

    NEWS_PATH.write_text(json.dumps(news, ensure_ascii=False, indent=2) + "\n")
    total_with = sum(1 for it in news if it.get("cover"))
    print(f"Done! Added {stats['ok']} covers. Total news with cover: {total_with}/{len(news)}", flush=True)


if __name__ == "__main__":
    main()
