#!/usr/bin/env python3
"""Unit tests for podcast gap detection and backfill queue helpers."""
from __future__ import annotations

import datetime as dt
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from podcast_gaps import (  # noqa: E402
    episode_key,
    episode_numbers,
    in_backoff,
    inspect_local_episode,
    make_slug,
    match_local_to_remote,
    norm_url,
    parse_rss_items,
    prioritize_missing,
    record_failure,
    title_similarity,
)

RSS_FIXTURE = b"""<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
     xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>Fixture Show</title>
    <item>
      <title>Marc Levinson on How UPS Created Modern Logistics</title>
      <link>https://example.com/ups</link>
      <guid>guid-ups</guid>
      <pubDate>Thu, 26 Nov 2026 08:00:00 GMT</pubDate>
      <enclosure url="https://cdn.example.com/ups.mp3" type="audio/mpeg"/>
      <itunes:image href="https://cdn.example.com/ups.jpg"/>
      <podcast:transcript url="https://cdn.example.com/ups.vtt" type="text/vtt"/>
    </item>
    <item>
      <title>How AI Is Forcing China to Reshape Industrial Policy</title>
      <link>https://example.com/china-ai</link>
      <guid>guid-china</guid>
      <pubDate>Fri, 21 Nov 2026 08:00:00 GMT</pubDate>
      <enclosure url="https://cdn.example.com/china.mp3" type="audio/mpeg"/>
    </item>
  </channel>
</rss>
"""


class ParseRssTests(unittest.TestCase):
    def test_parse_rss_items(self):
        items = parse_rss_items(RSS_FIXTURE)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["date"], "2026-11-26")
        self.assertEqual(items[0]["audioUrl"], "https://cdn.example.com/ups.mp3")
        self.assertEqual(items[0]["cover"], "https://cdn.example.com/ups.jpg")
        self.assertEqual(items[0]["transcripts"][0]["url"], "https://cdn.example.com/ups.vtt")
        self.assertEqual(items[1]["guid"], "guid-china")


