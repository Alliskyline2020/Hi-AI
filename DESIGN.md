# Design

The site is a reading journal. The lecture page and the archive share one ground: warm paper, forest green, and a gold rule. They do not share the same furniture.

## World

Tokens come from the Manus lecture HTML: paper `#f6f1e6`, ink `#1d1a16`, green `#1f4a3d`, gold `#a8741a`. Titles are Noto Serif SC. Body is Noto Sans SC. The paper carries a faint dot, the same ground as the lecture file.

## Shell (Read)

Home, news, and the podcast archive are a single column, about 42rem. The masthead is a serif wordmark with a gold underline and plain text navigation. Search is an underline field. Category filters are words, not pills; the current word takes green type and a gold underline. Entries are bibliographic: a date in green, a serif title, a muted meta line, a short summary, separated by hairline rules. No cards, no eyebrows, no stat hero.

## Reader

`/podcasts/:slug` ports the lecture HTML: section rules, gold quote cards, teal contrarian pairs, dark sharp takes, indigo stories, olive playbook cards, the chapter spine, and the collapsed transcript with monospace timestamps. That structure is the reference, including its numbered section openers, because the lecture is a sequence. Daily episodes use the same type, rules, and transcript, and only render the sections they actually have.
