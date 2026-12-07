import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { episodeTitle } from "../catalog";
import { loadEpisode, loadEpisodeEn } from "../data";
import { useI18n, verticalLabel } from "../i18n/context";
import { MANUS_SLUG, localizeEpisode } from "../i18n/overlays";
import { useCatalog } from "../i18n/useCatalog";
import { useLoad, useTitle } from "../useLibrary";
import { ExportImage } from "../share/ExportImage";
import { shareFilename, shareUrl } from "../share/capture";
import { EpisodeDigest } from "../share/bodies";
import { extractAtomicSpeakers, speakerChips } from "../speakers";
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

const STATS: Array<[InsightSection["kind"], string]> = [
  ["quotes", "k-q"],
  ["contrarian", "k-c"],
  ["hotTakes", "k-s"],
  ["stories", "k-st"],
  ["heuristics", "k-pb"],
];

export function EpisodePage() {
  const { slug = "" } = useParams();
  const { copy, lang } = useI18n();
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  const state = useLoad(() => loadEpisode(slug), slug);
  const english = useLoad(() => (lang === "en" ? loadEpisodeEn(slug) : Promise.resolve(null)), `${slug}:${lang}`);
  useTitle(state.status === "ready" ? `${state.data.displayTitle} · ${copy.brand}` : copy.podcastsTitle);

  if (state.status === "loading" || english.status === "loading") return <p className="notice journal">{copy.openingEpisode}</p>;
  if (state.status === "error") return <p className="notice journal">{state.error}</p>;
  const episode = localizeEpisode(cleanEpisode(state.data), english.status === "ready" ? english.data : null, lang);
  return <Reader episode={episode} backQuery={query} />;
}

