import { useMemo, useState } from "react";
import type { CheckStatus, ScraperSummary } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import { AiButton, AiCallout } from "../components/Ai.tsx";
import { Empty, ErrorBox, plural, StatusBadge } from "../components/common.tsx";
import { BrowserLibraryImport } from "../components/LibraryDialog.tsx";
import { Link } from "../lib/router.tsx";
import {
  checkAllScrapers,
  checkScraperNow,
  timeAgo,
  useInvalidateScrapers,
  useMyScrapers,
  VISIBILITY_LABELS,
} from "../lib/scrapers.ts";
import { CheckStrip, intervalLabel } from "../components/ScraperBits.tsx";
import { ScraperDetailView } from "./ScraperDetailView.tsx";
import type { StudioDraft } from "./StudioView.tsx";

/** `/app/scrapers` (the dashboard) or `/app/scrapers/<id>` (one scraper). */
export function ScrapersView({
  id,
  onOpenDraft,
  onBuildWithAi,
}: {
  id: string | null;
  onOpenDraft: (draft: StudioDraft) => void;
  onBuildWithAi: () => void;
}) {
  if (id) return <ScraperDetailView id={id} onOpenDraft={onOpenDraft} />;
  return <Dashboard onBuildWithAi={onBuildWithAi} />;
}

const STATUS_ORDER: (CheckStatus | "unchecked")[] = [
  "broken",
  "blocked",
  "unreachable",
  "invalid",
  "degraded",
  "ok",
  "unchecked",
];

