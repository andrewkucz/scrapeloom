import type { CapabilityRunResult } from "@scrapeloom/client";
import { type FormEvent, useState } from "react";
import type {
  CapabilityVersion,
  FixtureReplay,
  SiteCapability,
  SiteInfo,
  SiteLogin,
  SiteRun,
} from "../../server/sites/types.ts";
import { useAi } from "../lib/ai.ts";
import { timeAgo } from "../lib/scrapers.ts";
import {
  activateCapability,
  capabilityCurl,
  deleteCapability,
  exampleCapability,
  isActiveRun,
  proposeCapabilities,
  replayFixtures,
  retireCapability,
  runCapability,
  saveCapability,
  testCapability,
  useCapabilities,
  useInvalidateSites,
  useLogins,
} from "../lib/sites-api.ts";
import { Notice } from "./AccountBits.tsx";
import { AiButton, AiCallout } from "./Ai.tsx";
import { CopyButton, Dialog, Empty, formatMs } from "./common.tsx";
import {
  DefinitionDialog,
  IssueList,
  JsonBlock,
  SiteError,
  SourceTag,
  VersionStatusBadge,
} from "./SiteBits.tsx";

interface CapabilityShape {
  description?: string;
  execution?: { kind?: string; request?: { method?: string; url?: string } };
  fixtures?: { input?: Record<string, unknown> }[];
}

const EFFECT_CLASS = { read: "", write: "warn", destructive: "danger" } as const;

/** The site's capabilities: one per key, each with versions; the active one runs over the API. */
export function SiteCapabilities({
  site,
  onRun,
  onRecord,
}: {
  site: SiteInfo;
  onRun: (runId: string) => void;
  onRecord: () => void;
}) {
  const capabilities = useCapabilities(site.id);
  const { enabled: aiEnabled } = useAi();
  const invalidate = useInvalidateSites();
  const [writing, setWriting] = useState<{ initial: unknown; title: string } | null>(null);

  return (
    <section className="panel stack">
      <div className="section-row">
        <h2>Capabilities</h2>
        {site.degraded > 0 && (
          <span className="status-badge status-degraded">{site.degraded} degraded</span>
        )}
        <span className="spacer" />
        <button type="button" className="small" onClick={onRecord}>
          Record a task
        </button>
        <button
          type="button"
          className="small"
          onClick={() =>
            setWriting({ initial: exampleCapability(site.startUrl), title: "New capability" })
          }
        >
          Write one
        </button>
      </div>
      <p className="muted small-text">
        Record a task in your bridge (sign in first, to record as a login) and Scrape Weaver drafts
        capabilities from the requests it saw. Test a draft to make it active; active capabilities
        run over the API as any of the site's logins.
      </p>
      {capabilities.isError ? (
        <SiteError error={capabilities.error} title="Could not load the capabilities" />
      ) : capabilities.isPending ? (
        <p className="muted">Loading…</p>
      ) : capabilities.data.length === 0 ? (
        aiEnabled ? (
          <AiCallout
            title="Do it once, and AI drafts the capability"
            action={
              <AiButton primary onClick={onRecord}>
                Record a task
              </AiButton>
            }
          >
            A model turns the requests your recording made into capabilities you can test and call
            over the API. It sees their shapes, never their values.
          </AiCallout>
        ) : (
          <Empty>No capabilities yet. Record a task to draft some.</Empty>
        )
      ) : (
        <div className="stack">
          {capabilities.data.map((capability) => (
            <CapabilityCard
              key={capability.key}
              site={site}
              capability={capability}
              onRun={onRun}
              onEdit={(v) =>
                setWriting({
                  initial: v.definition,
                  title: `New draft of ${v.key} from v${v.version}`,
                })
              }
            />
          ))}
        </div>
      )}
      {writing && (
        <DefinitionDialog
          title={writing.title}
          subtitle={`${site.name} · ${site.domains.join(", ")}`}
          initial={writing.initial}
          onClose={() => setWriting(null)}
          onSave={async (definition, note) => {
            await saveCapability(site.id, { definition, note });
            await invalidate();
            setWriting(null);
          }}
        />
      )}
    </section>
  );
}

type Trying =
  | { mode: "test"; version: CapabilityVersion }
  | { mode: "curl"; version: CapabilityVersion }
  | { mode: "run"; version: CapabilityVersion };

