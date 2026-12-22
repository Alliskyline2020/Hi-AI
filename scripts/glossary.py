#!/usr/bin/env python3
"""Reusable tech-domain ASR correction glossary.

apply_glossary(text) fixes unambiguous Chinese/English speech-to-text
misrecognitions (and canonicalizes common product/company spellings).
Rules live in tech_glossary.json next to this file. Episode-specific
rules (short tokens that would be unsafe globally, e.g. minus→Manus)
are applied only when episode= is passed.

Never use over-broad patterns: short common words such as red, max,
pick, CPU, honest, minus, medicine, manager, cursor are not global rules.
HTML entities (e.g. &#x27;) are decoded before rules run.
"""
from __future__ import annotations

import html
import json
import re
import sys
from pathlib import Path

DEFAULT_PATH = Path(__file__).resolve().parent / "tech_glossary.json"

_ILLEGAL_FS = re.compile(r'[/\\:*?"<>|\x00]')

# Cache loaded files so daily + summary builders can call this freely.
_CACHE: dict[Path, dict] = {}


def safe_zh_filename(title: str, suffix: str = ".html", max_len: int = 80) -> str:
    """Build a filesystem-safe Chinese (or translated) HTML filename."""
    name = re.sub(r"\s+", "", (title or "").strip())
    name = _ILLEGAL_FS.sub("", name)
    name = name.strip(" .-_")
    if len(name) > max_len:
        name = name[:max_len].rstrip(" .-_")
    if not name:
        name = "播客总结"
    if suffix and not suffix.startswith("."):
        suffix = "." + suffix
    return name + (suffix or "")


def load_glossary(path: str | Path | None = None) -> dict:
    p = Path(path) if path else DEFAULT_PATH
    if p not in _CACHE:
        _CACHE[p] = json.loads(p.read_text(encoding="utf-8"))
    return _CACHE[p]


def reload_glossary(path: str | Path | None = None) -> dict:
    p = Path(path) if path else DEFAULT_PATH
    _CACHE.pop(p, None)
    return load_glossary(p)


def _iter_rules(data: dict, extra=None, episode: str | None = None, tags=None):
    rules = list(data.get("rules") or [])
    if episode:
        ep = (data.get("episode_rules") or {}).get(episode) or []
        rules.extend(ep)
    if extra:
        rules.extend(extra)
    if tags:
        want = set(tags)
        rules = [r for r in rules if want.intersection(r.get("tags") or [])]
    return rules


def _compile_one(src: str, rule: dict):
    mode = rule.get("mode") or ("words" if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 .+\-]*", src) else "literal")
    flags = re.IGNORECASE if "i" in (rule.get("flags") or "") else 0
    if mode == "regex":
        pat = src
    elif mode == "words":
        # Custom ASCII boundaries so CJK on either side still counts as an edge
        # (Python \b does not, because \w includes CJK letters).
        pat = r"(?<![A-Za-z0-9])" + re.escape(src) + r"(?![A-Za-z0-9])"
    else:
        pat = re.escape(src)
    return re.compile(pat, flags)


def _expand(rules) -> list[tuple[str, dict, re.Pattern]]:
    items = []
    for rule in rules:
        if not rule.get("to"):
            continue
        srcs = rule.get("from")
        if srcs is None:
            continue
        if isinstance(srcs, str):
            srcs = [srcs]
        for src in srcs:
            if not src or src == rule["to"]:
                # Allow same-string canonicalization only when case may change.
                if not src or ("i" not in (rule.get("flags") or "") and src == rule["to"]):
                    continue
            items.append((src, rule))
    # Longest source first so "Chat GPT" wins over "GPT".
    items.sort(key=lambda x: len(x[0]), reverse=True)
    compiled = []
    for src, rule in items:
        try:
            compiled.append((src, rule, _compile_one(src, rule)))
        except re.error as e:
            raise ValueError(f"bad glossary rule {rule.get('id')!r} from={src!r}: {e}") from e
    return compiled


def apply_glossary(
    text: str,
    rules=None,
    *,
    path: str | Path | None = None,
    extra=None,
    episode: str | None = None,
    tags=None,
    report: bool = False,
):
    """Apply glossary corrections to a string.

    Longest match first. Replacements are inserted via sentinels so a later,
    shorter rule cannot rewrite the output of an earlier one.
    Returns text, or (text, [(id, src, to, count), ...]) when report=True.
    """
    if text is None:
        return (text, []) if report else text
    if not isinstance(text, str) or not text:
        return (text, []) if report else text
    # Decode HTML entities first so "what&#x27;s app" can match WhatsApp rules.
    if "&#" in text or "&amp;" in text or "&quot;" in text or "&lt;" in text or "&gt;" in text or "&apos;" in text:
        text = html.unescape(text)
    if rules is None:
        data = load_glossary(path)
        rules = _iter_rules(data, extra=extra, episode=episode, tags=tags)
    else:
        rules = list(rules)
        if extra:
            rules.extend(extra)
    compiled = _expand(rules)
    out = text
    sentinels: list[tuple[str, str]] = []
    counts: list[tuple[str, str, str, int]] = []
    for i, (src, rule, pat) in enumerate(compiled):
        token = f"\x00G{i}\x00"
        out, n = pat.subn(token, out)
        if n:
            sentinels.append((token, rule["to"]))
            counts.append((rule.get("id") or src, src, rule["to"], n))
    for token, dest in sentinels:
        out = out.replace(token, dest)
    return (out, counts) if report else out


