#!/usr/bin/env python3
"""Shared podcast gap detection: source catalogs, identity matching, completeness.

Used by audit-podcast-gaps.py and backfill-podcast-gaps.py. Network helpers
retry with backoff; matching is conservative so translated titles still line up
with the original RSS/Apple episode.
"""
from __future__ import annotations

import datetime as dt
import email.utils
import hashlib
import html as htmllib
import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
SOURCES_PATH = POD_DIR / "sources.json"
STATE_PATH = POD_DIR / "backfill-state.json"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

GOLD_SECTIONS = ("summary", "quotes", "contrarian", "hotTakes", "stories", "heuristics", "chapters")
LEGACY_SECTIONS = ("summary", "viewpoints", "quotes", "contrarian", "takeaways")
CONTROL_STEMS = {"index", "index.en", "shows", "shows.en", "sources", "backfill-state", "youtube"}


def utc_now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def load_json(path: Path, fallback: Any) -> Any:
    if not path.exists():
        return fallback
    return json.loads(path.read_text())


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(path)


def http_get(url: str, timeout: int = 25, retries: int = 4) -> bytes:
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": UA, "Accept": "application/rss+xml, application/xml, application/json, text/xml, */*"},
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:  # noqa: BLE001 — retry any transport/HTTP failure
            last = exc
            if attempt == retries - 1:
                break
            wait = min(20, 1.5 * (2 ** attempt))
            if isinstance(exc, urllib.error.HTTPError) and exc.code in (429, 500, 502, 503, 504):
                wait = min(40, 3 * (2 ** attempt))
            time.sleep(wait)
    raise RuntimeError(f"GET failed after {retries} tries: {url} ({last})")


def norm_url(url: str) -> str:
    if not url:
        return ""
    try:
        parsed = urllib.parse.urlparse(url.strip())
        path = parsed.path.rstrip("/")
        host = parsed.netloc.lower()
        query = urllib.parse.parse_qs(parsed.query)
        # YouTube watch URLs share the same path; the video id lives in ?v=.
        if "youtube.com" in host and path.endswith("/watch") and query.get("v"):
            return f"https://www.youtube.com/watch?v={query['v'][0]}"
        if "youtu.be" in host and path.strip("/"):
            return f"https://youtu.be/{path.strip('/')}"
        return f"{parsed.scheme.lower()}://{host}{path}"
    except Exception:
        return url.strip().rstrip("/").lower()


def extract_yt_id(url: str) -> str:
    match = re.search(r"(?:youtube\.com/watch\?v=|youtu\.be/)([A-Za-z0-9_-]{11})", url or "")
    return match.group(1) if match else ""


def norm_title(title: str) -> str:
    text = unicodedata.normalize("NFKD", title or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower()
    text = re.sub(r"[^\w\u4e00-\u9fff]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def title_tokens(title: str) -> set[str]:
    return {tok for tok in norm_title(title).split() if len(tok) > 2}


def title_similarity(left: str, right: str) -> float:
    a, b = norm_title(left), norm_title(right)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if a in b or b in a:
        return 0.93
    ta, tb = title_tokens(left), title_tokens(right)
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / max(1, min(len(ta), len(tb)))


def _date_ord(value: str) -> int:
    try:
        year, month, day = [int(part) for part in value[:10].split("-")]
        return dt.date(year, month, day).toordinal()
    except Exception:
        return 0


def _mostly_cjk(text: str) -> bool:
    chars = [ch for ch in text if not ch.isspace()]
    if not chars:
        return False
    cjk = sum(1 for ch in chars if "\u4e00" <= ch <= "\u9fff")
    return cjk >= 6 or (cjk / len(chars) >= 0.3)


def episode_numbers(*texts: str) -> set[int]:
    found: set[int] = set()
    for text in texts:
        raw = text or ""
        for match in re.finditer(r"(?:#|第|ep\.?\s+|episode\s+)(\d{1,4})\b", raw, re.I):
            found.add(int(match.group(1)))
        match = re.match(r"^(\d{1,3})[\.、．\s]", raw.strip())
        if match:
            found.add(int(match.group(1)))
        match = re.search(r"(?:^|-)lex-(\d{2,3})(?:-|$)", raw)
        if match:
            found.add(int(match.group(1)))
        match = re.search(r"(?:^|-)(\d{2,3})-(?:zhang-xiaojun|lex)", raw)
        if match:
            found.add(int(match.group(1)))
        match = re.search(r"\bE(\d{2,3})\b", raw)
        if match:
            found.add(int(match.group(1)))
    return found


def parse_pub_date(raw: str) -> str:
    if not raw:
        return ""
    try:
        parsed = email.utils.parsedate_to_datetime(raw.strip())
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc).strftime("%Y-%m-%d")
    except Exception:
        if re.match(r"\d{4}-\d{2}-\d{2}", raw):
            return raw[:10]
        return ""


def slugify(text: str) -> str:
    ascii_part = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    ascii_part = re.sub(r"[^a-z0-9]+", "-", ascii_part).strip("-")[:48].rstrip("-")
    if not ascii_part:
        ascii_part = hashlib.sha1((text or "").encode("utf-8")).hexdigest()[:10]
    return ascii_part


def make_slug(date_str: str, show_id: str, title: str) -> str:
    prefix = show_id[:16].rstrip("-")
    return f"{date_str}-{prefix}-{slugify(title)}"[:80].rstrip("-")


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def parse_rss_items(xml_bytes: bytes) -> list[dict]:
    text = xml_bytes.decode("utf-8", "ignore").lstrip()
    if not text.startswith("<"):
        raise ValueError("response is not XML")
    root = ET.fromstring(text)
    items: list[dict] = []
    for node in root.iter():
        if local_name(node.tag) != "item":
            continue
        title = ""
        link = ""
        guid = ""
        pub = ""
        audio = ""
        cover = ""
        transcripts: list[dict] = []
        for child in list(node):
            name = local_name(child.tag)
            if name == "title" and not title:
                title = (child.text or "").strip()
            elif name == "link" and not link:
                link = (child.text or child.attrib.get("href") or "").strip()
            elif name == "guid" and not guid:
                guid = (child.text or "").strip()
            elif name == "pubdate":
                pub = (child.text or "").strip()
            elif name == "enclosure":
                url = (child.attrib.get("url") or "").strip()
                mime = (child.attrib.get("type") or "").lower()
                if url and ("audio" in mime or url.lower().endswith((".mp3", ".m4a", ".aac"))):
                    audio = audio or url
                elif url and "image" in mime:
                    cover = cover or url
            elif name == "image":
                cover = cover or (child.attrib.get("href") or child.text or "").strip()
            elif "transcript" in name:
                url = (child.attrib.get("url") or child.text or "").strip()
                if url:
                    transcripts.append({"url": url, "type": (child.attrib.get("type") or "").lower()})
        if not title:
            continue
        items.append(
            {
                "title": htmllib.unescape(title),
                "link": link,
                "guid": guid,
                "date": parse_pub_date(pub),
                "audioUrl": audio,
                "cover": cover,
                "transcripts": transcripts,
                "source": "rss",
            }
        )
    return items


def fetch_apple_episodes(apple_id: str, limit: int = 200) -> list[dict]:
    url = f"https://itunes.apple.com/lookup?id={apple_id}&entity=podcastEpisode&limit={limit}"
    data = json.loads(http_get(url, timeout=25).decode("utf-8"))
    episodes = []
    for row in data.get("results") or []:
        if row.get("wrapperType") != "podcastEpisode":
            continue
        title = (row.get("trackName") or "").strip()
        if not title:
            continue
        episodes.append(
            {
                "title": title,
                "link": (row.get("trackViewUrl") or "").strip(),
                "guid": str(row.get("trackId") or ""),
                "date": (row.get("releaseDate") or "")[:10],
                "audioUrl": (row.get("episodeUrl") or "").strip(),
                "cover": (row.get("artworkUrl600") or row.get("artworkUrl160") or "").strip(),
                "transcripts": [],
                "source": "apple",
            }
        )
    episodes.sort(key=lambda item: item.get("date") or "", reverse=True)
    return episodes


def discover_remote(show_id: str, source: dict) -> tuple[list[dict], str]:
    """Return (episodes, source_used). Prefer a working RSS feed, then Apple."""
    errors: list[str] = []
    feed_url = (source.get("feedUrl") or "").strip()
    apple_id = str(source.get("appleId") or "").strip()
    kind = source.get("kind") or ("rss" if feed_url else "apple")

    if kind != "apple" and feed_url:
        try:
            items = parse_rss_items(http_get(feed_url, timeout=30))
            if items:
                return items, "rss"
            errors.append("rss returned 0 items")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"rss: {exc}")

    if apple_id:
        try:
            items = fetch_apple_episodes(apple_id)
            if items:
                return items, "apple"
            errors.append("apple returned 0 items")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"apple: {exc}")

    if kind == "apple" and feed_url:
        try:
            items = parse_rss_items(http_get(feed_url, timeout=30))
            if items:
                return items, "rss"
        except Exception as exc:  # noqa: BLE001
            errors.append(f"rss-fallback: {exc}")

    raise RuntimeError(f"{show_id}: no catalog ({'; '.join(errors) or 'no source configured'})")


def load_library() -> dict:
    index = load_json(POD_DIR / "index.json", [])
    shows = load_json(POD_DIR / "shows.json", [])
    sources = load_json(SOURCES_PATH, {})
    youtube = load_json(POD_DIR / "youtube.json", {})
    return {"index": index, "shows": shows, "sources": sources, "youtube": youtube}


def local_urls(episode: dict, youtube_map: dict) -> set[str]:
    urls = set()
    for key in ("sourceUrl", "youtubeUrl", "bilibiliUrl"):
        value = episode.get(key) or ""
        if value:
            urls.add(norm_url(value))
    extra = youtube_map.get(episode.get("slug") or "")
    if extra:
        urls.add(norm_url(extra))
    return {u for u in urls if u}


def local_yt_ids(episode: dict, youtube_map: dict) -> set[str]:
    ids = set()
    for key in ("sourceUrl", "youtubeUrl"):
        yid = extract_yt_id(episode.get(key) or "")
        if yid:
            ids.add(yid)
    extra = extract_yt_id(youtube_map.get(episode.get("slug") or "") or "")
    if extra:
        ids.add(extra)
    return ids


def local_titles(episode: dict) -> list[str]:
    return [episode.get(key) or "" for key in ("englishTitle", "title", "displayTitle", "slug")]


def match_local_to_remote(
    local_episodes: list[dict],
    remote_episodes: list[dict],
    youtube_map: dict | None = None,
) -> tuple[dict[int, int], list[dict], list[dict]]:
    """Match local episodes onto remote catalog rows.

    Returns (local_index -> remote_index, unmatched_local, unmatched_remote).
    """
    youtube_map = youtube_map or {}
    used_remote: set[int] = set()
    mapping: dict[int, int] = {}
    remote_by_date: dict[str, list[int]] = defaultdict(list)
    local_by_date: dict[str, list[int]] = defaultdict(list)
    for i, item in enumerate(remote_episodes):
        if item.get("date"):
            remote_by_date[item["date"]].append(i)
    for i, episode in enumerate(local_episodes):
        if episode.get("date"):
            local_by_date[episode["date"]].append(i)

    def remote_urls(item: dict) -> set[str]:
        urls = {norm_url(item.get("link") or ""), norm_url(item.get("guid") or "")}
        return {u for u in urls if u}

    for li, episode in enumerate(local_episodes):
        urls = local_urls(episode, youtube_map)
        yids = local_yt_ids(episode, youtube_map)
        titles = local_titles(episode)
        nums = episode_numbers(*titles)
        hit = None
        for ri, item in enumerate(remote_episodes):
            if ri in used_remote:
                continue
            if urls & remote_urls(item):
                hit = ri
                break
            remote_yt = extract_yt_id(item.get("link") or "")
            if remote_yt and remote_yt in yids:
                hit = ri
                break
            if any(title_similarity(item.get("title") or "", title) >= 0.78 for title in titles if title):
                hit = ri
                break
            remote_nums = episode_numbers(item.get("title") or "", item.get("guid") or "")
            if nums and (nums & remote_nums):
                local_date = episode.get("date") or ""
                remote_date = item.get("date") or ""
                if not local_date or not remote_date or abs(_date_ord(local_date) - _date_ord(remote_date)) <= 21:
                    hit = ri
                    break
        if hit is None and episode.get("date"):
            candidates = [ri for ri in remote_by_date.get(episode["date"], []) if ri not in used_remote]
            local_same_day = [
                idx
                for idx in local_by_date.get(episode["date"], [])
                if idx not in mapping
            ]
            if len(candidates) == 1 and len(local_same_day) == 1:
                hit = candidates[0]
            else:
                best = None
                best_score = 0.0
                for ri in candidates:
                    score = max((title_similarity(remote_episodes[ri].get("title") or "", title) for title in titles), default=0.0)
                    if score > best_score:
                        best_score = score
                        best = ri
                if best is not None and best_score >= 0.34:
                    hit = best
        if hit is None and episode.get("date"):
            nearby = []
            for ri, item in enumerate(remote_episodes):
                if ri in used_remote or not item.get("date"):
                    continue
                delta = abs(_date_ord(episode["date"]) - _date_ord(item["date"]))
                if 0 < delta <= 2:
                    nearby.append(ri)
            best = None
            best_score = 0.0
            for ri in nearby:
                score = max((title_similarity(remote_episodes[ri].get("title") or "", title) for title in titles), default=0.0)
                if score > best_score:
                    best_score = score
                    best = ri
            if best is not None and best_score >= 0.34:
                hit = best
            elif len(nearby) == 1 and _mostly_cjk(
                " ".join(episode.get(key) or "" for key in ("title", "displayTitle"))
            ):
                hit = nearby[0]
        if hit is None:
            continue
        mapping[li] = hit
        used_remote.add(hit)

    unmatched_local = [local_episodes[i] for i in range(len(local_episodes)) if i not in mapping]
    unmatched_remote = [remote_episodes[i] for i in range(len(remote_episodes)) if i not in used_remote]
    return mapping, unmatched_local, unmatched_remote


def episode_file(slug: str) -> Path:
    return POD_DIR / f"{slug}.json"


def inspect_local_episode(episode: dict) -> dict:
    slug = episode.get("slug") or ""
    path = episode_file(slug)
    reasons: list[str] = []
    warnings: list[str] = []
    if not path.exists():
        return {"slug": slug, "complete": False, "reasons": ["missing-file"], "warnings": []}
    try:
        payload = json.loads(path.read_text())
    except Exception:
        return {"slug": slug, "complete": False, "reasons": ["unreadable-file"], "warnings": []}

    if not (payload.get("summary") or episode.get("summary") or "").strip():
        reasons.append("missing-summary")
    transcript = payload.get("transcript") or []
    if len(transcript) < 5:
        reasons.append("missing-transcript")
    kinds = {section.get("kind") for section in (payload.get("sections") or [])}
    if "summary" not in kinds:
        reasons.append("missing-summary-section")
    if not (POD_DIR / "en" / f"{slug}.json").exists():
        reasons.append("missing-en-overlay")
    gold_missing = [kind for kind in GOLD_SECTIONS if kind not in kinds]
    if gold_missing and set(LEGACY_SECTIONS).issubset(kinds | {"chapters"}):
        warnings.append("legacy-digest")
    elif gold_missing:
        warnings.append("incomplete-gold-sections:" + ",".join(gold_missing))
    cover = payload.get("cover") or episode.get("cover")
    if not cover:
        warnings.append("missing-cover")
    elif not (ROOT / "public" / str(cover).lstrip("/")).exists():
        warnings.append("missing-cover-file")
    return {
        "slug": slug,
        "complete": not reasons,
        "reasons": reasons,
        "warnings": warnings,
        "sectionKinds": sorted(k for k in kinds if k),
        "transcriptSegments": len(transcript),
    }


def audit_show(
    show_id: str,
    library: dict | None = None,
    remote: list[dict] | None = None,
    source_used: str = "",
) -> dict:
    library = library or load_library()
    sources = library["sources"]
    source = sources.get(show_id) or {}
    local = [ep for ep in library["index"] if ep.get("showId") == show_id]
    inspections = [inspect_local_episode(ep) for ep in local]
    incomplete = [row for row in inspections if not row["complete"]]
    warnings = [row for row in inspections if row["warnings"]]
    dates = [ep.get("date") for ep in local if ep.get("date")]
    result = {
        "showId": show_id,
        "local": len(local),
        "latestLocal": max(dates) if dates else "",
        "oldestLocal": min(dates) if dates else "",
        "incompleteLocal": incomplete,
        "warningLocal": warnings,
        "kind": source.get("kind") or "unknown",
        "note": source.get("note") or "",
    }
    if source.get("kind") == "skip":
        result.update({"skipped": True, "reason": source.get("reason") or "non-feed column", "remote": 0, "missing": []})
        return result

    if remote is None:
        remote, source_used = discover_remote(show_id, source)
    mapping, unmatched_local, missing = match_local_to_remote(local, remote, library.get("youtube") or {})
    latest = result["latestLocal"]
    oldest = result["oldestLocal"]
    newer = [item for item in missing if item.get("date") and latest and item["date"] > latest]
    window = [item for item in missing if item.get("date") and oldest and oldest <= item["date"] <= latest]
    historical = [item for item in missing if item not in newer and item not in window]
    result.update(
        {
            "skipped": False,
            "sourceUsed": source_used,
            "remote": len(remote),
            "matched": len(mapping),
            "unmatchedLocal": [
                {"slug": ep.get("slug"), "date": ep.get("date"), "title": ep.get("englishTitle") or ep.get("displayTitle") or ep.get("title")}
                for ep in unmatched_local
            ],
            "missing": missing,
            "missingCount": len(missing),
            "newerMissing": newer,
            "windowMissing": window,
            "historicalMissing": historical,
            "newestRemote": remote[0].get("date") if remote else "",
            "remoteEpisodes": remote,
        }
    )
    return result


def audit_all(show_ids: list[str] | None = None, library: dict | None = None) -> list[dict]:
    library = library or load_library()
    shows = library["shows"]
    wanted = show_ids or [show["showId"] for show in shows]
    reports = []
    for show_id in wanted:
        try:
            reports.append(audit_show(show_id, library=library))
        except Exception as exc:  # noqa: BLE001
            local = [ep for ep in library["index"] if ep.get("showId") == show_id]
            reports.append(
                {
                    "showId": show_id,
                    "local": len(local),
                    "error": str(exc),
                    "missing": [],
                    "missingCount": 0,
                    "incompleteLocal": [inspect_local_episode(ep) for ep in local if not inspect_local_episode(ep)["complete"]],
                }
            )
        time.sleep(0.08)
    return reports


def load_state(path: Path | None = None) -> dict:
    state = load_json(path or STATE_PATH, {"episodes": {}, "updatedAt": ""})
    state.setdefault("episodes", {})
    return state


def save_state(state: dict, path: Path | None = None) -> None:
    state["updatedAt"] = utc_now().strftime("%Y-%m-%dT%H:%M:%SZ")
    write_json(path or STATE_PATH, state)


def episode_key(show_id: str, item: dict) -> str:
    basis = item.get("guid") or item.get("link") or f"{item.get('date')}|{item.get('title')}"
    return f"{show_id}|{basis}"


def in_backoff(state: dict, key: str, now: dt.datetime | None = None) -> bool:
    row = (state.get("episodes") or {}).get(key) or {}
    nxt = row.get("nextRetryAt") or ""
    if not nxt:
        return False
    now = now or utc_now()
    try:
        retry_at = dt.datetime.strptime(nxt, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    except ValueError:
        return False
    return now < retry_at


def record_failure(state: dict, key: str, error: str) -> None:
    row = state["episodes"].setdefault(key, {"attempts": 0})
    row["attempts"] = int(row.get("attempts") or 0) + 1
    row["lastError"] = error[:400]
    row["lastAttemptAt"] = utc_now().strftime("%Y-%m-%dT%H:%M:%SZ")
    hours = min(72, 2 ** min(row["attempts"], 6))
    row["nextRetryAt"] = (utc_now() + dt.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


def record_success(state: dict, key: str) -> None:
    state["episodes"].pop(key, None)


def prioritize_missing(report: dict) -> list[dict]:
    """Newest catch-up first, then holes inside the local window, then history."""
    newer = sorted(report.get("newerMissing") or [], key=lambda item: item.get("date") or "", reverse=True)
    window = sorted(report.get("windowMissing") or [], key=lambda item: item.get("date") or "", reverse=True)
    historical = sorted(report.get("historicalMissing") or [], key=lambda item: item.get("date") or "", reverse=True)
    seen = set()
    ordered = []
    for item in newer + window + historical:
        key = item.get("guid") or item.get("link") or f"{item.get('date')}|{item.get('title')}"
        if key in seen:
            continue
        seen.add(key)
        ordered.append(item)
    return ordered
