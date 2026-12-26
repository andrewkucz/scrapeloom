import { useEffect, useState } from "react";
import type { Pool } from "../../server/types.ts";
import type { JobProgress } from "../lib/useJob.ts";

const WAITING: Record<Pool, string> = {
  fetch: "Waiting in line",
  browser: "Waiting for a browser",
  llm: "Waiting for the AI",
};

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/**
 * One line about a job in flight: its place in the queue, or what it is
 * doing and for how long, with a Cancel button.
 */
export function JobStatus({
  progress,
  running,
  onCancel,
  className = "",
}: {
  progress: JobProgress | null;
  /** The text while running, when the job reports no steps. */
  running: string;
  onCancel?: () => void;
  className?: string;
}) {
  const job = progress?.job ?? null;
  const now = useNow(true);
  const queued = job?.state === "queued";
  const since = job?.startedAt ?? job?.createdAt ?? now;
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const step = progress?.log.at(-1)?.message ?? job?.lastProgress ?? null;

  return (
    <div className={`job-status ${className}`} role="status" aria-live="polite">
      <span className={queued ? "job-dot queued" : "job-dot"} aria-hidden />
      <span className="job-text">
        {!job ? (
          "Submitting…"
        ) : queued ? (
          <>
            {WAITING[job.pool]}
            {job.position !== null && job.position > 0 && (
              <span className="muted"> · {job.position} ahead</span>
            )}
          </>
        ) : (
          <>
            {step ?? running}
            <span className="muted"> · {seconds}s</span>
          </>
        )}
      </span>
      {onCancel && (
        <button type="button" className="ghost small" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}