def apply_glossary_deep(obj, **kwargs):
    """Recursively apply to every string in lists / tuples / dicts.

    With report=True returns (obj, merged counts). Keys of dicts are not rewritten.
    """
    report = kwargs.pop("report", False)
    merged: dict[tuple, int] = {}

    def add(counts):
        for row in counts:
            key = row[:3]
            merged[key] = merged.get(key, 0) + row[3]

    def walk(x):
        if isinstance(x, str):
            if report:
                y, c = apply_glossary(x, report=True, **kwargs)
                add(c)
                return y
            return apply_glossary(x, **kwargs)
        if isinstance(x, list):
            return [walk(i) for i in x]
        if isinstance(x, tuple):
            return tuple(walk(i) for i in x)
        if isinstance(x, dict):
            return {k: walk(v) for k, v in x.items()}
        return x

    out = walk(obj)
    if report:
        counts = [(i, s, t, n) for (i, s, t), n in merged.items()]
        counts.sort(key=lambda r: -r[3])
        return out, counts
    return out


def _self_check() -> int:
    tests = [
        ("CHAGPT刚出来", "ChatGPT刚出来", None),
        ("chat gbt的月活", "ChatGPT的月活", None),
        ("based on what's app", "based on WhatsApp", None),
        ("去SANFRANCISCO跟团队", "去San Francisco跟团队", None),
        ("work kflow这种做法", "workflow这种做法", None),
        ("在我的那套奔驰Mark上面", "在我的那套benchmark上面", None),
        ("GITHUB上拿到 stars", "GitHub上拿到 stars", None),
        ("red apple and maximum", "red apple and maximum", None),  # must not touch
        ("给MIS布置一个任务", "给Manus布置一个任务", "BV1eEyGz9EaP"),
        ("一条极客啊，极客是个国内一个社交媒体", "一条即刻啊，即刻是个国内一个社交媒体", "BV1eEyGz9EaP"),
        ("不要改小红书", "不要改小红书", "BV1eEyGz9EaP"),
        ("加入小红之前", "加入Red之前", "BV1eEyGz9EaP"),
        ("sunset的那个浏览器", "sunset的那个浏览器", "BV1eEyGz9EaP"),  # minus/unset must not hit sunset
        # v3 global typo / context rules
        ("除了CURSR和win server", "除了Cursor和Windsurf", None),
        ("cursor和win surf的能力", "cursor和Windsurf的能力", None),  # bare cursor stays global-safe
        ("cursor和win surf的能力", "Cursor和Windsurf的能力", "BV1eEyGz9EaP"),
        ("比如说在Manus is发布两三个月之后", "比如说在Manus 发布两三个月之后", None),
        ("Manus is3月份的那个发布", "Manus 3月份的那个发布", None),
        ("关于man是怎么诞生的", "关于Manus 是怎么诞生的", None),
        ("冲到八九百，TP892M的TPM了", "冲到八九百 M 的 TPM了", None),
        ("what&#x27;s app预约", "WhatsApp预约", None),
        ("XGITHUB上发", "GitHub上发", None),
        ("一个DAAU", "一个DAU", None),
        ("发布那个GBT5的时候", "发布那个GPT-5的时候", None),
        ("GBT5.5的时候", "GPT-5.5的时候", None),
        ("在那个ATHROPIC的团队", "在那个Anthropic的团队", None),
        ("WATCHP预约", "WhatsApp预约", None),
        ("chi p t非常好用", "ChatGPT非常好用", None),
        ("2022年chi g b诞生", "2022年ChatGPT诞生", None),
        ("大圆模型HIGPT已经发布", "大圆模型ChatGPT已经发布", None),
        # v3 episode-scoped
        ("大家都记得MAOIS这个设计", "大家都记得Manus这个设计", "BV1eEyGz9EaP"),
        ("more entagence", "more intelligence", "BV1eEyGz9EaP"),
        ("general engent的", "general agent的", "BV1eEyGz9EaP"),
        ("negis system进行打通", "legacy system进行打通", "BV1eEyGz9EaP"),
        ("作为AIFUNTER", "作为AI founder", "BV1eEyGz9EaP"),
        ("MANAGSTER的这个名字", "Manus的这个名字", "BV1eEyGz9EaP"),
        ("在这个man and manners那个地方", "在这个Mens et Manus那个地方", "BV1eEyGz9EaP"),
        ("刚才跟RUBBY也在聊", "刚才跟Ruby也在聊", "BV1eEyGz9EaP"),
        ("peek是我们公司的chief", "Peak是我们公司的chief", "BV1eEyGz9EaP"),
        ("没有被UBER1统天下", "没有被Uber 一统天下", "BV1eEyGz9EaP"),
        ("去找NUSNTU的学生", "去找NUS、NTU的学生", "BV1eEyGz9EaP"),
        ("一个TRANSLOR什么之类的", "一个translator什么之类的", "BV1eEyGz9EaP"),
        ("只给ENGINEERER", "只给engineer", "BV1eEyGz9EaP"),
        ("那确实BULSHIT", "那确实bullshit", "BV1eEyGz9EaP"),
        ("但是以VENTUALLY来说", "但是以eventually来说", "BV1eEyGz9EaP"),
        ("red apple and cursor arrow", "red apple and cursor arrow", None),  # bare cursor must not change globally
        # v3.1 Personal AI
        ("我们最近在做一款新的产品，叫 Q 嘛对吧", "我们最近在做一款新的产品，叫 Cue 嘛对吧", None),
        ("我现在个人生活已经完全离不开 Q 了", "我现在个人生活已经完全离不开 Cue 了", None),
        ("我们在推广 Q 的过程当中", "我们在推广 Cue 的过程当中", None),
        ("全都交给 Q 了", "全都交给 Cue 了", None),
        ("让他们把 Q 跟内部系统连接", "让他们把 Q 跟内部系统连接", None),  # bare Q stays global-safe
        ("让他们把 Q 跟内部系统连接", "让他们把 Cue 跟内部系统连接", "BV1eEyGz9EaP"),
        ("Q1 earnings and a Q&A on QPS", "Q1 earnings and a Q&A on QPS", "BV1eEyGz9EaP"),
        ("发布像 instinct 这样的，基于 WhatsApp 的产品", "发布像 Instinct 这样的，基于 WhatsApp 的产品", None),
        ("我们看 personal agent instinct", "我们看 personal agent Instinct", None),
        ("killer consumer instincts remain", "killer consumer instincts remain", None),  # noun stays global
        ("我很喜欢 instinct，这产品", "我很喜欢 instinct，这产品", None),  # bare instinct stays global
        ("我很喜欢 instinct，这产品", "我很喜欢 Instinct，这产品", "BV1eEyGz9EaP"),
        ("莫妮卡呢是一个浏览器插件", "Monica呢是一个浏览器插件", None),
        ("转写作 cloud code", "转写作 Claude Code", None),
        ("放出类似 Open Claw 这样的东西", "放出类似 OpenClaw 这样的东西", None),
        ("CLAWDBOT 和 moltbot", "OpenClaw 和 OpenClaw", None),
        ("notebook lm 和 NOTEBOOKLM", "NotebookLM 和 NotebookLM", None),
        ("rabbit r1 和 Humane AI Pin", "Rabbit R1 和 Humane Ai Pin", None),
        ("GENSPARK 和 fellou 和 pokee", "Genspark 和 Fellou 和 Pokee", None),
        ("a bowl of granola and Q4 guidance", "a bowl of granola and Q4 guidance", None),
        ("FACEBOOKMEUSE 里面可能", "Facebook、Muse 里面可能", "BV1eEyGz9EaP"),
    ]
    failed = 0
    for src, expect, ep in tests:
        got = apply_glossary(src, episode=ep)
        ok = got == expect
        print(("OK " if ok else "FAIL"), repr(src), "→", repr(got), "" if ok else f"(expected {expect!r})")
        failed += not ok
    # Filename helper
    fn = safe_zh_filename("Manus创始人张涛北大AI课：技术与人的边界")
    print("filename", fn)
    if fn != "Manus创始人张涛北大AI课：技术与人的边界.html":
        print("FAIL filename")
        failed += 1
    data = load_glossary()
    n_global = sum(len(r["from"] if isinstance(r.get("from"), list) else [r.get("from")]) for r in data.get("rules") or [])
    n_rules = len(data.get("rules") or [])
    n_ep = sum(len(v) for v in (data.get("episode_rules") or {}).values())
    print(f"glossary: {n_rules} global rules ({n_global} patterns), {n_ep} episode-specific rules")
    return failed


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] in {"-t", "--test"}:
        sys.exit(_self_check())
    text = sys.stdin.read() if len(sys.argv) < 2 else Path(sys.argv[1]).read_text(encoding="utf-8")
    ep = None
    if "--episode" in sys.argv:
        ep = sys.argv[sys.argv.index("--episode") + 1]
    out, counts = apply_glossary(text, episode=ep, report=True)
    sys.stdout.write(out)
    if counts:
        total = sum(c[-1] for c in counts)
        sys.stderr.write(f"# {len(counts)} rules, {total} replacements\n")
        for row in sorted(counts, key=lambda r: -r[3])[:40]:
            sys.stderr.write(f"#   {row[3]:4d}  {row[1]} → {row[2]}  [{row[0]}]\n")
