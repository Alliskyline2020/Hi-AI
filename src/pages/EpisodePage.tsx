import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { loadEpisode } from "../data";
import { useLoad, useTitle } from "../useLibrary";
import { formatClock, formatDay, hasCjk, highlight, isAsrDisclaimer, matchesQuery, timestampHref, tone, visibleText } from "../text";
import type { Episode, InsightItem, InsightSection, TranscriptSegment } from "../types";

export function EpisodePage() {
  const { slug = "" } = useParams();
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  const state = useLoad(() => loadEpisode(slug), slug);
  useTitle(state.status === "ready" ? `${state.data.displayTitle} · AI 碎碎念` : "播客 · AI 碎碎念");

  if (state.status === "loading") return <p className="notice">正在展开这一篇。</p>;
  if (state.status === "error") return <p className="notice">{state.error}</p>;
  return <Reader episode={cleanEpisode(state.data)} backQuery={query} />;
}

function Reader({ episode, backQuery }: { episode: Episode; backQuery: string }) {
  const [open, setOpen] = useState(false);
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  const [openedOriginal, setOpenedOriginal] = useState<Record<number, boolean>>({});
  const back = backQuery ? `/podcasts?q=${encodeURIComponent(backQuery)}` : "/podcasts";
  const hasOriginal = episode.transcript.some((segment) => segment.original);
  const visibleTranscript = useMemo(
    () =>
      episode.transcript.filter((segment) =>
        matchesQuery(transcriptQuery, [segment.text, segment.original, segment.speaker]),
      ),
    [episode.transcript, transcriptQuery],
  );

  return (
    <article>
      <Link className="back" to={back}>
        ← 播客
      </Link>
      <h1 className={hasCjk(episode.displayTitle) ? "reader-title" : "reader-title latin"}>{episode.displayTitle}</h1>
      <p className="reader-meta">
        {episode.show ? <span>{episode.show}</span> : null}
        {episode.guest ? <span className="dot">{episode.guest}</span> : null}
        {episode.date ? <span className="dot">{formatDay(episode.date)}</span> : null}
        {episode.category ? <span className={`dot cat ${tone(episode.category)}`}>{episode.category}</span> : null}
        {episode.sourceUrl ? (
          <span className="dot">
            <a href={episode.sourceUrl} target="_blank" rel="noopener noreferrer">
              {episode.sourceLabel || "原片"}
            </a>
          </span>
        ) : null}
      </p>
      {episode.englishTitle && episode.englishTitle !== episode.displayTitle ? (
        <p className="english-title">{episode.englishTitle}</p>
      ) : null}

      {episode.sections.map((section) => (
        <SectionBlock key={section.id} section={section} episode={episode} />
      ))}

      {episode.transcript.length > 0 ? (
        <section>
          <button className="transcript-toggle" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            <strong>全文逐字稿</strong>
            <span>{episode.transcript.length} 段</span>
            <span className="grow">{open ? "收起" : "展开"}</span>
          </button>
          {open ? (
            <div className="transcript-panel">
              <div className="transcript-tools">
                <input
                  className="search"
                  value={transcriptQuery}
                  placeholder="在逐字稿里找"
                  aria-label="在逐字稿里搜索"
                  onChange={(event) => setTranscriptQuery(event.target.value)}
                />
                {hasOriginal ? (
                  <button className="pill" type="button" aria-pressed={showOriginal} onClick={() => setShowOriginal((value) => !value)}>
                    {showOriginal ? "收起原文" : "展开原文"}
                  </button>
                ) : null}
              </div>
              <p className="count-line">{transcriptQuery.trim() ? `${visibleTranscript.length} 段相符` : "默认只显示整理后的正文"}</p>
              {visibleTranscript.map((segment, index) => (
                <Segment
                  key={`${segment.timestamp ?? "t"}-${index}`}
                  segment={segment}
                  query={transcriptQuery}
                  showOriginal={showOriginal || Boolean(openedOriginal[index])}
                  onToggleOriginal={
                    segment.original && !showOriginal
                      ? () => setOpenedOriginal((current) => ({ ...current, [index]: !current[index] }))
                      : undefined
                  }
                />
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
    </article>
  );
}

function SectionBlock({ section, episode }: { section: InsightSection; episode: Episode }) {
  const paragraphs = (section.paragraphs ?? []).map(visibleText).filter(Boolean);
  const items = (section.items ?? []).filter((item) => !isAsrDisclaimer(item.text) && visibleText(item.text));
  if (paragraphs.length === 0 && items.length === 0) return null;

  if (section.kind === "summary" || (paragraphs.length > 0 && items.length === 0)) {
    return (
      <section>
        <h2 className="block-label">{section.title}</h2>
        <div className="prose">
          {paragraphs.map((paragraph, index) => (
            <p key={`${section.id}-p-${index}`}>{paragraph}</p>
          ))}
          {items.map((item, index) => (
            <p key={`${section.id}-i-${index}`}>{item.text}</p>
          ))}
        </div>
      </section>
    );
  }

  if (section.kind === "chapters") {
    return (
      <section>
        <h2 className="block-label">{section.title}</h2>
        {items.map((item, index) => (
          <ChapterRow key={`${item.timestamp ?? index}-${item.text.slice(0, 16)}`} item={item} episode={episode} />
        ))}
      </section>
    );
  }

  if (section.kind === "quotes") {
    return (
      <section>
        <h2 className="block-label">{section.title}</h2>
        {items.map((item, index) => (
          <blockquote className="quote" key={`${index}-${item.text.slice(0, 16)}`}>
            <p>「{trimQuotes(item.text)}」</p>
            {item.detail ? <p className="quote-detail">{item.detail}</p> : null}
            <Stamp item={item} episode={episode} />
          </blockquote>
        ))}
      </section>
    );
  }

  if (section.kind === "viewpoints" || section.kind === "takeaways" || section.kind === "heuristics") {
    return (
      <section>
        <h2 className="block-label">{section.title}</h2>
        <ol className="point-list">
          {items.map((item, index) => (
            <li key={`${index}-${item.text.slice(0, 16)}`}>
              <span className="num">{String(index + 1).padStart(2, "0")}</span>
              <div>
                <p className="point">{item.text}</p>
                {item.detail ? <p className="detail">{item.detail}</p> : null}
                <Stamp item={item} episode={episode} />
              </div>
            </li>
          ))}
        </ol>
      </section>
    );
  }

  return (
    <section>
      <h2 className="block-label">{section.title}</h2>
      {items.map((item, index) => (
        <div className="note-item" key={`${index}-${item.text.slice(0, 16)}`}>
          <p className="point">{item.text}</p>
          {item.detail ? <p className="detail">{item.detail}</p> : null}
          <Stamp item={item} episode={episode} />
        </div>
      ))}
    </section>
  );
}

function ChapterRow({ item, episode }: { item: InsightItem; episode: Episode }) {
  const href = timestampHref(episode.sourceUrl, episode.bvid, item.timestamp);
  const label = item.timestampLabel || formatClock(item.timestamp);
  return (
    <div className="chapter">
      <div>
        <p className="title">{item.text}</p>
        {item.detail ? <span className="detail">{item.detail}</span> : null}
      </div>
      {label && href ? (
        <a className="ts" href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ) : label ? (
        <span className="ts">{label}</span>
      ) : null}
    </div>
  );
}

function Stamp({ item, episode }: { item: InsightItem; episode: Episode }) {
  const label = item.timestampLabel || formatClock(item.timestamp);
  if (!label) return null;
  const href = timestampHref(episode.sourceUrl, episode.bvid, item.timestamp);
  if (!href) return <span className="ts">{label}</span>;
  return (
    <a className="ts" href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

function Segment({
  segment,
  query,
  showOriginal,
  onToggleOriginal,
}: {
  segment: TranscriptSegment;
  query: string;
  showOriginal: boolean;
  onToggleOriginal?: () => void;
}) {
  return (
    <div className="seg">
      {segment.speaker ? <div className="speaker">{segment.speaker}</div> : null}
      <p>{highlight(segment.text, query)}</p>
      {segment.original && onToggleOriginal ? (
        <button className="original-toggle" type="button" aria-expanded={showOriginal} onClick={onToggleOriginal}>
          {showOriginal ? "收起原文" : "原文"}
        </button>
      ) : null}
      {segment.original && showOriginal ? <p className="original">{highlight(segment.original, query)}</p> : null}
    </div>
  );
}

function trimQuotes(text: string): string {
  return text.replace(/^[「“"']+|[」”"']+$/g, "").trim();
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
