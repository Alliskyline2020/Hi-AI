import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { episodeTitle, verticalLong } from "../catalog";
import { loadEpisode, loadPodcasts } from "../data";
import { useLoad, useTitle } from "../useLibrary";
import { formatClock, formatDay, highlight, isAsrDisclaimer, matchesQuery, speakerColor, splitParagraphs, timestampHref, visibleText } from "../text";
import type { Episode, InsightItem, InsightSection, TranscriptSegment } from "../types";

const SECTION_EN: Record<string, string> = {
  summary: "Overview",
  quotes: "Pull Quotes",
  contrarian: "Contrarian",
  hotTakes: "Sharp Takes",
  stories: "Stories",
  heuristics: "Playbook",
  chapters: "Chapters",
  viewpoints: "Points",
  takeaways: "Takeaways",
};

const STATS: Array<[InsightSection["kind"], string, string]> = [
  ["quotes", "金句", "k-q"],
  ["contrarian", "非共识", "k-c"],
  ["hotTakes", "暴论", "k-s"],
  ["stories", "故事", "k-st"],
  ["heuristics", "经验", "k-pb"],
];

export function EpisodePage() {
  const { slug = "" } = useParams();
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  const state = useLoad(() => loadEpisode(slug), slug);
  useTitle(state.status === "ready" ? `${state.data.displayTitle} · AI 碎碎念` : "深度播客 · AI 碎碎念");

  if (state.status === "loading") return <p className="notice journal">正在展开这一篇。</p>;
  if (state.status === "error") return <p className="notice journal">{state.error}</p>;
  return <Reader episode={cleanEpisode(state.data)} backQuery={query} />;
}

