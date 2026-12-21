import { useState } from "react";
import { Link } from "react-router-dom";
import { episodeTitle, showOf } from "./catalog";
import type { EngageCounts } from "./engage";
import { useI18n, verticalLabel } from "./i18n/context";
import { formatDay, hasCjk, visibleText } from "./text";
import type { EpisodeIndex } from "./types";

/** Square cover thumbnail. Text-only digest cards (1080×1350) and missing art fall back
 *  to a typographic tile tinted per show: episode number (or initial) + show name. */
export function Thumb({ src, label, title = "", to }: { src?: string; label: string; title?: string; to: string }) {
  const [state, setState] = useState<"loading" | "ok" | "fallback">(src ? "loading" : "fallback");
  const hue = [...label].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 360, 7);
  const number = title.match(/^(\d{1,4})[.、．\s]/)?.[1] ?? title.match(/#(\d{1,4})/)?.[1];
  const initial = [...label.replace(/^(The|A)\s+/i, "").trim()][0] ?? "·";
  return (
    <Link className={`thumb thumb-${state}`} to={to} tabIndex={-1} aria-hidden="true" style={{ ["--hue" as string]: hue }}>
      {state !== "fallback" && src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={(event) => {
            const img = event.currentTarget;
            setState(img.naturalWidth === 1080 && img.naturalHeight === 1350 ? "fallback" : "ok");
          }}
          onError={() => setState("fallback")}
        />
      ) : (
        <span className="thumb-tile">
          <b className={number ? "num" : undefined}>{number ?? initial}</b>
          <small>{label}</small>
        </span>
      )}
    </Link>
  );
}

/** One episode as a single-column list row: cover · meta · title · guest · summary. */
export function EpisodeRow({ item, showShow = true, engage }: { item: EpisodeIndex; showShow?: boolean; engage?: EngageCounts }) {
  const { copy, lang } = useI18n();
  const title = episodeTitle(item);
  const href = `/podcasts/${item.slug}?lang=${lang}`;
  const summary = visibleText(item.summary || "");
  const subs = engage?.subscribers ?? 0;
  const cmts = engage?.comments ?? 0;
  const engageBits = [
    subs > 0 ? `${subs} ${copy.subscribeShort}` : "",
    cmts > 0 ? `${cmts} ${copy.discussionShort}` : "",
  ].filter(Boolean);
  return (
    <article className="ep-row">
      <Thumb src={item.cover} label={showOf(item) || title} title={title} to={href} />
      <div className="ep-body">
        <p className="ep-meta">
          {showShow && item.showId ? <Link to={`/podcasts/shows/${item.showId}?lang=${lang}`}>{showOf(item)}</Link> : null}
          {item.date ? <span>{formatDay(item.date, lang)}</span> : null}
          {item.category ? <span>{verticalLabel(copy, item.category)}</span> : null}
          {item.series ? <span className="ep-series">{item.series}</span> : null}
          {engageBits.length > 0 ? <span className="ep-engage">{engageBits.join(" · ")}</span> : null}
        </p>
        <h3 className={hasCjk(title) ? undefined : "latin"}>
          <Link to={href}>{title}</Link>
        </h3>
        {item.guest ? <p className="ep-guest">{item.guest}</p> : null}
        {summary ? <p className="ep-sum">{summary}</p> : null}
      </div>
      <aside className="ep-side">
        {item.date ? <time>{formatDay(item.date, lang)}</time> : null}
        {item.category ? <span>{verticalLabel(copy, item.category)}</span> : null}
        {showShow && item.showId ? <Link to={`/podcasts/shows/${item.showId}?lang=${lang}`}>{showOf(item)}</Link> : null}
        {engageBits.length > 0 ? <span className="ep-engage">{engageBits.join(" · ")}</span> : null}
        <Link className="ep-go" to={href}>{copy.readEpisode} →</Link>
      </aside>
    </article>
  );
}
