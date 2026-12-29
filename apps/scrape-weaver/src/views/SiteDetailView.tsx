import { type FormEvent, useState } from "react";
import type { SiteInfo } from "../../server/sites/types.ts";
import { Facts } from "../components/AccountBits.tsx";
import { AiIcon } from "../components/Ai.tsx";
import { CopyButton, Dialog, Empty } from "../components/common.tsx";
import { SiteCapabilities } from "../components/SiteCapabilities.tsx";
import { RunStatusBadge, SiteError } from "../components/SiteBits.tsx";
import { SiteLogins } from "../components/SiteLogins.tsx";
import { SiteRunPanel } from "../components/SiteRunPanel.tsx";
import { SiteSignIns } from "../components/SiteSignIns.tsx";
import { useAiStatus } from "../lib/ai.ts";
import { Link, navigate, useLocation } from "../lib/router.tsx";
import { timeAgo } from "../lib/scrapers.ts";
import {
  deleteSite,
  parseDomains,
  runLabel,
  startInspect,
  startRecord,
  updateSite,
  useInvalidateSites,
  useLogins,
  useRuns,
  useSite,
} from "../lib/sites-api.ts";

/** `/app/sites/<id>[?run=<runId>]`: one site, its logins, sign-in, capabilities and runs. */
export function SiteDetailView({ id }: { id: string }) {
  const { pathname, search } = useLocation();
  const query = useSite(id);
  const ai = useAiStatus();
  const invalidate = useInvalidateSites();
  const runId = search.get("run");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [inspectWithAi, setInspectWithAi] = useState(true);

  // The open run lives in the URL, so a sign-in link from the API (`?run=`) opens it.
  const openRun = (next: string) =>
    navigate(`${pathname}?run=${encodeURIComponent(next)}`, { replace: true });
  const closeRun = () => navigate(pathname, { replace: true });

  if (query.isPending) return <Empty>Loading…</Empty>;
  if (query.isError) {
    return (
      <div className="stack">
        <Link to="/app/sites">← Sites</Link>
        <SiteError error={query.error} title="Could not open this site" />
      </div>
    );
  }
  const site = query.data;
  const aiEnabled = ai.data?.enabled ?? false;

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
  const inspect = () =>
    act("inspect", async () => {
      const run = await startInspect(site.id, aiEnabled && inspectWithAi);
      openRun(run.id);
    });
  const remove = () => {
    if (
      !window.confirm(
        `Delete ${site.name}? Its logins, sessions, sign-in definitions, capabilities and runs are deleted too.`,
      )
    ) {
      return;
    }
    void act("delete", async () => {
      await deleteSite(site.id);
      navigate("/app/sites");
    });
  };

  return (
    <div className="stack site-detail">
      <Link to="/app/sites" className="muted">
        ← Sites
      </Link>

      <section className="panel scraper-head">
        <div className="scraper-head-main">
          <h1>{site.name}</h1>
          <div className="muted">
            <code>{site.slug}</code> ·{" "}
            <a href={site.startUrl} target="_blank" rel="noreferrer" className="wrap">
              {site.startUrl}
            </a>
          </div>
          <div className="chips">
            {site.domains.map((domain) => (
              <span key={domain} className="code-pill">
                {domain}
              </span>
            ))}
            {site.signIn ? (
              <span className="code-pill ok">sign-in v{site.signIn.version}</span>
            ) : (
              <span className="code-pill warn">no sign-in in use</span>
            )}
            {site.degraded > 0 && (
              <span className="status-badge status-degraded">{site.degraded} degraded</span>
            )}
          </div>
        </div>
        <div className="panel-actions">
          <button
            type="button"
            className="primary"
            disabled={busy !== null}
            title="Opens the site in your bridge, finds the way in and drafts sign-in definitions"
            onClick={() => void inspect()}
          >
            {aiEnabled && inspectWithAi && <AiIcon />}
            {busy === "inspect"
              ? "Starting…"
              : aiEnabled && inspectWithAi
                ? "Inspect with AI"
                : "Inspect"}
          </button>
          {aiEnabled && (
            <label
              className="check inline small-text"
              title="A model drafts a sign-in from the pages, next to the detected one"
            >
              <input
                type="checkbox"
                checked={inspectWithAi}
                onChange={(e) => setInspectWithAi(e.target.checked)}
              />
              AI draft
            </label>
          )}
          <button type="button" onClick={() => setRecording(true)} disabled={busy !== null}>
            Record a task
          </button>
          <button type="button" onClick={() => setEditing(true)}>
            Edit
          </button>
          <button type="button" className="ghost danger-text" onClick={remove}>
            Delete
          </button>
        </div>
      </section>

      {error !== null && <SiteError error={error} />}
      {runId && <SiteRunPanel key={runId} siteId={site.id} runId={runId} onClose={closeRun} />}

      <div className="scraper-columns">
        <div className="stack">
          <SiteLogins site={site} onRun={openRun} />
          <SiteSignIns site={site} onRun={openRun} />
          <SiteCapabilities site={site} onRun={openRun} onRecord={() => setRecording(true)} />
        </div>
        <div className="stack">
          <section className="panel stack">
            <h2>Details</h2>
            <Facts
              rows={[
                ["Domains", site.domains.join(", ")],
                ["Start page", site.startUrl],
                ["Logins", `${site.connections.total} (${site.connections.ready} ready)`],
                [
                  "Sessions",
                  `${site.sessions.authenticated} signed in · ${site.sessions.expired} expired · ${site.sessions.error} failing`,
                ],
                ["Created", timeAgo(Date.parse(site.createdAt))],
                ["ID", <code className="mono">{site.id}</code>],
              ]}
            />
            <div className="secret-row small-text">
              <span className="muted">API:</span>
              <code className="secret-value">/api/v1/sites/{site.slug}</code>
              <CopyButton text={`${window.location.origin}/api/v1/sites/${site.slug}`} />
            </div>
          </section>
          <RunsSection siteId={site.id} openRunId={runId} onOpen={openRun} />
        </div>
      </div>

      {editing && <EditSiteDialog site={site} onClose={() => setEditing(false)} />}
      {recording && (
        <RecordDialog
          site={site}
          aiEnabled={aiEnabled}
          onStarted={(next) => {
            setRecording(false);
            openRun(next);
          }}
          onClose={() => setRecording(false)}
        />
      )}
    </div>
  );
}