function CapabilityCard({
  site,
  capability,
  onRun,
  onEdit,
}: {
  site: SiteInfo;
  capability: SiteCapability;
  onRun: (runId: string) => void;
  onEdit: (version: CapabilityVersion) => void;
}) {
  const invalidate = useInvalidateSites();
  const [open, setOpen] = useState<string | null>(null);
  const [trying, setTrying] = useState<Trying | null>(null);
  const [replays, setReplays] = useState<{ versionId: string; results: FixtureReplay[] } | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active = capability.active;

  const act = async (name: string, action: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await action();
      await invalidate();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };
  const activate = (v: CapabilityVersion) => {
    const force = v.status !== "tested";
    if (force && !window.confirm(`Make ${v.key} v${v.version} active without a passing test?`)) {
      return;
    }
    void act(`activate-${v.id}`, () => activateCapability(site.id, v.id, force));
  };
  const repair = (v: CapabilityVersion) =>
    act(`repair-${v.id}`, async () => {
      const drafts = await proposeCapabilities(site.id, { versionId: v.id });
      setNotice(
        `AI drafted ${drafts.map((d) => `${d.key} v${d.version}`).join(", ")}. Test it to make it active.`,
      );
    });

  return (
    <article className="capability-card">
      <header className="section-row">
        <h3>{capability.name}</h3>
        <code className="code-pill">{capability.key}</code>
        <span className={`code-pill ${EFFECT_CLASS[capability.effect]}`}>{capability.effect}</span>
        <span className="code-pill">{capability.kind}</span>
        {active ? (
          active.health === "degraded" ? (
            <span className="status-badge status-degraded" title={active.healthError ?? undefined}>
              degraded
            </span>
          ) : (
            <span className="status-badge status-ok">v{active.version} active</span>
          )
        ) : (
          <span className="status-badge status-unreachable">no active version</span>
        )}
        <span className="spacer" />
        {active && (
          <button
            type="button"
            className="small primary"
            onClick={() => setTrying({ mode: "run", version: active })}
          >
            Run
          </button>
        )}
      </header>
      {capability.description && <p className="muted small-text">{capability.description}</p>}
      {active?.health === "degraded" && (
        <div className="warning-box small-text">
          <strong>
            Drifted{active.healthAt ? ` ${timeAgo(Date.parse(active.healthAt))}` : ""}:
          </strong>{" "}
          {active.healthError ?? "the output stopped matching its schema."}
          {active.healthShape !== null && active.healthShape !== undefined && (
            <details>
              <summary>The failing response's shape</summary>
              <JsonBlock value={active.healthShape} label="Response shape" />
            </details>
          )}
          <div className="panel-actions">
            <AiButton
              small
              primary
              busy={busy === `repair-${active.id}` ? "Repairing…" : null}
              disabled={busy !== null}
              onClick={() => void repair(active)}
            >
              Repair with AI
            </AiButton>
          </div>
        </div>
      )}
      {active && (
        <p className="muted small-text">
          Last run {active.lastRunAt ? timeAgo(Date.parse(active.lastRunAt)) : "never"}
          {active.lastOkAt && ` · last worked ${timeAgo(Date.parse(active.lastOkAt))}`}
        </p>
      )}
      {error !== null && <SiteError error={error} />}
      {notice && (
        <Notice tone="info" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      )}

      <ul className="version-list">
        {capability.versions.map((v) => {
          const def = v.definition as CapabilityShape;
          const fixtures = def.fixtures?.length ?? 0;
          return (
            <li key={v.id} className={open === v.id ? "version open" : "version"}>
              <button
                type="button"
                className="version-head"
                aria-expanded={open === v.id}
                onClick={() => setOpen(open === v.id ? null : v.id)}
              >
                <strong>v{v.version}</strong>
                <VersionStatusBadge status={v.status} />
                {v.health === "degraded" && (
                  <span className="status-badge status-degraded">degraded</span>
                )}
                {v.issues.length > 0 && <span className="code-pill danger">problems</span>}
                <SourceTag source={v.source} />
                <span className="version-note muted small-text">{v.note ?? ""}</span>
                <span className="muted small-text">{timeAgo(Date.parse(v.createdAt))}</span>
              </button>
              {open === v.id && (
                <div className="version-body stack-tight">
                  <IssueList issues={v.issues} />
                  {def.execution?.kind === "http" && def.execution.request && (
                    <p className="small-text">
                      <code className="code-pill">{def.execution.request.method}</code>{" "}
                      <code className="mono">{def.execution.request.url}</code>
                    </p>
                  )}
                  <p className="muted small-text">
                    {fixtures > 0
                      ? `${fixtures} recorded fixture${fixtures === 1 ? "" : "s"}`
                      : "No fixtures"}
                    {v.testedAt && ` · passed a test ${timeAgo(Date.parse(v.testedAt))}`}
                  </p>
                  <div className="panel-actions">
                    <button
                      type="button"
                      className="small primary"
                      disabled={busy !== null || v.issues.length > 0}
                      onClick={() => setTrying({ mode: "test", version: v })}
                    >
                      Test
                    </button>
                    {def.execution?.kind === "http" && (
                      <button
                        type="button"
                        className="small"
                        onClick={() => setTrying({ mode: "curl", version: v })}
                      >
                        Copy as curl
                      </button>
                    )}
                    {fixtures > 0 && (
                      <button
                        type="button"
                        className="small"
                        disabled={busy !== null}
                        onClick={() =>
                          void act(`replay-${v.id}`, async () => {
                            setReplays({
                              versionId: v.id,
                              results: await replayFixtures(site.id, v.id),
                            });
                          })
                        }
                      >
                        Replay fixtures
                      </button>
                    )}
                    {v.status !== "active" && (
                      <button
                        type="button"
                        className="small"
                        disabled={busy !== null || v.issues.length > 0}
                        onClick={() => activate(v)}
                      >
                        Make active
                      </button>
                    )}
                    {v.status === "active" && (
                      <button
                        type="button"
                        className="small"
                        disabled={busy !== null}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Retire ${v.key} v${v.version}? The API can't run it until another version is active.`,
                            )
                          ) {
                            void act(`retire-${v.id}`, () => retireCapability(site.id, v.id));
                          }
                        }}
                      >
                        Retire
                      </button>
                    )}
                    <button type="button" className="small" onClick={() => onEdit(v)}>
                      Edit as a new draft
                    </button>
                    <AiButton
                      small
                      busy={busy === `repair-${v.id}` ? "Revising…" : null}
                      disabled={busy !== null}
                      onClick={() => void repair(v)}
                    >
                      Revise with AI
                    </AiButton>
                    {v.status !== "active" && (
                      <button
                        type="button"
                        className="small ghost danger-text"
                        disabled={busy !== null}
                        onClick={() => {
                          if (window.confirm(`Delete ${v.key} v${v.version}?`)) {
                            void act(`delete-${v.id}`, () => deleteCapability(site.id, v.id));
                          }
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                  {replays?.versionId === v.id && (
                    <ul className="plain-list small-text">
                      {replays.results.map((r) => (
                        <li key={r.index} className={r.ok ? "ok-text" : "danger-text"}>
                          Fixture {r.index + 1}: {r.ok ? "replays" : r.error}
                        </li>
                      ))}
                    </ul>
                  )}
                  <details>
                    <summary className="small-text">Definition</summary>
                    <JsonBlock value={v.definition} label={`${v.key} v${v.version}`} />
                  </details>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {trying && (
        <TryDialog
          site={site}
          capability={capability}
          trying={trying}
          onRun={(runId) => {
            setTrying(null);
            onRun(runId);
          }}
          onClose={() => setTrying(null)}
        />
      )}
    </article>
  );
}

function defaultInput(version: CapabilityVersion): string {
  const def = version.definition as CapabilityShape;
  return JSON.stringify(def.fixtures?.[0]?.input ?? {}, null, 2);
}

/** Test a version, run the active one, or copy a version as curl: input, login, result. */
function TryDialog({
  site,
  capability,
  trying,
  onRun,
  onClose,
}: {
  site: SiteInfo;
  capability: SiteCapability;
  trying: Trying;
  onRun: (runId: string) => void;
  onClose: () => void;
}) {
  const logins = useLogins(site.id);
  const invalidate = useInvalidateSites();
  const signedIn = (logins.data ?? []).filter((l) => l.session?.status === "authenticated");
  const { mode, version } = trying;
  const [input, setInput] = useState(() => defaultInput(version));
  const [loginId, setLoginId] = useState<string>("");
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [testRun, setTestRun] = useState<SiteRun | null>(null);
  const [result, setResult] = useState<CapabilityRunResult | null>(null);
  const [curl, setCurl] = useState<{ curl: string | null; error: string | null } | null>(null);
  const writes = capability.effect !== "read";
  const login: SiteLogin | undefined = signedIn.find((l) => l.id === loginId) ?? signedIn[0];
  const chosen = loginId === "none" ? null : (login ?? null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let parsed: Record<string, unknown>;
    try {
      const value = JSON.parse(input || "{}") as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      parsed = value as Record<string, unknown>;
    } catch {
      setError(new Error("The input must be a JSON object"));
      return;
    }
    setBusy(true);
    setError(null);
    setTestRun(null);
    setResult(null);
    setCurl(null);
    try {
      if (mode === "curl") {
        setCurl(await capabilityCurl(site.id, version.id, parsed));
      } else if (mode === "test") {
        const run = await testCapability(site.id, version.id, {
          connection: chosen?.id ?? null,
          input: parsed,
          ...(writes ? { confirm: confirmWrite } : {}),
        });
        if (isActiveRun(run.status)) {
          onRun(run.id);
          return;
        }
        setTestRun(run);
        await invalidate();
      } else {
        if (!chosen) throw new Error("Choose a signed-in login to run as");
        setResult(
          await runCapability(site.id, capability.key, { connection: chosen.id, input: parsed }),
        );
        await invalidate();
      }
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode === "test"
      ? `Test ${version.key} v${version.version}`
      : mode === "curl"
        ? `${version.key} v${version.version} as curl`
        : `Run ${capability.key}`;
  const obs = (testRun?.observations ?? {}) as { output?: unknown; reason?: string };

  return (
    <Dialog title={title} subtitle={capability.name} size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <label className="field">
          <span>Input (JSON)</span>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            rows={6}
            spellCheck={false}
          />
        </label>
        {mode !== "curl" && (
          <label className="field">
            <span>As login</span>
            <select value={chosen?.id ?? "none"} onChange={(e) => setLoginId(e.target.value)}>
              {mode === "test" && <option value="none">No login (signed out)</option>}
              {signedIn.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
            {signedIn.length === 0 && (
              <small className="muted">
                No login has a session: sign one in from the Logins section.
              </small>
            )}
          </label>
        )}
        {mode === "curl" && (
          <p className="muted small-text">
            Session cookies and prelude values become shell variables; nothing secret is put in the
            command.
          </p>
        )}
        {mode === "test" && writes && (
          <label className="check">
            <input
              type="checkbox"
              checked={confirmWrite}
              onChange={(e) => setConfirmWrite(e.target.checked)}
            />
            <span>
              This capability {capability.effect === "destructive" ? "deletes" : "changes"} real
              data on {site.name}. Run it anyway.
            </span>
          </label>
        )}
        {mode === "run" && writes && (
          <div className="warning-box small-text">
            This capability {capability.effect === "destructive" ? "deletes" : "changes"} real data.
          </div>
        )}
        {error !== null && <SiteError error={error} />}
        {testRun && (
          <div className={testRun.status === "succeeded" ? "notice-box notice-ok" : "error-box"}>
            <div className="stack-tight">
              <strong>{testRun.status === "succeeded" ? "Passed" : "Failed"}</strong>
              {testRun.error && <span>{testRun.error}</span>}
              {obs.reason && <span>{obs.reason}</span>}
              {obs.output !== undefined && <JsonBlock value={obs.output} label="Output" />}
            </div>
          </div>
        )}
        {result && (
          <div className="stack-tight">
            <span className="muted small-text">
              v{result.version}
              {result.status !== null && ` · HTTP ${result.status}`} · {formatMs(result.durationMs)}
            </span>
            <JsonBlock value={result.output} label="Output" />
          </div>
        )}
        {curl &&
          (curl.curl ? (
            <div className="snippet-wrap">
              <pre className="snippet">{curl.curl}</pre>
              <div className="snippet-copy">
                <CopyButton text={curl.curl} />
              </div>
            </div>
          ) : (
            <div className="error-box">{curl.error ?? "No curl for this version."}</div>
          ))}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Close
          </button>
          <button
            type="submit"
            className="primary"
            disabled={
              busy || (mode === "test" && writes && !confirmWrite) || (mode === "run" && !chosen)
            }
          >
            {busy
              ? mode === "curl"
                ? "Building…"
                : "Running…"
              : mode === "test"
                ? "Run test"
                : mode === "curl"
                  ? "Make curl"
                  : "Run"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
