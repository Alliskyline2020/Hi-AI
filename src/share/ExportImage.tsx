import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/context";
import { captureCard } from "./capture";
import { LogoMark } from "../LogoMark";

export function ExportImage({
  filename,
  url,
  kicker,
  title,
  subtitle,
  note,
  children,
}: {
  filename: string;
  url: string;
  kicker: string;
  title: string;
  subtitle?: string;
  note?: string;
  children: ReactNode;
}) {
  const { copy } = useI18n();
  const cardRef = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<"idle" | "busy" | "ready" | "error">("idle");
  const [blob, setBlob] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const canCopy = typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";

  useLayoutEffect(() => {
    if (phase !== "busy") return;
    let cancel = false;
    const node = cardRef.current;
    if (!node) {
      setPhase("error");
      return;
    }
    captureCard(node)
      .then((next) => {
        if (cancel) return;
        setBlob(next);
        setPreview((current) => {
          if (current) URL.revokeObjectURL(current);
          return URL.createObjectURL(next);
        });
        setPhase("ready");
      })
      .catch(() => {
        if (!cancel) setPhase("error");
      });
    return () => {
      cancel = true;
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "ready") return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase]);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  function close() {
    setPhase("idle");
    setCopied(false);
    setBlob(null);
  }

  async function copyImage() {
    if (!blob || !canCopy) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <button className="export-btn" type="button" onClick={() => setPhase("busy")} disabled={phase === "busy"}>
        <ImageIcon />
        {phase === "busy" ? copy.exporting : copy.exportImage}
      </button>
      {phase === "error" ? <p className="export-error">{copy.exportFailed}</p> : null}
      {phase === "busy" || phase === "ready" ? (
        <div className="share-stage" aria-hidden={phase !== "busy"}>
          <article className="share-card" ref={cardRef}>
            <header className="share-head">
              <p className="share-brand"><LogoMark size={30} /><span>{copy.brand}</span></p>
              <p className="share-kicker">{kicker}</p>
              <h1>{title}</h1>
              {subtitle ? <p className="share-sub">{subtitle}</p> : null}
            </header>
            <div className="share-body">{children}</div>
            <footer className="share-foot">
              <p>{copy.brand}</p>
              {note ? <p>{note}</p> : null}
              <p className="share-url">{url}</p>
            </footer>
          </article>
        </div>
      ) : null}
      {phase === "ready" && preview
        ? createPortal(
            <div className="share-modal" role="presentation" onClick={close}>
              <div className="share-dialog" role="dialog" aria-modal="true" aria-label={copy.exportImage} onClick={(event) => event.stopPropagation()}>
                <div className="share-dialog-bar">
                  <strong>{copy.exportImage}</strong>
                  <button type="button" className="share-x" aria-label={copy.close} onClick={close}>×</button>
                </div>
                <div className="share-preview">
                  <img src={preview} alt={title} />
                </div>
                <p className="share-hint">{copy.longPressHint}</p>
                <div className="share-actions">
                  <a className="share-action" href={preview} download={filename}>{copy.downloadPng}</a>
                  {canCopy ? (
                    <button type="button" className="share-action ghost" onClick={copyImage}>{copied ? copy.copied : copy.copyImage}</button>
                  ) : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function ImageIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3 11.2 6.2 7.8l2.1 2.2 1.6-1.5L13 11.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <circle cx="5.2" cy="5.4" r="0.9" fill="currentColor" />
    </svg>
  );
}