function RunsSection({
  siteId,
  openRunId,
  onOpen,
}: {
  siteId: string;
  openRunId: string | null;
  onOpen: (runId: string) => void;
}) {
  const runs = useRuns(siteId);
  return (
    <section className="panel stack">
      <h2>Runs</h2>
      {runs.isError ? (
        <SiteError error={runs.error} title="Could not load the runs" />
      ) : runs.isPending ? (
        <p className="muted">Loading…</p>
      ) : runs.data.length === 0 ? (
        <p className="muted small-text">No runs yet. Inspect the site to start.</p>
      ) : (
        <ul className="run-list">
          {runs.data.map((run) => (
            <li key={run.id}>
              <button
                type="button"
                className={openRunId === run.id ? "run-item active" : "run-item"}
                aria-current={openRunId === run.id ? "true" : undefined}
                onClick={() => onOpen(run.id)}
              >
                <span className="run-item-head">
                  <span>
                    {runLabel(run)}
                    {run.signInVersion !== null && (
                      <span className="muted"> · v{run.signInVersion}</span>
                    )}
                  </span>
                  <RunStatusBadge status={run.status} />
                </span>
                <span className="muted small-text">
                  {run.connectionLabel ? `${run.connectionLabel} · ` : ""}
                  {timeAgo(Date.parse(run.createdAt))}
                </span>
                {run.error && (
                  <span className="danger-text small-text run-item-error">{run.error}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EditSiteDialog({ site, onClose }: { site: SiteInfo; onClose: () => void }) {
  const invalidate = useInvalidateSites();
  const [name, setName] = useState(site.name);
  const [slug, setSlug] = useState(site.slug);
  const [startUrl, setStartUrl] = useState(site.startUrl);
  const [domains, setDomains] = useState(site.domains.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const list = parseDomains(domains);
    if (list.length === 0) {
      setError(new Error("A site needs at least one domain"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateSite(site.id, {
        name: name.trim(),
        slug: slug.trim(),
        startUrl: startUrl.trim(),
        domains: list,
      });
      await invalidate();
      onClose();
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog title={`Edit ${site.name}`} size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <div className="form-grid">
          <label className="field">
            <span>Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              required
            />
          </label>
          <label className="field">
            <span>Slug</span>
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              maxLength={60}
              required
              spellCheck={false}
            />
          </label>
        </div>
        <label className="field">
          <span>Start page</span>
          <input
            type="url"
            value={startUrl}
            onChange={(e) => setStartUrl(e.target.value)}
            required
          />
        </label>
        <label className="field">
          <span>Domains</span>
          <input
            type="text"
            value={domains}
            onChange={(e) => setDomains(e.target.value)}
            spellCheck={false}
            required
          />
          <small className="muted">
            Each covers its subdomains. Removing one can leave sign-ins and capabilities with
            problems: they never send anything outside these.
          </small>
        </label>
        {error !== null && <SiteError error={error} title="Could not save" />}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function RecordDialog({
  site,
  aiEnabled,
  onStarted,
  onClose,
}: {
  site: SiteInfo;
  aiEnabled: boolean;
  onStarted: (runId: string) => void;
  onClose: () => void;
}) {
  const logins = useLogins(site.id);
  const signedIn = (logins.data ?? []).filter((l) => l.session?.status === "authenticated");
  const [loginId, setLoginId] = useState("");
  const [url, setUrl] = useState(site.startUrl);
  const [useAi, setUseAi] = useState(aiEnabled);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const chosen = loginId === "" ? (signedIn[0]?.id ?? null) : loginId === "none" ? null : loginId;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setStarting(true);
    setError(null);
    try {
      const run = await startRecord(site.id, {
        connection: chosen,
        url: url.trim() || null,
        useAi: aiEnabled && useAi,
      });
      onStarted(run.id);
    } catch (caught) {
      setError(caught);
      setStarting(false);
    }
  };

  return (
    <Dialog title="Record a task" subtitle={site.name} size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <p className="muted small-text">
          Your bridge opens the site; do the task once (list your orders, send a message…) and press
          I'm done. Scrape Weaver drafts capabilities from the requests it saw. Values you type are
          redacted from the recording.
        </p>
        <label className="field">
          <span>As login</span>
          <select value={chosen ?? "none"} onChange={(e) => setLoginId(e.target.value)}>
            {signedIn.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
            <option value="none">No login (signed out)</option>
          </select>
          {signedIn.length === 0 && (
            <small className="muted">
              No login has a session yet; sign one in first to record signed-in tasks.
            </small>
          )}
        </label>
        <label className="field">
          <span>Start on</span>
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        {aiEnabled && (
          <label className="check">
            <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} />
            <span>
              <strong className="ai-tag">
                <AiIcon />
                Draft capabilities with AI
              </strong>{" "}
              <span className="muted">It sees request shapes, never values.</span>
            </span>
          </label>
        )}
        {error !== null && <SiteError error={error} title="Could not start recording" />}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={starting}>
            {starting ? "Starting…" : "Start recording"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
