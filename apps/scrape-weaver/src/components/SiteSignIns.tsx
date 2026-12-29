import { useState } from "react";
import type { SignInVersion, SiteInfo, SiteLogin } from "../../server/sites/types.ts";
import { useAi } from "../lib/ai.ts";
import { timeAgo } from "../lib/scrapers.ts";
import {
  activateSignIn,
  deleteSignIn,
  exampleSignIn,
  proposeSignIn,
  retireSignIn,
  saveSignIn,
  startInspect,
  startSignIn,
  useInvalidateSites,
  useLogins,
  useRuns,
  useSignIns,
} from "../lib/sites-api.ts";
import { Notice } from "./AccountBits.tsx";
import { AiButton, AiCallout } from "./Ai.tsx";
import { Empty } from "./common.tsx";
import {
  DefinitionDialog,
  IssueList,
  JsonBlock,
  SiteError,
  SourceTag,
  VersionStatusBadge,
} from "./SiteBits.tsx";

/** A step as the editor holds it; the server has already checked it against the schema. */
interface SignInStep {
  op: string;
  url?: string;
  target?: Record<string, string>;
  optional?: boolean;
  credential?: string;
  value?: string;
  key?: string;
  urlIncludes?: string;
  reason?: string;
}

// Mirrors `describeTarget`/`describeStep` in @scrapeloom/sites, which isn't bundled for the
// browser (it brings zod and the capability engine).
function describeTarget(t: Record<string, string> | undefined): string {
  if (!t) return "?";
  if (t.css) return t.css;
  if (t.role) return t.name ? `${t.role} "${t.name}"` : t.role;
  if (t.label) return `label "${t.label}"`;
  if (t.placeholder) return `placeholder "${t.placeholder}"`;
  return `text "${t.text ?? ""}"`;
}

function describeStep(step: SignInStep): string {
  switch (step.op) {
    case "goto":
      return `Open ${step.url}`;
    case "click":
      return `Click ${describeTarget(step.target)}${step.optional ? " (if there)" : ""}`;
    case "fill":
      return `Fill ${describeTarget(step.target)} with ${
        step.credential ? `the ${step.credential}` : JSON.stringify(step.value)
      }`;
    case "press":
      return `Press ${step.key}${step.target ? ` in ${describeTarget(step.target)}` : ""}`;
    case "waitFor":
      return `Wait for ${[
        step.target ? describeTarget(step.target) : null,
        step.urlIncludes ? `a URL with "${step.urlIncludes}"` : null,
      ]
        .filter(Boolean)
        .join(" and ")}`;
    case "handOver":
      return `Hand over: ${step.reason}`;
    default:
      return step.op;
  }
}

interface SignInShape {
  strategy?: string;
  loginUrl?: string;
  steps?: SignInStep[];
  credentialDomains?: string[];
  check?: { mode?: string; url?: string };
}

const inDomains = (domain: string, domains: string[]) => {
  const d = domain.toLowerCase().replace(/^www\./, "");
  return domains.some((s) => d === s || d.endsWith(`.${s}`));
};

/** What a sign-in definition does, in sentences. */
function SignInSummary({ site, version }: { site: SiteInfo; version: SignInVersion }) {
  const def = version.definition as SignInShape;
  const steps = version.issues.length === 0 && Array.isArray(def.steps) ? def.steps : [];
  const foreign = (def.credentialDomains ?? []).filter((d) => !inDomains(d, site.domains));
  return (
    <div className="stack-tight small-text">
      <p>
        {def.strategy === "manual" ? "You sign in by hand" : "Fills the form"}, starting at{" "}
        <code className="mono">{def.loginUrl ?? "?"}</code>.
      </p>
      {steps.length > 0 && (
        <ol className="plain-list muted">
          {steps.map((step, i) => (
            <li key={i}>{describeStep(step)}</li>
          ))}
        </ol>
      )}
      {def.check && (
        <p className="muted">
          Session check: {def.check.mode === "http" ? "fetches" : "opens"}{" "}
          <code className="mono">{def.check.url}</code>
        </p>
      )}
      {foreign.length > 0 && (
        <div className="warning-box">
          <strong>Credentials go to {foreign.join(", ")}.</strong> That's outside the site's
          domains: fine for a sign-in provider you trust; otherwise don't test this definition.
        </div>
      )}
    </div>
  );
}

