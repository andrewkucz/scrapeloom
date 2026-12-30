import type { InspectReport } from "@scrapeloom/core";
import { useRef, useState, type UIEvent } from "react";
import type { PageShot, PageVerdict, PageVerdictKind } from "../../server/types.ts";
import { errorDetails, isCancellation } from "../api.ts";
import type { JobMutation } from "../lib/useJob.ts";
import { Dialog, ErrorBox, formatBytes, formatMs, formatNumber, plural } from "./common.tsx";
import { JobStatus } from "./JobStatus.tsx";

const VERDICT_LABELS: Record<PageVerdictKind, string> = {
  static: "Works without a browser",
  partial: "Partly built by scripts",
  "needs-js": "Needs JavaScript",
  blocked: "Blocked",
  error: "Error page",
};

const VERDICT_TONES: Record<PageVerdictKind, "ok" | "warn" | "danger"> = {
  static: "ok",
  partial: "warn",
  "needs-js": "warn",
  blocked: "danger",
  error: "danger",
};

/** Says so when the page turned a browser away or answered with an error. Nothing otherwise. */
export function VerdictAlert({ verdict }: { verdict: PageVerdict }) {
  if (verdict.kind !== "blocked" && verdict.kind !== "error") return null;
  return (
    <div className="warning-box">
      <strong>{VERDICT_LABELS[verdict.kind]}.</strong> {verdict.message}
    </div>
  );
}

/**
 * How the page looks in a browser next to how it looks with JavaScript off,
 * with a verdict on whether plain fetch is enough. It shares the browser
 * load with the Network tab.
 */
export function PreviewPanel({
  capture,
  onCapture,
  report,
}: {
  capture: JobMutation<"network">;
  onCapture: () => void;
  report: InspectReport;
}) {
  const data = capture.data;
  const [zoom, setZoom] = useState<{ shot: PageShot; title: string } | null>(null);
  const [together, setTogether] = useState(true);
  const frames = useRef<(HTMLDivElement | null)[]>([]);
  const syncing = useRef(false);

  const onScroll = (index: number) => (e: UIEvent<HTMLDivElement>) => {
    if (!together || syncing.current) return;
    const other = frames.current[1 - index];
    if (!other) return;
    syncing.current = true;
    other.scrollTop = e.currentTarget.scrollTop;
    requestAnimationFrame(() => {
      syncing.current = false;
    });
  };

  const doc = data?.document;
  const fetchNote =
    doc && report.status !== doc.status
      ? `Plain fetch got ${report.status}; the browser got ${doc.status}.`
      : report.botProtection && data?.verdict?.kind !== "blocked"
        ? `Plain fetch hit bot protection (${report.botProtection.provider}), but the browser got through.`
        : null;

  return (
    <div className="stack">
      <section className="panel network-head">
        <div className="network-controls">
          <button
            type="button"
            className="primary"
            onClick={onCapture}
            disabled={capture.isPending}
          >
            {data || capture.isError ? "Load again" : "Load in a browser"}
          </button>
          {data?.staticRender && (
            <label className="check inline">
              <input
                type="checkbox"
                checked={together}
                onChange={(e) => setTogether(e.target.checked)}
              />
              <span>Scroll together</span>
            </label>
          )}
          <span className="spacer" />
          {data && !capture.isPending && (
            <span className="muted small-text">
              {plural(data.totalRequests, "request")} · {formatMs(data.durationMs)}
              {!data.reachedIdle && " (never idle)"}
              {doc && ` · ${formatBytes(doc.bytes)} document`}
            </span>
          )}
        </div>
        {!data && !capture.isPending && !capture.isError && (
          <p className="muted">
            Opens the page in headless Chromium and takes a full-page screenshot, then renders the
            HTML the server sent with JavaScript off. If the content is in both, definitions can
            read it with a plain request; if it only appears in the browser, it comes from scripts
            and the Network tab shows the API calls behind it.
          </p>
        )}
      </section>

      {capture.isError && !isCancellation(capture.error) && (
        <ErrorBox error={errorDetails(capture.error)} title="The page did not load" />
      )}
      {capture.isPending && (
        <div className="placeholder">
          <JobStatus
            progress={capture.progress}
            running="Loading the page in a browser…"
            onCancel={capture.cancel}
          />
        </div>
      )}

      {data && !capture.isPending && (
        <>
          {data.verdict && (
            <div className={`verdict tone-${VERDICT_TONES[data.verdict.kind]}`}>
              <strong>{VERDICT_LABELS[data.verdict.kind]}.</strong> {data.verdict.message}
              {fetchNote && <div className="muted small-text">{fetchNote}</div>}
            </div>
          )}
          {doc && (
            <div className="preview-doc muted small-text">
              <span className={`code-pill ${doc.status < 400 ? "ok" : "danger"}`}>
                {doc.status}
              </span>
              <strong className="preview-title">{doc.title || "Untitled"}</strong>
              {doc.url !== data.url && (
                <span>
                  redirected to{" "}
                  <a href={doc.url} target="_blank" rel="noreferrer" className="wrap">
                    {doc.url}
                  </a>
                </span>
              )}
            </div>
          )}
          <div className={data.staticRender ? "preview-columns" : "preview-columns single"}>
            <PreviewFrame
              title="In a browser"
              detail={
                data.textLength !== null
                  ? `after scripts ran · ${formatNumber(data.textLength)} characters of text`
                  : "after scripts ran"
              }
              shot={data.screenshot}
              frameRef={(el) => {
                frames.current[0] = el;
              }}
              onScroll={onScroll(0)}
              onZoom={(shot) => setZoom({ shot, title: "In a browser" })}
            />
            {data.staticRender && (
              <PreviewFrame
                title="Without JavaScript"
                detail={`the HTML the server sent · ${formatNumber(data.staticRender.textLength)} characters of text`}
                shot={data.staticRender.screenshot}
                frameRef={(el) => {
                  frames.current[1] = el;
                }}
                onScroll={onScroll(1)}
                onZoom={(shot) => setZoom({ shot, title: "Without JavaScript" })}
              />
            )}
          </div>
        </>
      )}

      {zoom && data && (
        <Dialog title={zoom.title} subtitle={data.url} onClose={() => setZoom(null)}>
          <div className="dialog-scroll screenshot">
            <img src={zoom.shot.src} alt={`${zoom.title}: ${data.url}`} />
          </div>
        </Dialog>
      )}
    </div>
  );
}

function PreviewFrame({
  title,
  detail,
  shot,
  frameRef,
  onScroll,
  onZoom,
}: {
  title: string;
  detail: string;
  shot: PageShot | null;
  frameRef: (el: HTMLDivElement | null) => void;
  onScroll: (e: UIEvent<HTMLDivElement>) => void;
  onZoom: (shot: PageShot) => void;
}) {
  return (
    <figure className="preview">
      <figcaption>
        <strong>{title}</strong> <span className="muted small-text">{detail}</span>
      </figcaption>
      {shot ? (
        <>
          <div className="preview-frame" ref={frameRef} onScroll={onScroll}>
            <button
              type="button"
              className="preview-zoom"
              onClick={() => onZoom(shot)}
              title="Open at full size"
            >
              <img src={shot.src} alt={title} width={shot.width} height={shot.height} />
            </button>
          </div>
          {shot.truncated && (
            <span className="muted small-text">
              The first {formatNumber(shot.height)} of {formatNumber(shot.pageHeight)} pixels.
            </span>
          )}
        </>
      ) : (
        <div className="empty">No screenshot: the page did not finish drawing in time.</div>
      )}
    </figure>
  );
}
