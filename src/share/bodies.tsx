import { displaySource } from "../catalog";
import type { Copy } from "../i18n/copy";
import { formatClock } from "../text";
import type { Episode, InsightSection, NewsItem } from "../types";

export function NewsDigest({ news, copy }: { news: NewsItem[]; copy: Copy }) {
  return (
    <>
      {copy.verticals.map((vertical) => {
        const rows = news.filter((item) => item.category === vertical.id);
        if (rows.length === 0) return null;
        return (
          <section className="share-sec" key={vertical.id}>
            <h2>{vertical.label}<span>{rows.length}</span></h2>
            {rows.map((item) => (
              <article key={item.id}>
                <h3>{item.title}</h3>
                {item.summary.trim() ? <p>{concise(item.summary, 240)}</p> : null}
                {item.source ? <p className="share-src">{displaySource(item.source)}</p> : null}
              </article>
            ))}
          </section>
        );
      })}
    </>
  );
}

export function EpisodeDigest({ episode, copy }: { episode: Episode; copy: Copy }) {
  return (
    <>
      {episode.sections.map((section) => (
        <Section key={section.id} section={section} copy={copy} />
      ))}
    </>
  );
}

function Section({ section, copy }: { section: InsightSection; copy: Copy }) {
  const paragraphs = (section.paragraphs ?? []).filter(Boolean);
  const items = (section.items ?? []).filter((item) => item.text);
  if (paragraphs.length === 0 && items.length === 0) return null;
  return (
    <section className={`share-sec share-${section.kind}`}>
      <h2>{section.title}</h2>
      {paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      {section.kind === "contrarian"
        ? items.map((item, index) => (
            <article className="share-pair" key={index}>
              <div>
                <span>{copy.consensus}</span>
                <p>{(item.detail || "").replace(/^Consensus:\s*/, "").replace(/^常见看法：/, "")}</p>
              </div>
              <div>
                <span>{copy.contrarianTake}</span>
                <p>{item.text}</p>
              </div>
            </article>
          ))
        : null}
      {section.kind === "quotes"
        ? items.map((item, index) => (
            <blockquote key={index}>
              <p>{item.text}</p>
              {item.detail ? <footer>{item.detail}</footer> : null}
            </blockquote>
          ))
        : null}
      {section.kind !== "contrarian" && section.kind !== "quotes"
        ? items.map((item, index) => (
            <article key={index}>
              {item.timestamp != null || item.timestampLabel ? <span className="share-time">{item.timestampLabel || formatClock(item.timestamp)}</span> : null}
              <h3>{item.text}</h3>
              {item.detail ? <p>{item.detail}</p> : null}
            </article>
          ))
        : null}
    </section>
  );
}

function concise(text: string, limit: number) {
  const value = text.replace(/\s+/g, " ").trim();
  if (value.length <= limit) return value;
  const slice = value.slice(0, limit);
  const cut = Math.max(slice.lastIndexOf("。"), slice.lastIndexOf(". "), slice.lastIndexOf("；"));
  return `${(cut > 60 ? slice.slice(0, cut + 1) : slice).trim()}…`;
}