class MatchTests(unittest.TestCase):
    def setUp(self):
        self.remote = parse_rss_items(RSS_FIXTURE)

    def test_match_by_url(self):
        local = [{"slug": "a", "date": "2026-11-26", "sourceUrl": "https://example.com/ups", "title": "other"}]
        mapping, unmatched_local, missing = match_local_to_remote(local, self.remote)
        self.assertEqual(mapping, {0: 0})
        self.assertEqual(unmatched_local, [])
        self.assertEqual(len(missing), 1)

    def test_match_translated_title_by_unique_date(self):
        local = [
            {
                "slug": "2026-11-26-odd-lots-ups",
                "date": "2026-11-26",
                "sourceUrl": "https://www.youtube.com/watch?v=RAgqQYCEWKs",
                "title": "UPS logistics",
                "displayTitle": "UPS logistics",
            }
        ]
        mapping, unmatched_local, missing = match_local_to_remote(local, self.remote)
        self.assertEqual(mapping, {0: 0})
        self.assertEqual(unmatched_local, [])
        self.assertEqual([item["guid"] for item in missing], ["guid-china"])

    def test_match_by_english_title(self):
        local = [
            {
                "slug": "x",
                "date": "2026-11-20",
                "englishTitle": "How AI Is Forcing China to Reshape Industrial Policy",
                "title": "AI policy",
            }
        ]
        mapping, _, missing = match_local_to_remote(local, self.remote)
        self.assertEqual(mapping, {0: 1})
        self.assertEqual(len(missing), 1)

    def test_match_lex_episode_number(self):
        remote = [
            {"title": "#497 - Biggest Mysteries in Physics", "link": "https://lexfridman.com/don-lincoln", "guid": "497", "date": "2026-05-29"},
            {"title": "#496 - Other", "link": "https://lexfridman.com/other", "guid": "496", "date": "2026-05-01"},
        ]
        local = [
            {
                "slug": "2026-06-03-lex-497-don-lincoln",
                "date": "2026-06-03",
                "title": "physics mysteries",
                "englishTitle": "physics mysteries",
                "sourceUrl": "https://www.youtube.com/watch?v=1M3Vdl6DRkU",
            }
        ]
        mapping, unmatched_local, missing = match_local_to_remote(local, remote)
        self.assertEqual(mapping, {0: 0})
        self.assertEqual(unmatched_local, [])
        self.assertEqual(missing[0]["guid"], "496")

    def test_similarity_helper(self):
        self.assertGreaterEqual(
            title_similarity(
                "How AI Is Forcing China to Reshape Industrial Policy",
                "How AI Is Forcing China to Reshape Industrial Policy",
            ),
            0.99,
        )

    def test_apple_percent_encoding_is_not_an_episode_number(self):
        link = "https://podcasts.apple.com/us/podcast/162-2026-2027%E8%B7%A8%E5%B9%B4/id1634356920?i=1000810207658"
        self.assertEqual(episode_numbers(link), set())
        self.assertEqual(episode_numbers("162. 跨年对谈"), {162})
        self.assertEqual(episode_numbers("2025-08-18-112-zhang-xiaojun"), {112})

    def test_youtube_urls_keep_video_id(self):
        self.assertEqual(
            norm_url("https://www.youtube.com/watch?v=RAgqQYCEWKs&t=12"),
            "https://www.youtube.com/watch?v=RAgqQYCEWKs",
        )
        self.assertNotEqual(
            norm_url("https://www.youtube.com/watch?v=RAgqQYCEWKs"),
            norm_url("https://www.youtube.com/watch?v=stp-Jc8nHfI"),
        )

    def test_near_date_cjk_title_matches(self):
        remote = [
            {
                "title": "Godfather of AI Geoffrey Hinton: If superintelligence wants humanity gone",
                "link": "https://example.com/hinton",
                "guid": "hinton",
                "date": "2026-11-14",
            }
        ]
        local = [
            {
                "slug": "2026-11-15-firing-line-geoffrey-hinton",
                "date": "2026-11-13",
                "title": "辛顿：如果超级智能想让人类消失，“我们就完了”",
                "sourceUrl": "https://www.youtube.com/watch?v=aaaaaaaaaaa",
            }
        ]
        mapping, unmatched_local, missing = match_local_to_remote(local, remote)
        self.assertEqual(mapping, {0: 0})
        self.assertEqual(unmatched_local, [])
        self.assertEqual(missing, [])


class CompletenessTests(unittest.TestCase):
    def test_missing_file_is_incomplete(self):
        row = inspect_local_episode({"slug": "definitely-missing-episode-slug"})
        self.assertFalse(row["complete"])
        self.assertIn("missing-file", row["reasons"])


class QueueTests(unittest.TestCase):
    def test_prioritize_newer_then_window_then_history(self):
        report = {
            "newerMissing": [{"date": "2026-12-31", "title": "new", "guid": "n"}],
            "windowMissing": [{"date": "2026-11-26", "title": "hole", "guid": "w"}],
            "historicalMissing": [{"date": "2020-01-01", "title": "old", "guid": "h"}],
        }
        ordered = prioritize_missing(report)
        self.assertEqual([item["guid"] for item in ordered], ["n", "w", "h"])

    def test_backoff_and_slug(self):
        state = {"episodes": {}}
        key = episode_key("odd-lots", {"guid": "guid-ups", "title": "UPS"})
        record_failure(state, key, "timeout")
        self.assertTrue(in_backoff(state, key, now=dt.datetime.now(dt.timezone.utc)))
        slug = make_slug("2026-11-26", "odd-lots", "Marc Levinson on How UPS Created Modern Logistics")
        self.assertTrue(slug.startswith("2026-11-26-odd-lots-"))


if __name__ == "__main__":
    unittest.main()