/** Versions of the site's sign-in definition: draft → tested → active → retired. */
export function SiteSignIns({ site, onRun }: { site: SiteInfo; onRun: (runId: string) => void }) {
  const versions = useSignIns(site.id);
  const logins = useLogins(site.id);
  const invalidate = useInvalidateSites();
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ initial: unknown; from?: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { enabled: aiEnabled } = useAi();
  const runs = useRuns(site.id);
  /** AI drafts from the pages the last inspection saw. */
  const inspected = (runs.data ?? []).some((r) => r.kind === "inspect" && r.status === "succeeded");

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

  const activate = (v: SignInVersion) => {
    const force = v.status !== "tested";
    if (
      force &&
      !window.confirm(
        `Use v${v.version} for sign-ins without testing it? No sign-in has worked with it yet.`,
      )
    ) {
      return;
    }
    void act(`activate-${v.id}`, () => activateSignIn(site.id, v.id, force));
  };
  const test = (v: SignInVersion, login: SiteLogin) =>
    act(`test-${v.id}`, async () => {
      const run = await startSignIn(site.id, {
        connection: login.id,
        versionId: v.id,
        mode: "auto",
      });
      onRun(run.id);
    });

  const empty = versions.data?.length === 0;
  const draftWithAi = (
    <AiButton
      small={!empty}
      primary={empty}
      busy={busy === "propose" ? "Drafting…" : null}
      disabled={busy !== null || runs.isPending}
      title="Drafts a sign-in from what the last inspection saw (value-free outlines only)"
      onClick={() =>
        void act("propose", async () => {
          if (!inspected) {
            onRun((await startInspect(site.id, true)).id);
            return;
          }
          const v = await proposeSignIn(site.id, {});
          setNotice(`AI drafted v${v.version}${v.note ? `: ${v.note}` : ""}.`);
          setOpen(v.id);
        })
      }
    >
      {inspected ? "Draft with AI" : "Inspect and draft with AI"}
    </AiButton>
  );

  return (
    <section className="panel stack">
      <div className="section-row">
        <h2>Sign-in</h2>
        {site.signIn ? (
          <span className="code-pill ok">
            v{site.signIn.version} in use · {site.signIn.strategy}
          </span>
        ) : (
          <span className="code-pill warn">none in use</span>
        )}
        <span className="spacer" />
        {versions.data && !empty && draftWithAi}
        <button
          type="button"
          className="small"
          onClick={() => setEditing({ initial: exampleSignIn(site.startUrl) })}
        >
          Write one
        </button>
      </div>
      <p className="muted small-text">
        Inspect the site to draft a sign-in from its pages. A draft becomes usable once a sign-in
        with it works (test it with a login); the first one that works is used by itself.
      </p>
      {error !== null && <SiteError error={error} />}
      {notice && (
        <Notice tone="info" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      )}
      {versions.isError ? (
        <SiteError error={versions.error} title="Could not load the sign-in versions" />
      ) : versions.isPending ? (
        <p className="muted">Loading…</p>
      ) : empty ? (
        aiEnabled ? (
          <AiCallout title="Let AI work out the sign-in" action={draftWithAi}>
            Your bridge opens the site, and a model drafts the steps from outlines of its pages. It
            never sees your credentials.
          </AiCallout>
        ) : (
          <Empty>No sign-in definitions yet.</Empty>
        )
      ) : (
        <ul className="version-list">
          {versions.data.map((v) => (
            <li key={v.id} className={open === v.id ? "version open" : "version"}>
              <button
                type="button"
                className="version-head"
                aria-expanded={open === v.id}
                onClick={() => setOpen(open === v.id ? null : v.id)}
              >
                <strong>v{v.version}</strong>
                <VersionStatusBadge status={v.status} />
                {v.issues.length > 0 && <span className="code-pill danger">problems</span>}
                <SourceTag source={v.source} />
                <span className="version-note muted small-text">{v.note ?? ""}</span>
                <span className="muted small-text">{timeAgo(Date.parse(v.createdAt))}</span>
              </button>
              {open === v.id && (
                <div className="version-body stack-tight">
                  <IssueList issues={v.issues} />
                  <SignInSummary site={site} version={v} />
                  {v.testedAt && (
                    <p className="muted small-text">
                      Signed in successfully {timeAgo(Date.parse(v.testedAt))}.
                    </p>
                  )}
                  <div className="panel-actions">
                    {(logins.data ?? []).length > 0 && v.issues.length === 0 && (
                      <TestWith
                        logins={logins.data ?? []}
                        disabled={busy !== null}
                        onTest={(login) => void test(v, login)}
                      />
                    )}
                    {v.status !== "active" && (
                      <button
                        type="button"
                        className="small"
                        disabled={busy !== null || v.issues.length > 0}
                        onClick={() => activate(v)}
                      >
                        Use for sign-ins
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
                              `Retire v${v.version}? Sign-ins stop until another is in use.`,
                            )
                          ) {
                            void act(`retire-${v.id}`, () => retireSignIn(site.id, v.id));
                          }
                        }}
                      >
                        Retire
                      </button>
                    )}
                    <button
                      type="button"
                      className="small"
                      onClick={() => setEditing({ initial: v.definition, from: v.version })}
                    >
                      Edit as a new draft
                    </button>
                    <AiButton
                      small
                      busy={busy === `revise-${v.id}` ? "Revising…" : null}
                      disabled={busy !== null}
                      onClick={() =>
                        void act(`revise-${v.id}`, async () => {
                          const next = await proposeSignIn(site.id, { versionId: v.id });
                          setNotice(
                            `AI drafted v${next.version}${next.note ? `: ${next.note}` : ""}.`,
                          );
                          setOpen(next.id);
                        })
                      }
                    >
                      Revise with AI
                    </AiButton>
                    {v.status !== "active" && (
                      <button
                        type="button"
                        className="small ghost danger-text"
                        disabled={busy !== null}
                        onClick={() => {
                          if (window.confirm(`Delete sign-in v${v.version}?`)) {
                            void act(`delete-${v.id}`, () => deleteSignIn(site.id, v.id));
                          }
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                  <details>
                    <summary className="small-text">Definition</summary>
                    <JsonBlock value={v.definition} label={`Sign-in v${v.version}`} />
                  </details>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <DefinitionDialog
          title={editing.from ? `New draft from v${editing.from}` : "New sign-in definition"}
          subtitle={`${site.name} · ${site.domains.join(", ")}`}
          initial={editing.initial}
          onClose={() => setEditing(null)}
          onSave={async (definition, note) => {
            const v = await saveSignIn(site.id, { definition, note });
            await invalidate();
            setEditing(null);
            setOpen(v.id);
          }}
        />
      )}
    </section>
  );
}

/** "Test with <login>": a sign-in with this version. */
function TestWith({
  logins,
  disabled,
  onTest,
}: {
  logins: SiteLogin[];
  disabled: boolean;
  onTest: (login: SiteLogin) => void;
}) {
  const [loginId, setLoginId] = useState(logins[0]?.id ?? "");
  const login = logins.find((l) => l.id === loginId);
  return (
    <span className="inline-control">
      <button
        type="button"
        className="small primary"
        disabled={disabled || !login || !!login.activeRunId}
        onClick={() => login && onTest(login)}
      >
        Test with
      </button>
      <select
        className="small-select"
        value={loginId}
        onChange={(e) => setLoginId(e.target.value)}
        aria-label="Login to test with"
      >
        {logins.map((l) => (
          <option key={l.id} value={l.id}>
            {l.label}
          </option>
        ))}
      </select>
    </span>
  );
}
