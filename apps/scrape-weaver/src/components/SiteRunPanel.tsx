import { useEffect, useRef, useState } from "react";
import type { RecordedCandidate, SiteRun } from "../../server/sites/types.ts";
import { useAiStatus } from "../lib/ai.ts";
import { Link } from "../lib/router.tsx";
import {
  controlRun,
  isActiveRun,
  proposeCapabilities,
  proposeSignIn,
  runLabel,
  useInvalidateSites,
  useRun,
} from "../lib/sites-api.ts";
import { Notice } from "./AccountBits.tsx";
import { JsonBlock, RunStatusBadge, SiteError } from "./SiteBits.tsx";

interface Observations {
  key?: string;
  version?: number;
  output?: unknown;
  reason?: string;
  candidates?: RecordedCandidate[];
  aiDrafts?: { key: string; version: number; note: string | null }[];
  versions?: { version: number; source: string }[];
  check?: { outcome: string; detail: string };
}

/**
 * A run in the bridge as it happens: what it's doing, what it waits for, and the browser's
 * latest screenshot. Polls while the run is going; refreshes the site when it ends.
 */
export function SiteRunPanel({
  siteId,
  runId,
  onClose,
}: {
  siteId: string;
  runId: string;
  onClose: () => void;
}) {
  const run = useRun(runId);
  const ai = useAiStatus();
  const invalidate = useInvalidateSites();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const wasActive = useRef<boolean | null>(null);
  const panel = useRef<HTMLElement>(null);

  const data = run.data;
  const active = data ? isActiveRun(data.status) : true;
  // When the run ends, everything it touched (sessions, versions, drafts) may have changed.
  useEffect(() => {
    if (!data) return;
    if (wasActive.current && !active) void invalidate();
    wasActive.current = active;
  }, [data, active, invalidate]);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [runId]);

  const act = async (name: string, action: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await action();
      await run.refetch();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const aiEnabled = ai.data?.enabled ?? false;
  const obs = (data?.observations ?? {}) as Observations;

  return (
    <section className="panel stack run-panel-live" ref={panel} aria-live="polite">
      {run.isError ? (
        <>
          <div className="section-row">
            <h2>Run</h2>
            <span className="spacer" />
            <button type="button" className="ghost small" onClick={onClose}>
              Close
            </button>
          </div>
          <SiteError error={run.error} title="Could not open this run" />
        </>
      ) : !data ? (
        <p className="muted">Loading the run…</p>
      ) : (
        <>
          <div className="section-row">
            <h2>
              {runLabel(data)}
              {data.connectionLabel && <span className="muted">: {data.connectionLabel}</span>}
            </h2>
            <RunStatusBadge status={data.status} />
            {data.signInVersion !== null && (
              <span className="muted small-text">sign-in v{data.signInVersion}</span>
            )}
            <span className="spacer" />
            {active && (
              <button
                type="button"
                className="small"
                disabled={busy !== null}
                onClick={() => void act("cancel", () => controlRun(runId, "cancel"))}
              >
                Cancel
              </button>
            )}
            {!active && data.kind === "record" && data.status === "succeeded" && aiEnabled && (
              <button
                type="button"
                className="small"
                disabled={busy !== null}
                onClick={() =>
                  void act("propose", async () => {
                    const versions = await proposeCapabilities(siteId, { runId });
                    setNotice(
                      `AI drafted ${versions.map((v) => `${v.key} v${v.version}`).join(", ")}. Test a draft to make it active.`,
                    );
                    await invalidate();
                  })
                }
              >
                {busy === "propose" ? "Asking…" : "Ask AI for drafts"}
              </button>
            )}
            {!active && data.kind === "sign-in" && data.status === "failed" && aiEnabled && (
              <button
                type="button"
                className="small"
                disabled={busy !== null}
                onClick={() =>
                  void act("propose", async () => {
                    const version = await proposeSignIn(siteId, { runId });
                    setNotice(
                      `AI drafted sign-in v${version.version}${version.note ? `: ${version.note}` : ""}. Test it with a login.`,
                    );
                    await invalidate();
                  })
                }
              >
                {busy === "propose" ? "Asking…" : "Ask AI to fix the sign-in"}
              </button>
            )}
            {!active &&
              data.kind === "test" &&
              data.status === "failed" &&
              data.capabilityVersionId &&
              aiEnabled && (
                <button
                  type="button"
                  className="small"
                  disabled={busy !== null}
                  onClick={() =>
                    void act("propose", async () => {
                      const versions = await proposeCapabilities(siteId, {
                        versionId: data.capabilityVersionId,
                      });
                      setNotice(
                        `AI drafted ${versions.map((v) => `${v.key} v${v.version}`).join(", ")}. Test it to make it active.`,
                      );
                      await invalidate();
                    })
                  }
                >
                  {busy === "propose" ? "Asking…" : "Ask AI to repair it"}
                </button>
              )}
            <button type="button" className="ghost small" onClick={onClose}>
              Close
            </button>
          </div>

          {data.status === "waiting" && <WaitingBox run={data} busy={busy} act={act} />}
          {data.status === "queued" && (
            <p className="muted small-text">Waiting for the bridge to start it…</p>
          )}
          {data.error && <div className="error-box run-error">{data.error}</div>}
          {error !== null && <SiteError error={error} />}
          {notice && (
            <Notice tone="info" onDismiss={() => setNotice(null)}>
              {notice}
            </Notice>
          )}

          <RunObservations run={data} obs={obs} />

          <div className="run-live-grid">
            {data.screenshot ? (
              <figure className="run-shot">
                <img src={data.screenshot} alt="The bridge's browser window" />
                {data.url && <figcaption className="muted small-text">{data.url}</figcaption>}
              </figure>
            ) : data.kind === "test" ? null : (
              <div className="run-shot empty">
                {active ? "Waiting for the browser…" : "No screenshot"}
              </div>
            )}
            <ol className="run-log" aria-label="Run log">
              {data.log.length === 0 && <li className="muted">Nothing logged yet.</li>}
              {data.log.map((entry, i) => (
                <li key={i} className={`log-${entry.level}`}>
                  <span className="muted">{new Date(entry.at).toLocaleTimeString()}</span>{" "}
                  {entry.message}
                </li>
              ))}
            </ol>
          </div>
        </>
      )}
    </section>
  );
}

