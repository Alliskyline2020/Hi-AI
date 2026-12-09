#!/usr/bin/env python3
"""
Fix verified podcast show assignments, publish dates, hosts, and categories
across data/podcasts/*.json, index.json, and shows.json.
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POD_DIR = ROOT / "data" / "podcasts"
INDEX_PATH = POD_DIR / "index.json"
SHOWS_PATH = POD_DIR / "shows.json"

NEW_SHOWS = [
    {
        "showId": "bg2pod",
        "name": "BG2Pod",
        "host": "Brad Gerstner & Clark Tang",
        "publisher": "Altimeter / BG2",
        "shelf": "创投与宏观",
        "blurb": "Brad Gerstner 等硅谷顶级科技投资人的深度访谈，聚焦 AI 算力资本支出与商业基本面。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["all-in", "20vc"],
    },
    {
        "showId": "cheeky-pint",
        "name": "Cheeky Pint",
        "host": "John Collison",
        "publisher": "Stripe",
        "shelf": "科技媒体与长访谈",
        "blurb": "Stripe 联合创始人 John Collison 在酒吧里与硅谷创始人、CEO 的深度对谈。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": [],
    },
    {
        "showId": "david-senra",
        "name": "David Senra (Founders)",
        "host": "David Senra",
        "publisher": "Scicomm Media",
        "shelf": "创投与宏观",
        "blurb": "Founders 播客主理人 David Senra 与当代顶尖科技创业者的深度对话。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["invest-like-the-best"],
    },
    {
        "showId": "sources-alex-heath",
        "name": "Sources with Alex Heath",
        "host": "Alex Heath",
        "publisher": "Sources",
        "shelf": "科技媒体与长访谈",
        "blurb": "资深科技记者 Alex Heath 主持的 AI 竞赛一线深度访谈。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["decoder"],
    },
    {
        "showId": "diary-of-a-ceo",
        "name": "The Diary of a CEO",
        "host": "Steven Bartlett",
        "publisher": "FlightStory",
        "shelf": "科技媒体与长访谈",
        "blurb": "Steven Bartlett 主持的全球头部深度访谈播客，涵盖商业、AI 风险与前沿人物。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": [],
    },
    {
        "showId": "bloomberg-circuit",
        "name": "The Circuit (Bloomberg)",
        "host": "Emily Chang",
        "publisher": "Bloomberg Originals",
        "shelf": "科技媒体与长访谈",
        "blurb": "彭博社 Emily Chang 主持的科技领袖深度专访节目。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["odd-lots", "masters-in-business"],
    },
    {
        "showId": "pragmatic-engineer",
        "name": "The Pragmatic Engineer",
        "host": "Gergely Orosz",
        "publisher": "The Pragmatic Engineer",
        "shelf": "AI 访谈与研究",
        "blurb": "Gergely Orosz 主持的软件工程与 AI 编程工具深度技术访谈。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["latent-space"],
    },
    {
        "showId": "42-zhangjing",
        "name": "42章经",
        "host": "曲凯",
        "publisher": "42章经",
        "shelf": "创投与宏观",
        "blurb": "42章经创始人曲凯主理的中文创投与 AI 深度复盘播客。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["zhang-xiaojun"],
    },
    {
        "showId": "lennys-podcast",
        "name": "Lenny's Podcast",
        "host": "Lenny Rachitsky",
        "publisher": "Lenny's Newsletter",
        "shelf": "科技媒体与长访谈",
        "blurb": "产品、增长与 AI 产品实战领域的顶级访谈播客。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["ai-evals-course"],
    },
    {
        "showId": "chuangjian-buildup",
        "name": "创见 Build Up!",
        "host": "尚莞迪 Lydia",
        "publisher": "硅谷创见汇",
        "shelf": "AI 访谈与研究",
        "blurb": "尚莞迪主理的硅谷 AI 科学家与创投深度对话播客。",
        "episodeCount": 0,
        "latestDate": "",
        "relatedShowIds": ["gui-gu-101"],
    },
]

# slug -> fields to update (verified online)
EPISODE_FIXES = {
    # Misclassified out of gui-gu-101
    "2026-10-18-huang-ren-xun-ai-shou-ru-neng": {
        "showId": "bg2pod",
        "date": "2026-10-15",
        "host": "Brad Gerstner & Clark Tang",
    },
    "2026-10-18-zha-ke-bo-ge-de1000yi-mei-yuan": {
        "showId": "cheeky-pint",
        "date": "2026-10-12",
        "host": "John Collison",
    },
    "2026-10-18-da-zao-muse-yu-mark-zuckerberg-gong": {
        "showId": "david-senra",
        "date": "2026-10-11",
        "host": "David Senra",
    },
    "2026-10-17-ma-kezha-ke-bo-ge-tan-meta": {
        "showId": "sources-alex-heath",
        "date": "2026-09-08",
        "host": "Alex Heath",
    },
    "2026-10-15-zhi-bo-hui-fang-jie-yue-zhong": {
        "showId": "standalone-talks",
        "date": "2026-10-13",
    },
    "2026-10-16-quan-cheng-hui-gu-jie-yue-xing": {
        "date": "2026-10-13",
    },
    "2026-09-13-dui-hua-qian-deepmind-cao-yuan-ai": {
        "date": "2026-08-15",
        "host": "陈茜",
    },
    # Misclassified out of lex-fridman-cn
    "2026-09-15-chatgpt-chui-shao-ren-ta-men-gei": {
        "showId": "diary-of-a-ceo",
        "date": "2026-07-13",
        "host": "Steven Bartlett",
    },
    "2026-07-10-peng-bo-she-zui-xin-fang-tan": {
        "showId": "bloomberg-circuit",
        "date": "2026-06-17",
        "host": "Emily Chang",
    },
    "2026-06-24-yu-boris-cherny-yi-qi-gou-jian": {
        "showId": "pragmatic-engineer",
        "date": "2026-03-04",
        "host": "Gergely Orosz",
    },
    # Merge standalone lex-fridman #504 into lex-fridman-cn
    "2026-11-11-lex-fridman-504-ukraine-war": {
        "showId": "lex-fridman-cn",
    },
    # Misclassified out of wandian-liao -> 42-zhangjing
    "2026-07-19-ai-fa-zhan-le-4-nian-ba": {
        "showId": "42-zhangjing",
        "date": "2026-07-19",
        "host": "曲凯",
    },
    # Misclassified out of ai-lian-jin-shu -> chuangjian-buildup
    "2026-08-06-du-jia-dui-hua-ding-ji-ai": {
        "showId": "chuangjian-buildup",
        "date": "2026-04-15",
        "host": "尚莞迪 Lydia",
    },
    # Misclassified out of ai-evals-course -> lennys-podcast
    "2026-09-13-wei-shen-me-ai-ping-gu-shi": {
        "showId": "lennys-podcast",
        "date": "2025-09-25",
        "host": "Lenny Rachitsky",
    },
    # Real publish dates for older Lex Fridman digester episodes
    "2026-07-01-chris-lattner-bian-cheng-yu-ai-de": {"date": "2023-06-02"},
    "2026-07-05-ai-longma-si-ke-neuralink-yu-ren": {"date": "2024-08-02"},
    "2026-07-05-dario-amodei-anthropic-ceo-tan-claude-agi": {"date": "2024-11-11"},
    "2026-06-30-theprimeagen-bian-cheng-ai-duo-dong-zheng": {"date": "2025-03-23"},
    "2026-07-09-scott-horton-fan-zhan-yu-jun-gong": {"date": "2025-08-24"},
    "2026-07-06-2026nian-ren-gong-zhi-neng-xian-zhuang": {"date": "2026-01-31"},
    "2026-07-04-openclaw-yin-bao-hu-lian-wang-de": {"date": "2026-02-12"},
    "2026-07-01-jeff-kaplan-mo-shou-shi-jie-shou": {"date": "2026-03-13"},
    "2026-06-30-huang-ren-xun-ying-wei-da4wan-yi": {"date": "2026-03-23"},
    "2026-07-04-ffmpeg-hu-lian-wang-shi-pin-bei": {"date": "2026-05-06"},
    "2026-06-23-wu-li-xue-zui-da-mi-tuan": {
        "date": "2026-06-03",
        "displayTitle": "物理学最大谜团：反物质、暗能量与万物理论 - Don Lincoln | Lex Fridman 播客 #497",
    },
    # Category fix for #500 Khabib Nurmagomedov
    "2026-08-12-lex-500-khabib-nurmagomedov": {"category": "科技与产品"},
    # Verified publish dates for tai-xian-zhi-huo episodes
    "2026-08-06-wan-zheng-ban-yi-ren-gong-si": {"date": "2026-07-19"},
    "2026-08-06-wan-zheng-ban-da-mo-xing-ban": {"date": "2026-07-24"},
    "2026-08-06-wan-zheng-ban-ai-ying-yong-neng": {"date": "2026-06-28"},
}


def main():
    shows = json.loads(SHOWS_PATH.read_text())
    show_by_id = {s["showId"]: s for s in shows}
    for ns in NEW_SHOWS:
        if ns["showId"] not in show_by_id:
            shows.append(ns)
            show_by_id[ns["showId"]] = ns

    idx = json.loads(INDEX_PATH.read_text())
    idx_by_slug = {e["slug"]: e for e in idx}

    changed = 0
    for slug, patch in EPISODE_FIXES.items():
        ep_path = POD_DIR / f"{slug}.json"
        if not ep_path.exists() or slug not in idx_by_slug:
            print(f"WARN missing: {slug}")
            continue
        ep = json.loads(ep_path.read_text())
        meta = idx_by_slug[slug]

        if "showId" in patch:
            sh = show_by_id[patch["showId"]]
            for obj in (ep, meta):
                obj["showId"] = sh["showId"]
                obj["show"] = sh["name"]
                obj["showName"] = sh["name"]
                obj["showRaw"] = sh["name"]
                obj["publisher"] = sh["publisher"]
                obj["shelf"] = sh["shelf"]
                if "host" not in patch:
                    obj["host"] = sh["host"]

        for field in ("date", "host", "category", "displayTitle"):
            if field in patch:
                ep[field] = patch[field]
                meta[field] = patch[field]
                if field == "displayTitle":
                    ep["title"] = patch[field]
                    meta["title"] = patch[field]

        ep_path.write_text(json.dumps(ep, ensure_ascii=False, indent=2) + "\n")
        changed += 1

    # Recompute counts & remove empty shows (like old lex-fridman / wandian-liao)
    idx.sort(key=lambda e: (e.get("date") or "", e.get("slug") or ""), reverse=True)
    kept_shows = []
    for s in shows:
        rows = [e for e in idx if e.get("showId") == s["showId"]]
        if not rows:
            print(f"Removed empty show: {s['showId']} ({s['name']})")
            continue
        s["episodeCount"] = len(rows)
        s["latestDate"] = max((r.get("date") or "" for r in rows), default="")
        kept_shows.append(s)

    INDEX_PATH.write_text(json.dumps(idx, ensure_ascii=False, indent=2) + "\n")
    SHOWS_PATH.write_text(json.dumps(kept_shows, ensure_ascii=False, indent=2) + "\n")
    print(f"Updated {changed} episodes; {len(idx)} total episodes across {len(kept_shows)} shows.")


if __name__ == "__main__":
    main()