function Reader({ episode, backQuery }: { episode: Episode; backQuery: string }) {
  const catalog = useLoad(loadPodcasts, "podcasts");
  const indexed = catalog.status === "ready" ? catalog.data.find((item) => item.slug === episode.slug) : undefined;
  const showName = indexed?.showName || episode.show;
  const showId = indexed?.showId;
  const host = indexed?.host;
  const title = episodeTitle({ ...episode, showName, showRaw: indexed?.showRaw || episode.show });
  const [open, setOpen] = useState(false);
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  const [speakerFilter, setSpeakerFilter] = useState("");
  const back = backQuery ? `/podcasts?q=${encodeURIComponent(backQuery)}` : "/podcasts";
  useTitle(`${title} · AI 碎碎念`);
  const hasOriginal = episode.transcript.some((segment) => segment.original);
  const speakers = useMemo(() => {
    const names: string[] = [];
    for (const segment of episode.transcript) {
      if (segment.speaker && !names.includes(segment.speaker)) names.push(segment.speaker);
    }
    return names;
  }, [episode.transcript]);
  const visibleTranscript = useMemo(() => {
    const needle = transcriptQuery.trim();
    return episode.transcript.filter((segment) => {
      if (speakerFilter && segment.speaker !== speakerFilter) return false;
      return matchesQuery(needle, [segment.text, segment.original, segment.speaker]);
    });
  }, [episode.transcript, transcriptQuery, speakerFilter]);
  const hasVideo = Boolean(timestampHref(episode, 0));
  const stats = STATS.flatMap(([kind, label, className]) => {
    const count = episode.sections.find((item) => item.kind === kind)?.items?.length ?? 0;
    return count > 0 ? [{ kind, label, className, count }] : [];
  });

  let sectionIndex = 0;

  return (
    <article className="lecture">
      <div className="wrap">
        <p className="back">
          <Link to={back}>深度播客</Link>
          {showId ? (
            <>
              <span> / </span>
              <Link to={`/podcasts/shows/${showId}`}>{showName}</Link>
            </>
          ) : null}
        </p>
        <header className="hero">
          <p className="kicker">{showName || verticalLong(episode.category)}</p>
          <h1>{title}</h1>
          {episode.englishTitle && episode.englishTitle !== title ? <p className="subtitle">{episode.englishTitle}</p> : null}
          <p className="byline">
            {host ? <b>{host}</b> : null}
            {host && episode.guest ? " · " : null}
            {episode.guest ? <span>{episode.guest}</span> : null}
          </p>
          <div className="meta-grid">
            {episode.date ? <div><span>日期</span>{formatDay(episode.date)}</div> : null}
            {episode.category ? <div><span>主题</span>{verticalLong(episode.category)}</div> : null}
            {showName ? <div><span>栏目</span>{showId ? <Link to={`/podcasts/shows/${showId}`}>{showName}</Link> : showName}</div> : null}
            {episode.sourceUrl ? (
              <div>
                <span>原片</span>
                <a href={episode.sourceUrl} target="_blank" rel="noopener noreferrer">{episode.sourceLabel || "打开"}</a>
              </div>
            ) : null}
          </div>
          {episode.transcript.length > 0 ? <div className="badges"><span className="badge">全文 {episode.transcript.length} 段</span></div> : null}
          {stats.length >= 3 ? (
            <div className="stats">
              {stats.map((stat) => (
                <a key={stat.kind} className={stat.className} href={`#${stat.kind}`}>
                  <b>{stat.count}</b>
                  <span>{stat.label}</span>
                </a>
              ))}
            </div>
          ) : null}
        </header>

        {episode.sections.map((section) => {
          sectionIndex += 1;
          return <SectionBlock key={section.id} section={section} episode={episode} index={sectionIndex} />;
        })}

        {episode.transcript.length > 0 ? (
          <section id="transcript">
            <div className="sec-h">
              <span className="num">{String(sectionIndex + 1).padStart(2, "0")}</span>
              <h2>完整逐字稿</h2>
              <span className="en">Full Transcript</span>
            </div>
            <p className="lead">{hasVideo ? "有视频的时间码可以跳到原片。全文默认收起，需要时再展开。" : "这篇没有可跳转的视频，时间码只作标记。全文默认收起。"}</p>
            {speakers.length >= 2 ? (
              <div className="cast" role="toolbar" aria-label="角色">
                <button type="button" aria-pressed={speakerFilter === ""} onClick={() => setSpeakerFilter("")}>全部角色</button>
                {speakers.map((name) => (
                  <button key={name} type="button" aria-pressed={speakerFilter === name} onClick={() => setSpeakerFilter(name)}>
                    <i style={{ background: speakerColor(name) }} />
                    {name}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="tx-tools">
              <div className="search">
                <input
                  value={transcriptQuery}
                  placeholder="在逐字稿里找"
                  aria-label="在逐字稿里搜索"
                  onChange={(event) => setTranscriptQuery(event.target.value)}
                />
              </div>
              <span className="hits">{transcriptQuery.trim() ? `${visibleTranscript.length} 段` : `${episode.transcript.length} 段`}</span>
              {hasOriginal ? (
                <button className="btn ghost" type="button" aria-pressed={showOriginal} onClick={() => setShowOriginal((value) => !value)}>
                  {showOriginal ? "收起原文" : "对照原文"}
                </button>
              ) : null}
              <button className="btn" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                {open ? "收起全文" : "展开全文"}
              </button>
            </div>
            <div className={open ? "tx open" : "tx"}>
              {visibleTranscript.map((segment, index) => (
                <Segment key={`${segment.timestamp ?? "t"}-${index}`} segment={segment} episode={episode} query={transcriptQuery} showOriginal={showOriginal} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </article>
  );
}

function SectionBlock({ section, episode, index }: { section: InsightSection; episode: Episode; index: number }) {
  const paragraphs = (section.paragraphs ?? []).filter(Boolean);
  const items = (section.items ?? []).filter((item) => item.text);
  if (paragraphs.length === 0 && items.length === 0) return null;
  const heading = (
    <div className="sec-h">
      <span className="num">{String(index).padStart(2, "0")}</span>
      <h2>{section.title}</h2>
      {SECTION_EN[section.kind] ? <span className="en">{SECTION_EN[section.kind]}</span> : null}
    </div>
  );

  if (section.kind === "summary") {
    return (
      <section id="summary">
        {heading}
        <div className="ov"><div className="sum">{paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}</div></div>
      </section>
    );
  }

  if (section.kind === "chapters") {
    return (
      <section id="chapters">
        {heading}
        <ol className="chapters">
          {items.map((item, i) => <Chapter key={i} item={item} episode={episode} />)}
        </ol>
      </section>
    );
  }

  if (section.kind === "quotes") {
    return (
      <section id="quotes">
        {heading}
        <p className="lead">{timestampHref(episode, 0) ? "有视频的时间码可以跳到原片对应位置。" : "时间码标出谈话里的位置。"}</p>
        <div className="quotes">
          {items.map((item, i) => <Quote key={i} item={item} episode={episode} />)}
        </div>
      </section>
    );
  }

  if (section.kind === "contrarian") {
    return (
      <section id="contrarian">
        {heading}
        <p className="lead">先列出讲者所反驳的常见看法，再给出其判断。</p>
        {items.map((item, i) => <Contra key={i} item={item} episode={episode} />)}
      </section>
    );
  }

  if (section.kind === "hotTakes") {
    return (
      <section id="sharp">
        {heading}
        <div className="sharps">
          {items.map((item, i) => <Sharp key={i} item={item} episode={episode} index={i} />)}
        </div>
      </section>
    );
  }

  if (section.kind === "stories") {
    return (
      <section id="stories">
        {heading}
        <div className="stories">
          {items.map((item, i) => <Story key={i} item={item} episode={episode} />)}
        </div>
      </section>
    );
  }

  if (section.kind === "heuristics") {
    return (
      <section id="heuristics">
        {heading}
        <div className="pbs">
          {items.map((item, i) => <Play key={i} item={item} episode={episode} index={i} />)}
        </div>
      </section>
    );
  }

  return (
    <section id={section.kind}>
      {heading}
      <ol className="points">
        {items.map((item, i) => (
          <li key={i}>
            <span className="n">{String(i + 1).padStart(2, "0")}</span>
            <div>
              <p>{item.text}</p>
              {item.detail ? <p>{item.detail}</p> : null}
              <Stamp item={item} episode={episode} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Chapter({ item, episode }: { item: InsightItem; episode: Episode }) {
  const kind = item.detail || "";
  const tone = /问答|圆桌/.test(kind) ? "ch ch-qa" : /对谈|panel/i.test(kind) ? "ch ch-panel" : "ch ch-talk";
  return (
    <li className={tone}>
      <span className="ch-dot" />
      <Stamp item={item} episode={episode} />
      {kind && kind.length <= 16 ? <span className="ch-kind">{kind}</span> : <span />}
      <span className="ch-name">
        {item.text}
        {kind.length > 16 ? <span className="ch-note">{kind}</span> : null}
      </span>
    </li>
  );
}

function Quote({ item, episode }: { item: InsightItem; episode: Episode }) {
  return (
    <figure className="quote">
      <span className="qmark" aria-hidden="true">“</span>
      <blockquote>{item.text}</blockquote>
      <figcaption>
        <span>{item.detail}</span>
        <Stamp item={item} episode={episode} />
      </figcaption>
    </figure>
  );
}

function Contra({ item, episode }: { item: InsightItem; episode: Episode }) {
  const common = (item.detail || "").replace(/^常见看法：/, "");
  return (
    <article className="contra">
      <div className="c-side c-common">
        <span className="lbl">常见共识 / 误区</span>
        <p>{common}</p>
      </div>
      <div className="c-arrow" aria-hidden="true">→</div>
      <div className="c-side c-his">
        <span className="lbl">判断</span>
        <p>{item.text}</p>
        <Stamp item={item} episode={episode} />
      </div>
    </article>
  );
}

function Sharp({ item, episode, index }: { item: InsightItem; episode: Episode; index: number }) {
  return (
    <article className="sharp">
      <span className="no">{String(index + 1).padStart(2, "0")}</span>
      <h3>{item.text}</h3>
      {item.detail ? <p>{item.detail}</p> : null}
      <div className="meta"><Stamp item={item} episode={episode} /></div>
    </article>
  );
}

function Story({ item, episode }: { item: InsightItem; episode: Episode }) {
  const [body, lesson] = (item.detail || "").split("\n启示：");
  return (
    <article className="story">
      <header>
        <Stamp item={item} episode={episode} />
      </header>
      <h3>{item.text}</h3>
      {body ? <div className="s-body"><span className="lbl">背景 / 经过</span><p>{body}</p></div> : null}
      {lesson ? <div className="s-lesson"><span className="lbl">核心启示</span><p>{lesson}</p></div> : null}
    </article>
  );
}

function Play({ item, episode, index }: { item: InsightItem; episode: Episode; index: number }) {
  return (
    <article className="pb">
      <div className="pb-head"><span className="pb-n">{String(index + 1).padStart(2, "0")}</span></div>
      <h3>{item.text}</h3>
      {item.detail ? <p>{item.detail}</p> : null}
      <Stamp item={item} episode={episode} />
    </article>
  );
}

function Stamp({ item, episode }: { item: InsightItem; episode: Episode }) {
  const label = item.timestampLabel || formatClock(item.timestamp);
  if (!label) return null;
  const href = timestampHref(episode, item.timestamp);
  if (!href) return <span className="ts">▶ {label}</span>;
  return (
    <a className="ts" href={href} target="_blank" rel="noopener noreferrer">
      ▶ {label}
    </a>
  );
}

function Segment({ segment, episode, query, showOriginal }: { segment: TranscriptSegment; episode: Episode; query: string; showOriginal: boolean }) {
  const label = formatClock(segment.timestamp);
  const href = timestampHref(episode, segment.timestamp);
  const color = segment.speaker ? speakerColor(segment.speaker) : undefined;
  const paragraphs = splitParagraphs(segment.text);
  const original = segment.original ? splitParagraphs(segment.original) : [];
  return (
    <article className="turn" style={color ? { borderLeftColor: color, ["--speaker" as string]: color } : undefined}>
      <header className={segment.speaker ? "turn-head" : "turn-head solo"}>
        {segment.speaker ? (
          <span className="who"><i />{segment.speaker}</span>
        ) : (
          <span />
        )}
        {label ? (
          href ? (
            <a className="ts" href={href} target="_blank" rel="noopener noreferrer">▶ {label}</a>
          ) : (
            <span className="ts plain">{label}</span>
          )
        ) : null}
      </header>
      <div className="turn-body">
        {paragraphs.map((paragraph, index) => <p key={index}>{highlight(paragraph, query)}</p>)}
        {showOriginal && original.length ? (
          <div className="orig">
            {original.map((paragraph, index) => <p key={index}>{highlight(paragraph, query)}</p>)}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function cleanEpisode(episode: Episode): Episode {
  return {
    ...episode,
    summary: visibleText(episode.summary),
    sections: episode.sections
      .filter((section) => !isAsrDisclaimer(section.title))
      .map((section) => ({
        ...section,
        paragraphs: section.paragraphs?.map(visibleText).filter(Boolean),
        items: section.items?.filter((item) => !isAsrDisclaimer(item.text)).map((item) => ({ ...item, text: visibleText(item.text) })),
      })),
    transcript: episode.transcript
      .filter((segment) => !isAsrDisclaimer(segment.text))
      .map((segment) => ({
        ...segment,
        text: visibleText(segment.text),
        original: segment.original && !isAsrDisclaimer(segment.original) ? segment.original : undefined,
      }))
      .filter((segment) => segment.text),
  };
}