function WaitingBox({
  run,
  busy,
  act,
}: {
  run: SiteRun;
  busy: string | null;
  act: (name: string, action: () => Promise<unknown>) => Promise<void>;
}) {
  const record = run.kind === "record";
  return (
    <div className="waiting-box" role="alert">
      <strong>Your turn</strong>
      <p>{run.waitingFor}</p>
      <p className="muted small-text">
        {record
          ? "Use the browser window the bridge opened on your computer. Everything you do on the site is recorded until you press I'm done."
          : "Use the browser window the bridge opened on your computer. The run carries on by itself once you're signed in; if it doesn't notice, tell it."}
      </p>
      <div className="panel-actions">
        <button
          type="button"
          className="primary"
          disabled={busy !== null}
          onClick={() => void act("confirm", () => controlRun(run.id, "confirm"))}
        >
          {record ? "I'm done" : "I've signed in"}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void act("cancel", () => controlRun(run.id, "cancel"))}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function RunObservations({ run, obs }: { run: SiteRun; obs: Observations }) {
  if (run.kind === "inspect" && obs.versions && obs.versions.length > 0) {
    return (
      <p className="small-text">
        Drafted sign-in{" "}
        {obs.versions
          .map((v) => `v${v.version} (${v.source === "ai" ? "AI" : v.source})`)
          .join(", ")}
        . Test a draft with a login to make it the one in use.
      </p>
    );
  }
  if (run.kind === "sign-in" && obs.check) {
    return (
      <p className="small-text">
        Session check: <strong>{obs.check.outcome}</strong>{" "}
        <span className="muted">{obs.check.detail}</span>
        {run.connectionId && (
          <>
            {" "}
            · <Link to={`/app/connections/${encodeURIComponent(run.connectionId)}`}>the login</Link>
          </>
        )}
      </p>
    );
  }
  if (run.kind === "record" && obs.candidates) {
    return (
      <div className="stack-tight small-text">
        <strong>Drafted from the recording</strong>
        {obs.candidates.length === 0 ? (
          <p className="muted">
            No same-site JSON, GraphQL or form request was seen: a browser capability may fit.
          </p>
        ) : (
          <ul className="plain-list">
            {obs.candidates.map((c, i) => (
              <li key={i} className={c.error ? "danger-text" : undefined}>
                <code>{c.key}</code>
                {c.version !== null && ` v${c.version}`} · {c.effect} · {c.label}
                {c.error && `: ${c.error}`}
              </li>
            ))}
          </ul>
        )}
        {obs.aiDrafts && obs.aiDrafts.length > 0 && (
          <p>AI drafted {obs.aiDrafts.map((d) => `${d.key} v${d.version}`).join(", ")}.</p>
        )}
        <p className="muted">Drafts are listed under Capabilities: test one to make it active.</p>
      </div>
    );
  }
  if (run.kind === "test" && !isActiveRun(run.status)) {
    if (run.status === "succeeded" && obs.output !== undefined) {
      return (
        <div className="stack-tight">
          <strong className="small-text">Output</strong>
          <JsonBlock value={obs.output} label="Test output" />
        </div>
      );
    }
    if (obs.reason) return <p className="small-text danger-text">{obs.reason}</p>;
  }
  return null;
}
