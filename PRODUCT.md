# Product

AI 碎碎念 is a personal reading library: 295 deduplicated news items and 71 deep-interview podcasts. There is no account and no backend. Pages are a static export.

## Surfaces

- Home: the latest day's news and the newest episodes.
- News: filter by category and date, search title, summary, and source. Source links open in a new tab.
- Podcasts: filter by category and show, search title, guest, and summary.
- Episode: a lecture-style reader. Rich episodes show 核心摘要, 金句, 非共识, 暴论, 实战故事, 经验法则, and 章节脉络 with timestamps. Every episode keeps the full transcript collapsed, with in-transcript search and a bilingual original when the source has one.

## Constraints

The personal name is not shown. ASR pipeline notes (Whisper, 声纹分离, diarization, 字幕误差, errata) are not shown. The site is `noindex, nofollow`. Client routes rewrite to `index.html` on Vercel; `/api`, `/assets`, and `/data` stay outside that rewrite. `/admin` is a password gate reached by URL only, not from the public navigation.