function Dashboard({ onBuildWithAi }: { onBuildWithAi: () => void }) {
  const scrapers = useMyScrapers();
  const invalidate = useInvalidateScrapers();
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState<CheckStatus | "unchecked" | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [error, setError] = useState<unknown>(null);

  const counts = useMemo(() => {
    const out: Partial<Record<CheckStatus | "unchecked", number>> = {};
    for (const s of scrapers.data ?? []) {
      const key = s.lastCheck?.status ?? "unchecked";
      out[key] = (out[key] ?? 0) + 1;
    }
    return out;
  }, [scrapers.data]);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (scrapers.data ?? []).filter(
      (s) =>
        (!status || (s.lastCheck?.status ?? "unchecked") === status) &&
        (!needle ||
          s.title.toLowerCase().includes(needle) ||
          s.slug.includes(needle) ||
          (s.sourceHost ?? "").includes(needle) ||
          s.tags.some((t) => t.toLowerCase().includes(needle))),
    );
  }, [scrapers.data, filter, status]);

  const act = async (key: string, action: () => Promise<unknown>) => {
    setBusy((prev) => new Set(prev).add(key));
    setError(null);
    try {
      await action();
      await invalidate();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const checking = (scrapers.data ?? []).filter((s) => s.checking).length;

  return (
    <div className="scrapers">
      <div className="catalog-head">
        <div>
          <h1>Your scrapers</h1>
          <p className="muted">
            Definitions saved to your account. Health checks run each one with its{" "}
            <code>exampleInputs</code> against the live site and compare the output with its{" "}
            <code>example</code>; schedule them to hear about breakage before your users do.
          </p>
        </div>
        <div className="panel-actions">
          <button
            type="button"
            disabled={!scrapers.data?.length || busy.has("all")}
            onClick={() => void act("all", checkAllScrapers)}
            title="Queue a health check of every scraper; they run a few at a time"
          >
            {checking > 0 ? `Checking ${checking}…` : "Check all"}
          </button>
          <Link to="/app/studio" className="button primary">
            New in Studio
          </Link>
          <AiButton
            title="Name a page and what you want from it; AI writes the scraper"
            onClick={onBuildWithAi}
          >
            New with AI
          </AiButton>
        </div>
      </div>

      <BrowserLibraryImport />
      {error !== null && <ErrorBox error={errorDetails(error)} />}

      {scrapers.isError ? (
        <ErrorBox error={errorDetails(scrapers.error)} title="Could not load your scrapers" />
      ) : scrapers.isPending ? (
        <Empty>Loading…</Empty>
      ) : scrapers.data.length === 0 ? (
        <div className="stack">
          <AiCallout
            title="Let AI build your first scraper"
            action={
              <AiButton primary onClick={onBuildWithAi}>
                Build with AI
              </AiButton>
            }
          >
            Name a page and say what you want from it. You get a scraper that already ran and
            returned data.
          </AiCallout>
          <Empty>
            <strong>No saved scrapers yet.</strong> Inspect a page, open a suggestion in the{" "}
            <Link to="/app/studio">Studio</Link>, and use <em>Save…</em> to keep it here. Or{" "}
            <Link to="/app/explore">explore</Link> what others have shared and fork it.
          </Empty>
        </div>
      ) : (
        <>
          <div className="toolbar">
            <input
              type="search"
              className="search"
              placeholder="Filter by name, host or tag…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter scrapers"
            />
            <div className="chips">
              {STATUS_ORDER.filter((key) => counts[key]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={status === key ? "chip active" : "chip"}
                  onClick={() => setStatus(status === key ? null : key)}
                >
                  {key} <span className="chip-count">{counts[key]}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="table-wrap panel flush">
            <table className="scraper-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Scraper</th>
                  <th>Source</th>
                  <th>Recent checks</th>
                  <th>Schedule</th>
                  <th>Last checked</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {visible.map((scraper) => (
                  <ScraperRow
                    key={scraper.id}
                    scraper={scraper}
                    busy={busy.has(scraper.id)}
                    onCheck={() => void act(scraper.id, () => checkScraperNow(scraper.id))}
                  />
                ))}
              </tbody>
            </table>
            {visible.length === 0 && <Empty>No scraper matches the filter.</Empty>}
          </div>
          <p className="muted small-text">
            {plural(scrapers.data.length, "scraper")} · checks run in the background, a few at a
            time, and keep their history.
          </p>
        </>
      )}
    </div>
  );
}

function ScraperRow({
  scraper,
  busy,
  onCheck,
}: {
  scraper: ScraperSummary;
  busy: boolean;
  onCheck: () => void;
}) {
  return (
    <tr>
      <td>
        {scraper.checking ? (
          <span className="status-badge status-pending">{scraper.checking}</span>
        ) : scraper.lastCheck ? (
          <StatusBadge status={scraper.lastCheck.status} />
        ) : (
          <span className="muted small-text">unchecked</span>
        )}
      </td>
      <td>
        <Link to={`/app/scrapers/${scraper.id}`} className="scraper-title">
          {scraper.title}
        </Link>
        <div className="muted small-text">
          <code>{scraper.slug}</code> · r{scraper.revision}
          {scraper.visibility !== "private" && (
            <span className="code-pill accent" title={VISIBILITY_LABELS[scraper.visibility].hint}>
              {scraper.visibility}
            </span>
          )}
        </div>
      </td>
      <td>
        <span className="code-pill">{scraper.sourceType}</span>{" "}
        <span className="muted">{scraper.sourceHost ?? "any URL"}</span>
      </td>
      <td>
        <CheckStrip checks={scraper.recentChecks ?? []} />
      </td>
      <td className="muted small-text">
        {intervalLabel(scraper.schedule.interval)}
        {scraper.schedule.interval !== null && scraper.schedule.nextAt !== null && (
          <div>next {timeAgo(scraper.schedule.nextAt)}</div>
        )}
      </td>
      <td className="muted small-text">
        {scraper.lastCheck ? timeAgo(scraper.lastCheck.at) : "never"}
      </td>
      <td className="row-actions">
        <button
          type="button"
          className="small"
          disabled={busy || !!scraper.checking}
          onClick={onCheck}
        >
          {scraper.checking ? "Checking…" : "Check"}
        </button>
      </td>
    </tr>
  );
}
