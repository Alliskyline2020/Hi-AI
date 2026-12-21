import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { episodeTitle } from "../catalog";
import { loadEpisode, loadEpisodeEn } from "../data";
import {
  EngageApiError,
  type EngageComment,
  GITHUB_REPO_URL,
  deleteEpisodeComment,
  fetchEpisodeEngage,
  loadSavedGuestName,
  postEpisodeComment,
  readSessionAdminPassword,
  saveGuestName,
  toggleEpisodeSubscribe,
} from "../engage";
import { useI18n, verticalLabel } from "../i18n/context";
import { localizeEpisode } from "../i18n/overlays";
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
  ["viewpoints", "k-v"],
  ["stories", "k-st"],
  ["heuristics", "k-pb"],
  ["takeaways", "k-pb"],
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
  const [engageStatus, setEngageStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [subscriberCount, setSubscriberCount] = useState(0);
  const [subscribed, setSubscribed] = useState(false);
  const [subBusy, setSubBusy] = useState(false);
  const [comments, setComments] = useState<EngageComment[]>([]);
  const { copy, lang } = useI18n();
  const back = backQuery ? `/podcasts?lang=${lang}&q=${encodeURIComponent(backQuery)}` : `/podcasts?lang=${lang}`;
  useTitle(`${title} · ${copy.brand}`);

  useEffect(() => {
    let live = true;
    setEngageStatus("loading");
    setSubscribed(false);
    setSubscriberCount(0);
    setComments([]);
    fetchEpisodeEngage(episode.slug).then(
      (data) => {
        if (!live) return;
        setSubscriberCount(data.subscriberCount);
        setSubscribed(data.subscribed);
        setComments(data.comments);
        setEngageStatus("ready");
      },
      () => {
        if (!live) return;
        setEngageStatus("unavailable");
      },
    );
    return () => {
      live = false;
    };
  }, [episode.slug]);

  async function handleToggleSubscribe() {
    if (subBusy || engageStatus === "unavailable") return;
    setSubBusy(true);
    try {
      const res = await toggleEpisodeSubscribe(episode.slug);
      setSubscribed(res.subscribed);
      setSubscriberCount(res.subscriberCount);
      setEngageStatus("ready");
    } catch (err) {
      if (err instanceof EngageApiError && err.code === "unavailable") {
        setEngageStatus("unavailable");
      }
    } finally {
      setSubBusy(false);
    }
  }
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
  const chineseSource = !hasOriginal;
  const stats = STATS.flatMap(([kind, className]) => {
    const count = episode.sections.find((item) => item.kind === kind)?.items?.length ?? 0;
    return count > 0 ? [{ kind, label: copy.stats[kind] ?? kind, className, count }] : [];
  });
  const tocEntries = [
    ...episode.sections
      .filter((section) => (section.paragraphs ?? []).some(Boolean) || (section.items ?? []).some((item) => item.text))
      .map((section) => ({ id: section.kind, title: section.title, count: section.kind === "summary" ? 0 : (section.items ?? []).filter((item) => item.text).length })),
    ...(episode.transcript.length > 0 ? [{ id: "transcript", title: copy.transcript, count: 0 }] : []),
    { id: "discussion", title: copy.discussionTitle, count: comments.length },
  ];
  const active = useScrollSpy(tocEntries.map((entry) => entry.id));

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
        <header className="hero has-cover">
          <HeroCover key={episode.slug} cover={episode.cover} showName={showName || title} title={title} href={episode.sourceUrl} />
          <div className="hero-text">
            <p className="kicker">{verticalLabel(copy, episode.category) || showName}</p>
            <h1>{title}</h1>
            {episode.englishTitle && episode.englishTitle !== title ? <p className="subtitle">{episode.englishTitle}</p> : null}
            {host || episode.guest ? (
              <p className="byline">
                {host ? <b>{host}</b> : null}
                {host && episode.guest ? <span className="sep">×</span> : null}
                {episode.guest ? <span>{episode.guest}</span> : null}
              </p>
            ) : null}
            <p className="hero-meta">
              {episode.date ? <span>{formatDay(episode.date, lang)}</span> : null}
              {showName ? <span>{showId ? <Link to={`/podcasts/shows/${showId}?lang=${lang}`}>{showName}</Link> : showName}</span> : null}
              {episode.transcript.length > 0 ? <span><a href="#transcript">{copy.segmentCount(episode.transcript.length)}</a></span> : null}
              {episode.sourceUrl ? (
                <span>
                  <a href={episode.sourceUrl} target="_blank" rel="noopener noreferrer">{episode.sourceLabel || copy.openSource} ↗</a>
                </span>
              ) : null}
            </p>
            <div className="hero-actions">
              <button
                type="button"
                className={subscribed ? "eng-pill eng-sub active" : "eng-pill eng-sub"}
                aria-pressed={subscribed}
                disabled={subBusy || engageStatus === "unavailable"}
                onClick={handleToggleSubscribe}
              >
                <span className="eng-dot" aria-hidden="true" />
                <span>{subscribed ? copy.subscribed : copy.subscribe}</span>
                <b className="eng-num">{subscriberCount}</b>
              </button>
              <a className="eng-pill eng-talk" href="#discussion">
                <span>{copy.discussionShort}</span>
                <b className="eng-num">{comments.length}</b>
              </a>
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
            </div>
          </div>
          {stats.length >= 2 ? (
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
              {tocEntries.map((entry, i) => (
                <li key={entry.id}>
                  <a href={`#${entry.id}`} aria-current={active === entry.id ? "location" : undefined}>
                    <span className="n">{String(i + 1).padStart(2, "0")}</span>
                    <span className="t">{entry.title}</span>
                    {entry.count ? <span className="c">{entry.count}</span> : null}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          <div className="lecture-main">
        {episode.sections.filter((section) => tocEntries.some((entry) => entry.id === section.kind)).map((section) => {
          sectionIndex += 1;
          return <SectionBlock key={section.id} section={section} episode={episode} index={sectionIndex} />;
        })}

        {episode.transcript.length > 0 ? (
          <section id="transcript">
            <div className="sec-h">
              <span className="num">{String(sectionIndex + 1).padStart(2, "0")}</span>
              <h2>{copy.transcript}</h2>
              {lang === "zh" ? <span className="en">Full Transcript</span> : null}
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

        <DiscussionSection
          slug={episode.slug}
          index={sectionIndex + (episode.transcript.length > 0 ? 2 : 1)}
          status={engageStatus}
          comments={comments}
          onCommentsChange={setComments}
          onSubscriberCount={setSubscriberCount}
          onUnavailable={() => setEngageStatus("unavailable")}
        />
          </div>
        </div>
      </div>
    </article>
  );
}

const LIMITS: Partial<Record<InsightSection["kind"], number>> = {
  quotes: 6,
  contrarian: 6,
  hotTakes: 6,
  viewpoints: 6,
  stories: 4,
  heuristics: 8,
  takeaways: 8,
  chapters: 14,
};

function SectionBlock({ section, episode, index }: { section: InsightSection; episode: Episode; index: number }) {
  const { copy, lang } = useI18n();
  const [all, setAll] = useState(false);
  const paragraphs = (section.paragraphs ?? []).filter(Boolean);
  const items = (section.items ?? []).filter((item) => item.text);
  if (paragraphs.length === 0 && items.length === 0) return null;
  const limit = LIMITS[section.kind] ?? Infinity;
  const hidden = Math.max(0, items.length - limit);
  const shown = all || hidden <= 2 ? items : items.slice(0, limit);
  const id = section.kind;
  const heading = (
    <div className="sec-h">
      <span className="num">{String(index).padStart(2, "0")}</span>
      <h2>{section.title}</h2>
      {items.length > 0 && section.kind !== "summary" ? <span className="cnt">{items.length}</span> : null}
      {lang === "zh" && SECTION_EN[section.kind] ? <span className="en">{SECTION_EN[section.kind]}</span> : null}
    </div>
  );
  const toggle =
    hidden > 2 ? (
      <button
        className="more-items"
        type="button"
        aria-expanded={all}
        onClick={() => {
          if (all) document.getElementById(id)?.scrollIntoView({ block: "start" });
          setAll((value) => !value);
        }}
      >
        {all ? copy.fewerItems : copy.moreItems(hidden)}
      </button>
    ) : null;

  let body: ReactNode;
  if (section.kind === "summary") {
    body = <div className="ov"><div className="sum">{paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}</div></div>;
  } else if (section.kind === "chapters") {
    body = <ol className="chapters">{shown.map((item, i) => <Chapter key={i} item={item} episode={episode} />)}</ol>;
  } else if (section.kind === "quotes") {
    body = <div className="quotes">{shown.map((item, i) => <Quote key={i} item={item} episode={episode} />)}</div>;
  } else if (section.kind === "contrarian") {
    body = (
      <>
        <p className="lead">{copy.contrarianLead}</p>
        <div className="contras">{shown.map((item, i) => <Contra key={i} item={item} episode={episode} />)}</div>
      </>
    );
  } else if (section.kind === "hotTakes") {
    body = <div className="sharps">{shown.map((item, i) => <Sharp key={i} item={item} episode={episode} index={i} />)}</div>;
  } else if (section.kind === "viewpoints") {
    body = <div className="vps">{shown.map((item, i) => <Viewpoint key={i} item={item} episode={episode} index={i} />)}</div>;
  } else if (section.kind === "stories") {
    body = <div className="stories">{shown.map((item, i) => <Story key={i} item={item} episode={episode} />)}</div>;
  } else if (section.kind === "heuristics" || section.kind === "takeaways") {
    body = <div className="pbs">{shown.map((item, i) => <Play key={i} item={item} episode={episode} index={i} />)}</div>;
  } else {
    body = (
      <ol className="points">
        {shown.map((item, i) => (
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
    );
  }

  return (
    <section id={id} className={`sec sec-${section.kind}`}>
      {heading}
      {body}
      {toggle}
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
      <blockquote>{item.text}</blockquote>
      <figcaption>
        {item.detail ? <span>{item.detail}</span> : null}
        <Stamp item={item} episode={episode} />
      </figcaption>
    </figure>
  );
}

function Contra({ item, episode }: { item: InsightItem; episode: Episode }) {
  const { copy, lang } = useI18n();
  const common = (item.detail || "").replace(lang === "en" ? /^Consensus:\s*/ : /^常见看法：/, "");
  if (!common) {
    return (
      <article className="contra contra-solo">
        <div className="c-side c-his">
          <span className="lbl">{copy.contrarianTake}</span>
          <p>{item.text}</p>
          <Stamp item={item} episode={episode} />
        </div>
      </article>
    );
  }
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
        <h3>{item.text}</h3>
        <Stamp item={item} episode={episode} />
      </header>
      {body ? (
        <div className="s-body">
          <span className="lbl">{copy.storyBody}</span>
          <p>{body}</p>
        </div>
      ) : null}
      {lesson ? <div className="s-lesson"><span className="lbl">{copy.storyLesson}</span><p>{lesson}</p></div> : null}
    </article>
  );
}

function HeroCover({ cover, showName, title, href }: { cover?: string; showName: string; title: string; href?: string }) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(cover) && !failed;
  const number = title.match(/^(\d{1,4})[.、．\s]/)?.[1] ?? title.match(/#(\d{1,4})/)?.[1];
  const cleaned = showName.replace(/^(The|A)\s+/i, "").trim();
  const initial = /^(\d{2,3})/.exec(cleaned)?.[1] ?? [...cleaned][0] ?? "·";
  const tile = (
    <span className="hero-tile">
      <b className={number ? "num" : undefined}>{number ?? initial}</b>
      <small>{showName}</small>
    </span>
  );
  if (showImage && cover) {
    const img = <img src={cover} alt="" width={1200} height={1200} loading="eager" decoding="async" onError={() => setFailed(true)} />;
    return href ? (
      <a className="cover" href={href} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">{img}</a>
    ) : (
      <span className="cover" aria-hidden="true">{img}</span>
    );
  }
  return href ? (
    <a className="cover cover-tile" href={href} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">{tile}</a>
  ) : (
    <span className="cover cover-tile" aria-hidden="true">{tile}</span>
  );
}

function Viewpoint({ item, episode, index }: { item: InsightItem; episode: Episode; index: number }) {
  const raw = item.text.trim();
  const detail = item.detail?.trim();
  const speakerMatch = !detail ? /^([^：:]{2,26})[：:]\s*(.+)$/.exec(raw) : null;
  const lead = speakerMatch ? speakerMatch[1].trim() : "";
  const heading = detail ? raw.replace(/[：:]\s*$/, "") : (speakerMatch ? speakerMatch[2].trim() : raw.replace(/[：:]\s*$/, ""));
  return (
    <article className="vp">
      <div className="vp-head">
        <span className="vp-n">{String(index + 1).padStart(2, "0")}</span>
        {lead ? <span className="vp-who">{lead}</span> : null}
      </div>
      <h3>{heading}</h3>
      {detail ? <p>{detail}</p> : null}
      <Stamp item={item} episode={episode} />
    </article>
  );
}

function Play({ item, episode, index }: { item: InsightItem; episode: Episode; index: number }) {
  const detail = item.detail?.trim();
  const heading = detail ? item.text.trim().replace(/[：:]\s*$/, "") : item.text.trim();
  return (
    <article className="pb">
      <span className="pb-n">{String(index + 1).padStart(2, "0")}</span>
      <h3>{heading}</h3>
      {detail ? <p>{detail}</p> : null}
      <Stamp item={item} episode={episode} />
    </article>
  );
}

/** Highlights the section currently under the sticky masthead. */
function useScrollSpy(ids: string[]) {
  const [active, setActive] = useState(ids[0] ?? "");
  const key = ids.join("|");
  useEffect(() => {
    const onScroll = () => {
      const line = window.innerHeight * 0.3;
      let current = ids[0] ?? "";
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) current = id;
      }
      setActive((prev) => (prev === current ? prev : current));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    // keep the active chip visible in the horizontal mobile contents bar
    const link = document.querySelector<HTMLElement>(`.lecture-toc a[href="#${active}"]`);
    const bar = link?.closest("ol");
    if (link && bar && bar.scrollWidth > bar.clientWidth) {
      bar.scrollTo({ left: link.offsetLeft - 16, behavior: "smooth" });
    }
  }, [active]);
  return active;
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


function formatCommentTime(iso: string, lang: "zh" | "en"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(lang === "en" ? "en-US" : "zh-CN", {
      month: lang === "en" ? "short" : "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

function DiscussionSection({
  slug,
  index,
  status,
  comments,
  onCommentsChange,
  onSubscriberCount,
  onUnavailable,
}: {
  slug: string;
  index: number;
  status: "loading" | "ready" | "unavailable";
  comments: EngageComment[];
  onCommentsChange: (next: EngageComment[] | ((prev: EngageComment[]) => EngageComment[])) => void;
  onSubscriberCount: (n: number) => void;
  onUnavailable: () => void;
}) {
  const { copy, lang } = useI18n();
  const [author, setAuthor] = useState(() => loadSavedGuestName());
  const [body, setBody] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const adminPassword = readSessionAdminPassword();
  const [asOwner, setAsOwner] = useState(Boolean(adminPassword));

  useEffect(() => {
    setBody("");
    setError("");
    setReplyTo(null);
    setReplyBody("");
    setReplyError("");
  }, [slug]);

  function errorText(err: unknown): string {
    if (err instanceof EngageApiError) {
      if (err.code === "unavailable") return copy.discussionUnavailable;
      if (err.code === "rate_limited") return copy.commentRateLimited;
      if (err.code === "body_too_long") return copy.commentTooLong;
      if (err.code === "too_many_links") return copy.commentTooManyLinks;
    }
    return copy.commentFailed;
  }

  async function submitTopLevel(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError("");
    if (!asOwner) saveGuestName(author);
    try {
      const res = await postEpisodeComment({
        slug,
        author: asOwner && adminPassword ? "" : author,
        body: trimmed,
        parentId: null,
        website,
        lang,
        adminPassword: asOwner && adminPassword ? adminPassword : undefined,
      });
      setBody("");
      if (res.comment) {
        onCommentsChange((prev) => [...prev, res.comment!]);
        onSubscriberCount(res.subscriberCount);
      }
    } catch (err) {
      if (err instanceof EngageApiError && err.code === "unavailable") onUnavailable();
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitReply(event: React.FormEvent, parentId: string) {
    event.preventDefault();
    const trimmed = replyBody.trim();
    if (!trimmed || replyBusy) return;
    setReplyBusy(true);
    setReplyError("");
    if (!asOwner) saveGuestName(author);
    try {
      const res = await postEpisodeComment({
        slug,
        author: asOwner && adminPassword ? "" : author,
        body: trimmed,
        parentId,
        website,
        lang,
        adminPassword: asOwner && adminPassword ? adminPassword : undefined,
      });
      setReplyBody("");
      setReplyTo(null);
      if (res.comment) {
        onCommentsChange((prev) => [...prev, res.comment!]);
        onSubscriberCount(res.subscriberCount);
      }
    } catch (err) {
      if (err instanceof EngageApiError && err.code === "unavailable") onUnavailable();
      setReplyError(errorText(err));
    } finally {
      setReplyBusy(false);
    }
  }

  async function handleDelete(id: string) {
    if (!adminPassword || deletingId) return;
    setDeletingId(id);
    try {
      const res = await deleteEpisodeComment(slug, id, adminPassword);
      onCommentsChange((prev) => prev.filter((item) => item.id !== id && item.parentId !== id));
      onSubscriberCount(res.subscriberCount);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setDeletingId(null);
    }
  }

  const topLevel = useMemo(
    () =>
      comments
        .filter((item) => !item.parentId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [comments],
  );
  const repliesByParent = useMemo(() => {
    const map = new Map<string, EngageComment[]>();
    for (const item of comments) {
      if (!item.parentId) continue;
      const list = map.get(item.parentId) ?? [];
      list.push(item);
      map.set(item.parentId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }
    return map;
  }, [comments]);

  return (
    <section id="discussion" className="discussion">
      <div className="sec-h">
        <span className="num">{String(index).padStart(2, "0")}</span>
        <h2>{copy.discussionTitle}</h2>
        {comments.length > 0 ? <span className="cnt">{comments.length}</span> : null}
        {lang === "zh" ? <span className="en">{copy.discussionEn}</span> : null}
      </div>
      <p className="lead eng-lead">
        {copy.discussionLeadPrefix}{" "}
        <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">{copy.discussionGithubLink}</a>
      </p>

      {status === "unavailable" ? (
        <p className="eng-notice">{copy.discussionUnavailable}</p>
      ) : (
        <>
          <form className="eng-form" onSubmit={submitTopLevel}>
            <div className="eng-form-row">
              {!(asOwner && adminPassword) ? (
                <input
                  type="text"
                  className="eng-name"
                  value={author}
                  maxLength={24}
                  placeholder={copy.nicknamePlaceholder}
                  aria-label={copy.nicknameLabel}
                  onChange={(event) => setAuthor(event.target.value)}
                />
              ) : null}
              {adminPassword ? (
                <label className="eng-owner-toggle">
                  <input type="checkbox" checked={asOwner} onChange={(event) => setAsOwner(event.target.checked)} />
                  <span>{copy.replyAsOwner}</span>
                </label>
              ) : null}
              <input
                type="text"
                name="website"
                value={website}
                onChange={(event) => setWebsite(event.target.value)}
                className="eng-hp"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
              />
            </div>
            <textarea
              className="eng-textarea"
              rows={3}
              maxLength={1000}
              value={body}
              placeholder={copy.commentPlaceholder}
              onChange={(event) => setBody(event.target.value)}
            />
            <div className="eng-form-foot">
              <span className="eng-char">{body.length} / 1000</span>
              {error ? <span className="eng-err" role="alert">{error}</span> : null}
              <button className="eng-submit" type="submit" disabled={busy || !body.trim()}>
                {busy ? copy.submitting : copy.submitComment}
              </button>
            </div>
          </form>

          {topLevel.length === 0 ? (
            <p className="eng-empty">{copy.discussionEmpty}</p>
          ) : (
            <ol className="cmt-list">
              {topLevel.map((comment) => {
                const replies = repliesByParent.get(comment.id) ?? [];
                const replying = replyTo === comment.id;
                return (
                  <li key={comment.id} className="cmt-thread">
                    <article className="cmt">
                      <header className="cmt-head">
                        <span className="cmt-author">{comment.author}</span>
                        {comment.isOwner ? <span className="cmt-badge">{copy.ownerBadge}</span> : null}
                        <time className="cmt-time" dateTime={comment.createdAt}>{formatCommentTime(comment.createdAt, lang)}</time>
                      </header>
                      <p className="cmt-body">{comment.body}</p>
                      <div className="cmt-actions">
                        <button
                          type="button"
                          className="cmt-act"
                          onClick={() => {
                            setReplyTo(replying ? null : comment.id);
                            setReplyBody("");
                            setReplyError("");
                          }}
                        >
                          {replying ? copy.cancelReply : copy.reply}
                        </button>
                        {adminPassword ? (
                          <button
                            type="button"
                            className="cmt-act danger"
                            disabled={deletingId === comment.id}
                            onClick={() => handleDelete(comment.id)}
                          >
                            {deletingId === comment.id ? copy.deleting : copy.deleteComment}
                          </button>
                        ) : null}
                      </div>
                    </article>

                    {replying ? (
                      <form className="eng-reply-form" onSubmit={(event) => submitReply(event, comment.id)}>
                        {!(asOwner && adminPassword) ? (
                          <input
                            type="text"
                            className="eng-name"
                            value={author}
                            maxLength={24}
                            placeholder={copy.nicknamePlaceholder}
                            aria-label={copy.nicknameLabel}
                            onChange={(event) => setAuthor(event.target.value)}
                          />
                        ) : null}
                        <textarea
                          className="eng-textarea"
                          rows={2}
                          maxLength={1000}
                          value={replyBody}
                          placeholder={copy.replyPlaceholder}
                          onChange={(event) => setReplyBody(event.target.value)}
                        />
                        <div className="eng-form-foot">
                          <span className="eng-char">{replyBody.length} / 1000</span>
                          {replyError ? <span className="eng-err" role="alert">{replyError}</span> : null}
                          <button className="eng-submit" type="submit" disabled={replyBusy || !replyBody.trim()}>
                            {replyBusy ? copy.submitting : copy.reply}
                          </button>
                        </div>
                      </form>
                    ) : null}

                    {replies.length > 0 ? (
                      <ol className="cmt-replies">
                        {replies.map((reply) => (
                          <li key={reply.id} className="cmt cmt-reply">
                            <header className="cmt-head">
                              <span className="cmt-author">{reply.author}</span>
                              {reply.isOwner ? <span className="cmt-badge">{copy.ownerBadge}</span> : null}
                              <time className="cmt-time" dateTime={reply.createdAt}>{formatCommentTime(reply.createdAt, lang)}</time>
                              {adminPassword ? (
                                <button
                                  type="button"
                                  className="cmt-act danger cmt-del-inline"
                                  disabled={deletingId === reply.id}
                                  onClick={() => handleDelete(reply.id)}
                                >
                                  {deletingId === reply.id ? copy.deleting : copy.deleteComment}
                                </button>
                              ) : null}
                            </header>
                            <p className="cmt-body">{reply.body}</p>
                          </li>
                        ))}
                      </ol>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
