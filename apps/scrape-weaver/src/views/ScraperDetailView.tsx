import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ScraperDetail, Visibility } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import { CheckExplanation, CheckOptions } from "../components/CheckOptions.tsx";
import { CodeEditor } from "../components/CodeEditor.tsx";
import {
  CopyButton,
  CoverageBar,
  Dialog,
  Empty,
  ErrorBox,
  formatMs,
  StatusBadge,
} from "../components/common.tsx";
import { Menu, MoreIcon } from "../components/Menu.tsx";
import { HealthPanel } from "../components/RunResults.tsx";
import { SaveDialog } from "../components/SaveDialog.tsx";
import { Link, navigate } from "../lib/router.tsx";
import {
  CHECK_INTERVALS,
  checkScraperNow,
  deleteScraper,
  forkScraper,
  getCheck,
  getRevision,
  secretHeaders,
  sharedDefinitionUrl,
  timeAgo,
  updateScraper,
  useInvalidateScrapers,
  useScraper,
  VISIBILITY_LABELS,
} from "../lib/scrapers.ts";
import { CheckStrip, intervalLabel } from "../components/ScraperBits.tsx";
import { TryPanel } from "../components/TryPanel.tsx";
import { draftFromScraper, type StudioDraft } from "./StudioView.tsx";

