# Product

Al's Blog is a personal reading library: 295 deduplicated news items and 71 deep-interview podcasts. There is no account and no backend. Pages are a static export.

## Surfaces

- Home: the latest daily issue, two or three featured episodes, a show rail, and recent issue dates.
- News: 24 daily issues. `/news/:date` is one issue, ordered AI, technology, finance, then military, with a title-only default.
- Podcasts: 32 shows on five shelves. `/podcasts/shows/:showId` lists that show. A timeline is the alternate view.
- Episode: a lecture-style reader. Rich episodes show 核心摘要, 金句, 非共识, 暴论, 实战故事, 经验法则, and 章节脉络 with timestamps. Every episode keeps the full transcript collapsed, with in-transcript search and a bilingual original when the source has one.

## Constraints

The personal name is not shown. ASR pipeline notes (Whisper, 声纹分离, diarization, 字幕误差, errata) are not shown. The site is `noindex, nofollow`. Client routes rewrite to `index.html` on Vercel; `/api`, `/assets`, and `/data` stay outside that rewrite. `/admin` is a password gate reached by URL only, not from the public navigation.
