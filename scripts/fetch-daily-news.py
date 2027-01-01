#!/usr/bin/env python3
"""
Cloud Daily News Fetcher & Bilingual Digest Generator (ZH + EN + Covers).

Designed to run unattended in GitHub Actions (daily cron) or locally:
  python3 scripts/fetch-daily-news.py [--date YYYY-MM-DD] [--max-items 16]

What it does:
  1. Fetches live RSS/Atom feeds across 4 verticals (AI, 科技, 金融, 军事).
  2. Filters to recent articles (last 48h) and deduplicates against `data/news.json`.
  3. Uses GLM-5.3-flash (`GLM_API_KEY` env var or `.sync/.glm_key`) to select the top
     12–16 highest-signal stories (balanced across AI / 科技 / 金融 / 军事) and produce
     BOTH Chinese (`data/news.json`) and English (`data/news.en.json`) titles & summaries
     in one bilingual pass.
  4. Extracts `og:image` / RSS media thumbnails and saves compact 16:9 JPEGs to
     `public/covers/<id>.jpg` (resized via Pillow if installed).
  5. Rebuilds `data/issues.json` strictly ordered by date (newest first).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import email.utils
import hashlib
import html
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

from glm_endpoint import resolve_glm_chat_url, resolve_glm_model

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
COVERS_DIR = ROOT / "public" / "covers"
KEY_FILE = ROOT / ".sync" / ".glm_key"

GLM_URL = resolve_glm_chat_url()
GLM_MODEL = resolve_glm_model()
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

FEEDS: list[tuple[str, str, str]] = [
    # (default_vertical, source_name, feed_url)
    ("AI", "The Verge", "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml"),
    ("AI", "MIT Technology Review", "https://www.technologyreview.com/feed/"),
    ("AI", "VentureBeat", "https://venturebeat.com/category/ai/feed/"),
    ("AI", "OpenAI", "https://openai.com/news/rss.xml"),
    ("AI", "Simon Willison", "https://simonwillison.net/atom/everything/"),
    ("科技", "The Verge", "https://www.theverge.com/rss/index.xml"),
    ("科技", "Ars Technica", "https://feeds.arstechnica.com/arstechnica/technology-lab"),
    ("科技", "Wired", "https://www.wired.com/feed/category/business/latest/rss"),
    ("科技", "Hacker News", "https://hnrss.org/frontpage?count=20"),
    ("金融", "WSJ Markets", "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain"),
    ("金融", "WSJ Tech", "https://feeds.content.dowjones.io/public/rss/RSSWSJD"),
    ("金融", "CNBC", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114"),
    ("金融", "CNBC Markets", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258"),
    ("军事", "Defense News", "https://www.defensenews.com/arc/outboundfeeds/rss/?outputType=xml"),
    ("军事", "Breaking Defense", "https://breakingdefense.com/feed/"),
    ("军事", "War on the Rocks", "https://warontherocks.com/feed/"),
    ("军事", "BBC World", "https://feeds.bbci.co.uk/news/world/rss.xml"),
]

CAT_EN = {
    "AI": "AI",
    "科技": "Tech",
    "金融": "Finance",
    "军事": "Defense & Geopolitics",
}


def get_api_key() -> str:
    if os.environ.get("GLM_API_KEY"):
        return os.environ["GLM_API_KEY"].strip()
    if KEY_FILE.exists():
        return KEY_FILE.read_text().strip()
    raise RuntimeError("Missing GLM_API_KEY env var or .sync/.glm_key")


def strip_html(text: str) -> str:
    s = html.unescape(text or "")
    s = re.sub(r"<[^>]+>", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def parse_pub_date(raw: str) -> dt.datetime | None:
    if not raw:
        return None
    raw = raw.strip()
    try:
        parsed = email.utils.parsedate_to_datetime(raw)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except Exception:
        pass
    try:
        iso = raw.replace("Z", "+00:00")
        parsed = dt.datetime.fromisoformat(iso)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except Exception:
        return None


def fetch_one_feed(spec: tuple[str, str, str], cutoff_utc: dt.datetime) -> list[dict]:
    vert, source, url = spec
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        raw = urllib.request.urlopen(req, timeout=15).read()
        root = ET.fromstring(raw)
    except Exception as e:
        print(f"[feed-skip] {source}: {e}", flush=True)
        return []

    ns_atom = "{http://www.w3.org/2005/Atom}"
    ns_media = "{http://search.yahoo.com/mrss/}"
    items = root.findall(".//item") or root.findall(f".//{ns_atom}entry")
    out = []
    for el in items[:25]:
        title = ""
        for tag in ("title", f"{ns_atom}title"):
            t = el.find(tag)
            if t is not None and t.text:
                title = strip_html(t.text)
                break
        link = ""
        l_el = el.find("link")
        if l_el is not None and l_el.text:
            link = l_el.text.strip()
        else:
            for al in el.findall(f"{ns_atom}link"):
                href = al.attrib.get("href")
                if href and al.attrib.get("rel", "alternate") == "alternate":
                    link = href.strip()
                    break
        desc = ""
        for tag in ("description", f"{ns_atom}summary", f"{ns_atom}content"):
            d_el = el.find(tag)
            if d_el is not None and d_el.text:
                desc = strip_html(d_el.text)[:500]
                break
        pub_raw = ""
        for tag in ("pubDate", f"{ns_atom}published", f"{ns_atom}updated"):
            p_el = el.find(tag)
            if p_el is not None and p_el.text:
                pub_raw = p_el.text.strip()
                break
        pub_dt = parse_pub_date(pub_raw)
        if pub_dt and pub_dt < cutoff_utc:
            continue

        # Media thumbnail if present in feed
        img_url = ""
        for m_el in el.findall(f".//{ns_media}content") + el.findall(f".//{ns_media}thumbnail"):
            u = m_el.attrib.get("url", "")
            if u.startswith("http"):
                img_url = u
                break
        if not img_url:
            enc = el.find("enclosure")
            if enc is not None and "image" in enc.attrib.get("type", ""):
                img_url = enc.attrib.get("url", "")

        if title and link:
            out.append({
                "vertical_hint": vert,
                "source": source,
                "title": title,
                "url": link,
                "snippet": desc,
                "pub_utc": pub_dt.isoformat() if pub_dt else "",
                "img_hint": img_url,
            })
    return out


def call_glm_json(prompt: str, api_key: str) -> dict:
    payload = {
        "model": GLM_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.2,
        "max_tokens": 12288,
        "stream": True,
        "thinking": {"type": "disabled"},
    }
    body = json.dumps(payload).encode("utf-8")
    for attempt in range(4):
        req = urllib.request.Request(
            GLM_URL,
            data=body,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                chunks = []
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="ignore").strip()
                    if not line.startswith("data:"):
                        continue
                    ds = line[5:].strip()
                    if ds == "[DONE]":
                        break
                    try:
                        c = json.loads(ds)["choices"][0]["delta"].get("content")
                        if c:
                            chunks.append(c)
                    except Exception:
                        pass
                out = "".join(chunks).strip()
                i, j = out.find("{"), out.rfind("}")
                if i >= 0 and j > i:
                    out = out[i : j + 1]
                try:
                    return json.loads(out)
                except Exception:
                    try:
                        from json_repair import repair_json
                        return json.loads(repair_json(out))
                    except Exception:
                        raise
        except Exception as e:
            print(f"[glm-retry {attempt+1}] {e}", flush=True)
            time.sleep(2 ** attempt)
    raise RuntimeError("GLM curation failed")


def fetch_og_image(article_url: str, img_hint: str) -> str:
    if img_hint and img_hint.startswith("http"):
        return img_hint
    try:
        req = urllib.request.Request(article_url, headers={"User-Agent": UA})
        html_bytes = urllib.request.urlopen(req, timeout=10).read(120_000)
        text = html_bytes.decode("utf-8", errors="ignore")
        for pat in (
            r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
            r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']',
            r'<meta[^>]+name=["\']twitter:image["\'][^>]+content=["\']([^"\']+)["\']',
        ):
            m = re.search(pat, text, re.I)
            if m and m.group(1).startswith("http"):
                return html.unescape(m.group(1))
    except Exception:
        pass
    return ""


def download_cover(item_id: str, article_url: str, img_hint: str) -> str | None:
    img_url = fetch_og_image(article_url, img_hint)
    if not img_url:
        return None
    try:
        req = urllib.request.Request(img_url, headers={"User-Agent": UA})
        raw = urllib.request.urlopen(req, timeout=12).read(5_000_000)
        if len(raw) < 4000:
            return None
        COVERS_DIR.mkdir(parents=True, exist_ok=True)
        dest = COVERS_DIR / f"{item_id}.jpg"
        try:
            from PIL import Image
            im = Image.open(io.BytesIO(raw)).convert("RGB")
            w, h = im.size
            if w < 240 or h < 135:
                return None
            max_w = 960
            if w > max_w:
                im = im.resize((max_w, int(h * max_w / w)), Image.Resampling.LANCZOS)
            im.save(dest, "JPEG", quality=80, optimize=True)
        except ImportError:
            dest.write_bytes(raw)
        return f"/covers/{item_id}.jpg"
    except Exception:
        return None


def rebuild_issues(news: list[dict], previous: list[dict] | None = None) -> list[dict]:
    # keep per-date markers written by other publishers (e.g. source="sandbox" from scripts/daily-sync.mjs)
    prev_source = {row.get("date"): row.get("source") for row in (previous or []) if row.get("source")}
    by_date: dict[str, list[dict]] = {}
    for item in news:
        by_date.setdefault(item["date"], []).append(item)
    dates_asc = sorted(by_date.keys())
    issues = []
    for idx, d in enumerate(dates_asc, start=1):
        items = by_date[d]
        counts = {"AI": 0, "科技": 0, "金融": 0, "军事": 0}
        for it in items:
            c = it.get("category", "")
            if c in counts:
                counts[c] += 1
        issues.append({
            "date": d,
            "issueNo": idx,
            "itemIds": [it["id"] for it in items],
            "counts": counts,
            "incomplete": len(items) < 6,
            **({"source": prev_source[d]} if d in prev_source else {}),
        })
    issues.sort(key=lambda x: x["date"], reverse=True)
    return issues


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default="", help="Target date YYYY-MM-DD (default: today Asia/Shanghai)")
    ap.add_argument("--hours", type=int, default=48, help="Lookback window in hours for RSS feeds")
    ap.add_argument("--max-items", type=int, default=16, help="Target curated items per day")
    args = ap.parse_args()

    tz_cn = dt.timezone(dt.timedelta(hours=8))
    target_date = args.date or dt.datetime.now(tz_cn).strftime("%Y-%m-%d")
    cutoff_utc = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=args.hours)
    api_key = get_api_key()

    news_path = DATA_DIR / "news.json"
    news_en_path = DATA_DIR / "news.en.json"
    issues_path = DATA_DIR / "issues.json"

    news = json.loads(news_path.read_text()) if news_path.exists() else []
    news_en = json.loads(news_en_path.read_text()) if news_en_path.exists() else {}
    existing_urls = {it.get("url", "").strip() for it in news if it.get("url")}
    existing_ids = {it["id"] for it in news}
    already_today = sum(1 for it in news if it.get("date") == target_date)
    if already_today >= 10:
        print(f"[skip] {target_date} already has {already_today} items.", flush=True)
        return

    print(f"[fetch] Fetching {len(FEEDS)} feeds for {target_date} (lookback {args.hours}h)...", flush=True)
    candidates = []
    seen_u = set(existing_urls)
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for rows in pool.map(lambda s: fetch_one_feed(s, cutoff_utc), FEEDS):
            for r in rows:
                u = r["url"].strip()
                if u in seen_u:
                    continue
                seen_u.add(u)
                candidates.append(r)

    print(f"[fetch] Collected {len(candidates)} fresh candidate articles.", flush=True)
    if not candidates:
        print("[done] No fresh candidates found.")
        return

    # Cap candidates sent to LLM (balanced across vertical hints)
    trimmed = []
    per_v = {"AI": 0, "科技": 0, "金融": 0, "军事": 0}
    for c in candidates:
        vh = c["vertical_hint"]
        if per_v.get(vh, 0) < 20:
            per_v[vh] = per_v.get(vh, 0) + 1
            trimmed.append({
                "idx": len(trimmed),
                "hint": vh,
                "source": c["source"],
                "title": c["title"],
                "snippet": c["snippet"][:260],
            })
    ref_map = []
    per_v2 = {"AI": 0, "科技": 0, "金融": 0, "军事": 0}
    for c in candidates:
        vh = c["vertical_hint"]
        if per_v2.get(vh, 0) < 20:
            per_v2[vh] = per_v2.get(vh, 0) + 1
            ref_map.append(c)

    prompt = (
        f"你是顶级科技、AI、金融与地缘政治每日简报主编。请从下面 {len(trimmed)} 条最新候选新闻中，精选 {args.max_items} 条最具信号密度、去重后的高价值新闻（覆盖 AI、科技、金融、军事 4 个领域，每领域 3–5 条）。\n"
        "请同时输出精准的中文版和英文版标题与摘要（一次性双语产出，避免二次翻译）。\n"
        '严格返回 JSON：{"items": [{"idx": 0, "category": "AI|科技|金融|军事", '
        '"zh_title": "信息密度高的中文标题（20-40字）", '
        '"zh_summary": "100-160字硬核中文摘要，交代关键数字、主体与影响", '
        '"en_title": "Crisp English headline", '
        '"en_summary": "Concise 2-3 sentence English summary with key facts and numbers"}]}\n\n'
        "候选新闻：\n"
        + json.dumps(trimmed, ensure_ascii=False)
    )

    curated = call_glm_json(prompt, api_key)
    picked = curated.get("items") or []
    print(f"[curate] GLM selected {len(picked)} bilingual news items.", flush=True)

    new_entries = []
    for row in picked:
        idx_i = row.get("idx")
        if not isinstance(idx_i, int) or idx_i < 0 or idx_i >= len(ref_map):
            continue
        cat = row.get("category", "")
        if cat not in CAT_EN:
            continue
        src = ref_map[idx_i]
        zh_title = str(row.get("zh_title") or "").strip()
        zh_sum = str(row.get("zh_summary") or "").strip()
        en_title = str(row.get("en_title") or src["title"]).strip()
        en_sum = str(row.get("en_summary") or src["snippet"]).strip()
        if not zh_title:
            continue
        item_id = hashlib.sha1(f"{target_date}|{zh_title}|{src['url']}".encode("utf-8")).hexdigest()[:12]
        if item_id in existing_ids:
            continue
        existing_ids.add(item_id)
        new_entries.append((item_id, cat, zh_title, zh_sum, en_title, en_sum, src))

    # Fetch covers in parallel
    def attach_cover(entry):
        item_id, cat, zh_title, zh_sum, en_title, en_sum, src = entry
        cover = download_cover(item_id, src["url"], src.get("img_hint", ""))
        item_zh = {
            "id": item_id,
            "date": target_date,
            "category": cat,
            "title": zh_title,
            "summary": zh_sum,
            "source": src["source"],
            "url": src["url"],
        }
        if cover:
            item_zh["cover"] = cover
        item_en = {
            "title": en_title,
            "summary": en_sum,
            "category": CAT_EN[cat],
        }
        return item_zh, item_en

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(attach_cover, new_entries))

    added = 0
    with_cov = 0
    for item_zh, item_en in results:
        news.append(item_zh)
        news_en[item_zh["id"]] = item_en
        added += 1
        if item_zh.get("cover"):
            with_cov += 1

    news.sort(key=lambda x: (x.get("date", ""), x.get("title", "")), reverse=True)
    previous_issues = json.loads(issues_path.read_text()) if issues_path.exists() else []
    issues = rebuild_issues(news, previous_issues)

    news_path.write_text(json.dumps(news, ensure_ascii=False, indent=2) + "\n")
    news_en_path.write_text(json.dumps(news_en, ensure_ascii=False, indent=2) + "\n")
    issues_path.write_text(json.dumps(issues, ensure_ascii=False, indent=2) + "\n")
    print(f"[done] Added {added} bilingual news items for {target_date} ({with_cov} with covers). Total issues: {len(issues)}.", flush=True)


if __name__ == "__main__":
    main()