export function ScraperDetailView({
  id,
  onOpenDraft,
}: {
  id: string;
  onOpenDraft: (draft: StudioDraft) => void;
}) {
  const query = useScraper(id);
  const invalidate = useInvalidateScrapers();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [viewCheck, setViewCheck] = useState<string | null>(null);
  const [viewRevision, setViewRevision] = useState<number | null>(null);

  if (query.isPending) return <Empty>Loading…</Empty>;
  if (query.isError) {
    return (
      <div className="stack">
        <Link to="/app/scrapers">← Your scrapers</Link>
        <ErrorBox error={errorDetails(query.error)} title="Could not open this scraper" />
      </div>
    );
  }
  const scraper = query.data;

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
  const change = (patch: Parameters<typeof updateScraper>[1]) =>
    act("update", () => updateScraper(scraper.id, patch));

  const fork = () =>
    act("fork", async () => {
      const copy = await forkScraper(scraper.id);
      navigate(`/app/scrapers/${copy.id}`);
    });
  const remove = () => {
    if (!window.confirm(`Delete "${scraper.title}", its revisions and check history?`)) return;
    void act("delete", async () => {
      await deleteScraper(scraper.id);
      navigate("/app/scrapers");
    });
  };

  return (
    <div className="scraper-detail stack">
      <Link to={scraper.mine ? "/app/scrapers" : "/app/explore"} className="muted">
        ← {scraper.mine ? "Your scrapers" : "Explore"}
      </Link>

      <section className="panel scraper-head">
        <div className="scraper-head-main">
          <h1>{scraper.title}</h1>
          <div className="muted">
            <code>{scraper.slug}</code> · revision {scraper.revision} · by{" "}
            {scraper.mine ? "you" : scraper.owner.name} · updated {timeAgo(scraper.updatedAt)}
            {scraper.forkedFromScraper && (
              <>
                {" "}
                · forked from{" "}
                <Link to={`/app/scrapers/${scraper.forkedFromScraper.id}`}>
                  {scraper.forkedFromScraper.title}
                </Link>
              </>
            )}
          </div>
          {scraper.description && <p>{scraper.description}</p>}
          <div className="chips">
            <span className="code-pill">{scraper.sourceType}</span>
            {scraper.sourceHost && <span className="code-pill">{scraper.sourceHost}</span>}
            {scraper.urlPatterns.map((pattern) => (
              <code key={pattern} className="code-pill" title="urlPattern">
                {pattern}
              </code>
            ))}
            {scraper.tags.map((tag) => (
              <span key={tag} className="chip">
                {tag}
              </span>
            ))}
          </div>
        </div>
        <div className="panel-actions">
          <button
            type="button"
            className="primary"
            onClick={() => onOpenDraft(draftFromScraper(scraper))}
          >
            Open in Studio
          </button>
          {scraper.mine && (
            <button type="button" onClick={() => setEditing(true)}>
              Edit details
            </button>
          )}
          {scraper.mine ? (
            <Menu
              label={<MoreIcon />}
              ariaLabel="More actions"
              className="icon-button"
              caret={false}
              items={[
                {
                  label: "Duplicate",
                  hint: "Makes a private copy",
                  disabled: busy === "fork",
                  onSelect: () => void fork(),
                },
                {
                  label: <span className="danger-text">Delete…</span>,
                  disabled: busy === "delete",
                  onSelect: remove,
                },
              ]}
            />
          ) : (
            <button type="button" onClick={() => void fork()} disabled={busy === "fork"}>
              Fork
            </button>
          )}
        </div>
      </section>

      {error !== null && <ErrorBox error={errorDetails(error)} />}

      <div className="scraper-columns">
        <div className="stack">
          {/* Another revision may take other inputs, so it starts over. */}
          <TryPanel key={`${scraper.id}:${scraper.revision}`} scraper={scraper} />
          {scraper.mine && (
            <HealthSection
              scraper={scraper}
              busy={busy}
              onCheck={() => void act("check", () => checkScraperNow(scraper.id))}
              onChange={(patch) => void change(patch)}
              onView={setViewCheck}
            />
          )}
          <section className="panel stack">
            <div className="section-row">
              <h2>Definition</h2>
              <span className="spacer" />
              <CopyButton text={scraper.text} />
            </div>
            <CodeEditor
              className="detail-editor"
              value={scraper.text}
              language={scraper.format}
              readOnly
              ariaLabel="Definition"
            />
          </section>
        </div>

        <div className="stack">
          <SharingSection
            scraper={scraper}
            onChange={(visibility) => void change({ visibility })}
            busy={busy === "update"}
          />
          <section className="panel stack">
            <h2>Revisions</h2>
            <ul className="revision-list">
              {scraper.revisions.map((revision) => (
                <li key={revision.revision}>
                  <button
                    type="button"
                    className="library-open"
                    onClick={() => setViewRevision(revision.revision)}
                  >
                    <span className="code-pill">r{revision.revision}</span>
                    <span className="revision-message">
                      {revision.message || <span className="muted">No message</span>}
                    </span>
                    <span className="muted small-text">{timeAgo(revision.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      {editing && (
        <SaveDialog
          heading="Scraper details"
          initial={{
            title: scraper.title,
            description: scraper.description,
            visibility: scraper.visibility,
          }}
          definition={scraper.definition}
          onSave={async (details) => {
            await updateScraper(scraper.id, details);
            await invalidate();
            setEditing(false);
          }}
          onClose={() => setEditing(false)}
        />
      )}
      {viewCheck && (
        <CheckDialog
          scraperId={scraper.id}
          checkId={viewCheck}
          onClose={() => setViewCheck(null)}
        />
      )}
      {viewRevision !== null && (
        <RevisionDialog
          scraper={scraper}
          revision={viewRevision}
          onOpen={(text, format) => {
            const draft = draftFromScraper(scraper);
            onOpenDraft({ ...draft, text, format });
          }}
          onRestore={async (text, format) => {
            await updateScraper(scraper.id, {
              text,
              format,
              message: `Restored revision ${viewRevision}`,
            });
            await invalidate();
            setViewRevision(null);
          }}
          onClose={() => setViewRevision(null)}
        />
      )}
    </div>
  );
}

function HealthSection({
  scraper,
  busy,
  onCheck,
  onChange,
  onView,
}: {
  scraper: ScraperDetail;
  busy: string | null;
  onCheck: () => void;
  onChange: (patch: Parameters<typeof updateScraper>[1]) => void;
  onView: (checkId: string) => void;
}) {
  const [minCoverage, setMinCoverage] = useState(
    scraper.schedule.minCoverage === null ? "" : String(scraper.schedule.minCoverage),
  );
  return (
    <section className="panel stack">
      <div className="section-row">
        <h2>Health</h2>
        {scraper.checking ? (
          <span className="status-badge status-pending">{scraper.checking}</span>
        ) : (
          scraper.lastCheck && <StatusBadge status={scraper.lastCheck.status} />
        )}
        <CheckStrip
          checks={scraper.checks.slice(0, 30).map((c) => ({ status: c.status, at: c.checkedAt }))}
        />
        <span className="spacer" />
        <button
          type="button"
          className="primary small"
          onClick={onCheck}
          disabled={busy === "check" || !!scraper.checking}
        >
          {scraper.checking ? "Checking…" : "Check now"}
        </button>
      </div>
      <div className="option-row">
        <label className="field inline">
          <span>Schedule</span>
          <select
            value={scraper.schedule.interval ?? ""}
            onChange={(e) =>
              onChange({ checkInterval: e.target.value === "" ? null : Number(e.target.value) })
            }
          >
            {CHECK_INTERVALS.map((interval) => (
              <option key={interval.label} value={interval.minutes ?? ""}>
                {interval.label}
              </option>
            ))}
          </select>
        </label>
        <CheckOptions
          mode={scraper.schedule.mode}
          onModeChange={(checkMode) => onChange({ checkMode })}
          minCoverage={minCoverage}
          onMinCoverageChange={setMinCoverage}
          onMinCoverageBlur={() => {
            const value = minCoverage === "" ? null : Number(minCoverage);
            if (value !== scraper.schedule.minCoverage) onChange({ minCoverage: value });
          }}
        />
        {scraper.schedule.interval !== null && scraper.schedule.nextAt !== null && (
          <span className="muted small-text">
            {intervalLabel(scraper.schedule.interval)}, next {timeAgo(scraper.schedule.nextAt)}
          </span>
        )}
      </div>
      <CheckExplanation mode={scraper.schedule.mode} minCoverage={minCoverage} />
      {scraper.checks.length === 0 ? (
        <Empty>
          No checks yet. A check runs the definition with its <code>exampleInputs</code> (or{" "}
          <code>exampleUrl</code>) and compares the output with its <code>example</code>.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Status</th>
                <th>Coverage</th>
                <th>Took</th>
                <th>Rev.</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {scraper.checks.map((check) => (
                <tr key={check.id} className="clickable" onClick={() => onView(check.id)}>
                  <td
                    className="muted small-text"
                    title={new Date(check.checkedAt).toLocaleString()}
                  >
                    {timeAgo(check.checkedAt)}
                    {check.trigger === "schedule" && " · scheduled"}
                  </td>
                  <td>
                    <StatusBadge status={check.status} />
                  </td>
                  <td>{check.coverage !== null ? <CoverageBar value={check.coverage} /> : "–"}</td>
                  <td className="muted small-text">{formatMs(check.durationMs)}</td>
                  <td className="muted small-text">r{check.revision}</td>
                  <td className="check-message">{check.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SharingSection({
  scraper,
  onChange,
  busy,
}: {
  scraper: ScraperDetail;
  onChange: (visibility: Visibility) => void;
  busy: boolean;
}) {
  const shared = scraper.visibility !== "private";
  const secrets = shared ? secretHeaders(scraper.definition) : [];
  const jsonUrl = sharedDefinitionUrl(scraper.id);
  const pageUrl = `${window.location.origin}/app/scrapers/${scraper.id}`;
  const snippet = `import { run } from "@scrapeloom/core";

const definition = await (await fetch("${jsonUrl}")).json();
const data = await run(definition, { inputs: ${JSON.stringify((scraper.definition as { exampleInputs?: object }).exampleInputs ?? {})} });`;

  return (
    <section className="panel stack">
      <h2>Sharing</h2>
      {scraper.mine ? (
        <div className="segmented equal" role="group" aria-label="Visibility">
          {(Object.keys(VISIBILITY_LABELS) as Visibility[]).map((value) => (
            <button
              key={value}
              type="button"
              className={scraper.visibility === value ? "active" : ""}
              disabled={busy}
              title={VISIBILITY_LABELS[value].hint}
              onClick={() => value !== scraper.visibility && onChange(value)}
            >
              {VISIBILITY_LABELS[value].label}
            </button>
          ))}
        </div>
      ) : (
        <span className="code-pill accent">{VISIBILITY_LABELS[scraper.visibility].label}</span>
      )}
      <p className="muted small-text">{VISIBILITY_LABELS[scraper.visibility].hint}.</p>
      {secrets.length > 0 && (
        <div className="warning-box small-text">
          This shared definition sends <strong>{secrets.join(", ")}</strong>, which anyone who can
          see it can read.
        </div>
      )}
      {shared && (
        <>
          <div className="share-row">
            <span className="muted small-text">Page</span>
            <code className="wrap">{pageUrl}</code>
            <CopyButton text={pageUrl} />
          </div>
          <div className="share-row">
            <span className="muted small-text">JSON</span>
            <a className="wrap mono" href={jsonUrl} target="_blank" rel="noreferrer">
              {jsonUrl}
            </a>
            <CopyButton text={jsonUrl} />
          </div>
          <details>
            <summary className="muted small-text">Use it from code</summary>
            <pre className="snippet">{snippet}</pre>
            <CopyButton text={snippet} label="Copy snippet" />
          </details>
        </>
      )}
    </section>
  );
}

function CheckDialog({
  scraperId,
  checkId,
  onClose,
}: {
  scraperId: string;
  checkId: string;
  onClose: () => void;
}) {
  const check = useQuery({
    queryKey: ["scrapers", "check", scraperId, checkId],
    queryFn: () => getCheck(scraperId, checkId),
  });
  return (
    <Dialog
      title="Health check"
      subtitle={check.data ? new Date(check.data.checkedAt).toLocaleString() : undefined}
      onClose={onClose}
    >
      {check.isPending ? (
        <Empty>Loading…</Empty>
      ) : check.isError ? (
        <ErrorBox error={errorDetails(check.error)} />
      ) : (
        <div className="dialog-scroll">
          <HealthPanel result={check.data.result} />
        </div>
      )}
    </Dialog>
  );
}

function RevisionDialog({
  scraper,
  revision,
  onOpen,
  onRestore,
  onClose,
}: {
  scraper: ScraperDetail;
  revision: number;
  onOpen: (text: string, format: "json" | "yaml") => void;
  onRestore: (text: string, format: "json" | "yaml") => Promise<void>;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: ["scrapers", "revision", scraper.id, revision],
    queryFn: () => getRevision(scraper.id, revision),
  });
  const [restoring, setRestoring] = useState(false);
  const data = query.data;
  return (
    <Dialog
      title={`Revision ${revision}`}
      subtitle={
        data
          ? `${data.message || "No message"} · ${new Date(data.createdAt).toLocaleString()}`
          : undefined
      }
      actions={
        data && (
          <>
            <button type="button" className="small" onClick={() => onOpen(data.text, data.format)}>
              Open in Studio
            </button>
            {scraper.mine && revision !== scraper.revision && (
              <button
                type="button"
                className="small primary"
                disabled={restoring}
                onClick={() => {
                  setRestoring(true);
                  void onRestore(data.text, data.format).finally(() => setRestoring(false));
                }}
              >
                {restoring ? "Restoring…" : "Restore"}
              </button>
            )}
          </>
        )
      }
      onClose={onClose}
    >
      {query.isPending ? (
        <Empty>Loading…</Empty>
      ) : query.isError ? (
        <ErrorBox error={errorDetails(query.error)} />
      ) : (
        <CodeEditor
          className="dialog-editor"
          value={query.data.text}
          language={query.data.format}
          readOnly
          ariaLabel={`Revision ${revision}`}
        />
      )}
    </Dialog>
  );
}