function Reader({ episode, backQuery }: { episode: Episode; backQuery: string }) {
  const catalog = useCatalog();
  const indexed = catalog.status === "ready" ? catalog.podcasts.find((item) => item.slug === episode.slug) : undefined;
  const showName = indexed?.showName || episode.show;
  const showId = indexed?.showId;
  const host = indexed?.host;
  const title = episodeTitle({ ...episode, showName, showRaw: indexed?.showRaw || episode.show });
  const [open, setOpen] = useState(false);
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  const [speakerFilter, setSpeakerFilter] = useState("");
  const { copy, lang } = useI18n();
  const back = backQuery ? `/podcasts?lang=${lang}&q=${encodeURIComponent(backQuery)}` : `/podcasts?lang=${lang}`;
  useTitle(`${title} · ${copy.brand}`);
  const hasOriginal = episode.transcript.some((segment) => segment.original);
  const speakers = useMemo(() => speakerChips(episode.transcript.map((segment) => segment.speaker)), [episode.transcript]);
  const visibleTranscript = useMemo(() => {
    const needle = transcriptQuery.trim();
    return episode.transcript.filter((segment) => {
      if (speakerFilter && !extractAtomicSpeakers(segment.speaker ?? "").includes(speakerFilter)) return false;
      return matchesQuery(needle, [segment.text, segment.original, segment.speaker]);
    });
  }, [episode.transcript, transcriptQuery, speakerFilter]);
  const hasVideo = Boolean(timestampHref(episode, 0));
  const chineseSource = episode.slug === MANUS_SLUG || !episode.transcript.some((segment) => segment.original);
  const stats = STATS.flatMap(([kind, className]) => {
    const count = episode.sections.find((item) => item.kind === kind)?.items?.length ?? 0;
    return count > 0 ? [{ kind, label: copy.stats[kind] ?? kind, className, count }] : [];
  });

  let sectionIndex = 0;

  return (
    <article className="lecture">
      <div className="wrap">
        <p className="back">
          <Link to={back}>{copy.backPodcasts}</Link>
          {showId ? (
            <>
              <span> / </span>
              <Link to={`/podcasts/shows/${showId}?lang=${lang}`}>{showName}</Link>
            </>
          ) : null}
        </p>
        <header className="hero">
          {episode.cover ? (
            <a className="cover" href={episode.sourceUrl || episode.cover} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">
              <img src={episode.cover} alt="" width={1200} height={1200} loading="eager" decoding="async" />
            </a>
          ) : null}
          <p className="kicker">{showName || verticalLabel(copy, episode.category)}</p>
          <h1>{title}</h1>
          {episode.englishTitle && episode.englishTitle !== title ? <p className="subtitle">{episode.englishTitle}</p> : null}
          <p className="byline">
            {host ? <b>{host}</b> : null}
            {host && episode.guest ? " · " : null}
            {episode.guest ? <span>{episode.guest}</span> : null}
          </p>
          <div className="meta-grid">
            {episode.date ? <div><span>{copy.dateLabel}</span>{formatDay(episode.date, lang)}</div> : null}
            {episode.category ? <div><span>{copy.topicLabel}</span>{verticalLabel(copy, episode.category)}</div> : null}
            {showName ? <div><span>{copy.showLabel}</span>{showId ? <Link to={`/podcasts/shows/${showId}?lang=${lang}`}>{showName}</Link> : showName}</div> : null}
            {episode.sourceUrl ? (
              <div>
                <span>{copy.sourceLabel}</span>
                <a href={episode.sourceUrl} target="_blank" rel="noopener noreferrer">{episode.sourceLabel || copy.openSource}</a>
              </div>
            ) : null}
          </div>
          <ExportImage
            filename={shareFilename(episode.slug)}
            url={shareUrl(`/podcasts/${episode.slug}?lang=${lang}`)}
            kicker={[showName, episode.date ? formatDay(episode.date, lang) : ""].filter(Boolean).join(" · ")}
            title={title}
            subtitle={[host, episode.guest].filter(Boolean).join(" · ")}
            note={episode.transcript.length > 0 ? copy.transcriptOnWeb : undefined}
          >
            <EpisodeDigest episode={episode} copy={copy} />
          </ExportImage>
          {episode.transcript.length > 0 ? <div className="badges"><span className="badge">{copy.segmentCount(episode.transcript.length)}</span></div> : null}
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

        <div className="lecture-cols">
          <nav className="lecture-toc" aria-label={copy.contents}>
            <p>{copy.contents}</p>
            <ol>
              {episode.sections.map((section, i) => (
                <li key={section.id}>
                  <a href={`#${section.kind}`}>
                    <span className="n">{String(i + 1).padStart(2, "0")}</span>
                    {section.title}
                  </a>
                </li>
              ))}
              {episode.transcript.length > 0 ? (
                <li>
                  <a href="#transcript">
                    <span className="n">{String(episode.sections.length + 1).padStart(2, "0")}</span>
                    {copy.transcript}
                  </a>
                </li>
              ) : null}
            </ol>
          </nav>
          <div className="lecture-main">
        {episode.sections.map((section) => {
          sectionIndex += 1;
          return <SectionBlock key={section.id} section={section} episode={episode} index={sectionIndex} />;
        })}

        {episode.transcript.length > 0 ? (
          <section id="transcript">
            <div className="sec-h">
              <span className="num">{String(sectionIndex + 1).padStart(2, "0")}</span>
              <h2>{copy.transcript}</h2>
              <span className="en">Full Transcript</span>
            </div>
            <p className="lead">{hasVideo ? copy.transcriptLeadVideo : copy.transcriptLeadAudio}</p>
            {lang === "en" && chineseSource ? <p className="lead">{copy.chineseOriginalNote}</p> : null}
            {speakers.length >= 2 ? (
              <div className="cast" role="toolbar" aria-label={copy.speakersLabel}>
                <button type="button" aria-pressed={speakerFilter === ""} onClick={() => setSpeakerFilter("")}>{copy.allSpeakers}</button>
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
                  placeholder={copy.transcriptSearch}
                  aria-label={copy.transcriptSearchLabel}
                  onChange={(event) => setTranscriptQuery(event.target.value)}
                />
              </div>
              <span className="hits">{transcriptQuery.trim() ? copy.segmentCount(visibleTranscript.length) : copy.segmentCount(episode.transcript.length)}</span>
              {hasOriginal && !(lang === "en" && chineseSource) ? (
                <button className="btn ghost" type="button" aria-pressed={showOriginal} onClick={() => setShowOriginal((value) => !value)}>
                  {showOriginal ? copy.compareOff : copy.compareOn}
                </button>
              ) : null}
              <button className="btn" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                {open ? copy.collapse : copy.expand}
              </button>
            </div>
            <div className={open ? "tx open" : "tx"}>
              {visibleTranscript.map((segment, index) => (
                <Segment key={`${segment.timestamp ?? "t"}-${index}`} segment={segment} episode={episode} query={transcriptQuery} showOriginal={showOriginal} englishFirst={lang === "en" && !chineseSource} />
              ))}
            </div>
          </section>
        ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}

function SectionBlock({ section, episode, index }: { section: InsightSection; episode: Episode; index: number }) {
  const { copy, lang } = useI18n();
  const paragraphs = (section.paragraphs ?? []).filter(Boolean);
  const items = (section.items ?? []).filter((item) => item.text);
  if (paragraphs.length === 0 && items.length === 0) return null;
  const heading = (
    <div className="sec-h">
      <span className="num">{String(index).padStart(2, "0")}</span>
      <h2>{section.title}</h2>
        {lang === "zh" && SECTION_EN[section.kind] ? <span className="en">{SECTION_EN[section.kind]}</span> : null}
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
        <p className="lead">{timestampHref(episode, 0) ? copy.quotesLeadVideo : copy.quotesLeadPlain}</p>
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
        <p className="lead">{copy.contrarianLead}</p>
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
  const { copy, lang } = useI18n();
  const common = (item.detail || "").replace(lang === "en" ? /^Consensus:\s*/ : /^常见看法：/, "");
  return (
    <article className="contra">
      <div className="c-side c-common">
        <span className="lbl">{copy.consensus}</span>
        <p>{common}</p>
      </div>
      <div className="c-arrow" aria-hidden="true">→</div>
      <div className="c-side c-his">
        <span className="lbl">{copy.contrarianTake}</span>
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
  const { copy } = useI18n();
  const [body, lesson] = (item.detail || "").split(/\n(?:启示：|Lesson: )/);
  return (
    <article className="story">
      <header>
        <Stamp item={item} episode={episode} />
      </header>
      <h3>{item.text}</h3>
      {body ? <div className="s-body"><span className="lbl">{copy.storyBody}</span><p>{body}</p></div> : null}
      {lesson ? <div className="s-lesson"><span className="lbl">{copy.storyLesson}</span><p>{lesson}</p></div> : null}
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

function Segment({ segment, episode, query, showOriginal, englishFirst }: { segment: TranscriptSegment; episode: Episode; query: string; showOriginal: boolean; englishFirst: boolean }) {
  const label = formatClock(segment.timestamp);
  const href = timestampHref(episode, segment.timestamp);
  const primarySpeaker = extractAtomicSpeakers(segment.speaker ?? "")[0];
  const color = primarySpeaker ? speakerColor(primarySpeaker) : undefined;
  const primary = englishFirst ? segment.original || segment.text : segment.text;
  const secondary = showOriginal ? (englishFirst ? segment.text : segment.original) : "";
  const paragraphs = splitParagraphs(primary);
  const original = secondary ? splitParagraphs(secondary) : [];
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
