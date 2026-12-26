import type { ScraperCheckResult } from "@scrapeloom/core";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import type { CatalogDefinition, SerializedError } from "../../server/types.ts";
import { errorDetails, fetchCatalog, runJob } from "../api.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import { Dialog, Empty, ErrorBox, formatMs, plural, StatusBadge } from "../components/common.tsx";
import { HealthPanel } from "../components/RunResults.tsx";

type CheckState =
  | { state: "pending" }
  | { state: "done"; result: ScraperCheckResult }
  | { state: "error"; error: SerializedError };

/**
 * Live checks hit real sites. The server queues and limits them; a few at a
 * time from here stays under the per-user cap on waiting jobs.
 */
const CONCURRENCY = 3;

/**
 * The reserved host (RFC 2606 `.example`) in a definition's example inputs,
 * if any. Generic definitions document themselves with fixtures on such
 * hosts, so a live check could only report them unreachable.
 */
function placeholderHost(definition: unknown): string | null {
  const inputs = (definition as { exampleInputs?: Record<string, unknown> }).exampleInputs ?? {};
  for (const value of Object.values(inputs)) {
    if (typeof value !== "string") continue;
    try {
      const host = new URL(value.replace(/^webcal:/, "https:")).hostname;
      if (host === "example" || host.endsWith(".example")) return host;
    } catch {
      // Not a URL.
    }
  }
  return null;
}

export function CatalogView({ onOpen }: { onOpen: (open: OpenInStudio) => void }) {
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: ({ signal }) => fetchCatalog(signal),
  });
  const [filter, setFilter] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const [viewing, setViewing] = useState<string | null>(null);
  const runningAll = useRef(false);
  const [checkingAll, setCheckingAll] = useState(false);

  const categories = useMemo(
    () => [...new Set((catalog.data ?? []).map((d) => d.category))].sort(),
    [catalog.data],
  );
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (catalog.data ?? []).filter(
      (d) =>
        (!category || d.category === category) &&
        (!needle ||
          d.name.includes(needle) ||
          d.description.toLowerCase().includes(needle) ||
          d.tags.some((t) => t.includes(needle))),
    );
  }, [catalog.data, filter, category]);

  const checkOne = async (entry: CatalogDefinition) => {
    setChecks((prev) => ({ ...prev, [entry.name]: { state: "pending" } }));
    try {
      const { result } = await runJob("check", {
        text: JSON.stringify(entry.definition),
        format: "json",
        mode: "shape",
        headers: {},
      });
      setChecks((prev) => ({ ...prev, [entry.name]: { state: "done", result } }));
    } catch (error) {
      setChecks((prev) => ({
        ...prev,
        [entry.name]: { state: "error", error: errorDetails(error) },
      }));
    }
  };

  const checkable = useMemo(
    () => visible.filter((entry) => placeholderHost(entry.definition) === null),
    [visible],
  );

  const checkAll = async () => {
    if (runningAll.current) return;
    runningAll.current = true;
    setCheckingAll(true);
    const queue = [...checkable];
    const worker = async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) await checkOne(entry);
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    runningAll.current = false;
    setCheckingAll(false);
  };

  const summary = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of Object.values(checks)) {
      const key = c.state === "done" ? c.result.status : c.state;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [checks]);

  const viewed = viewing ? checks[viewing] : undefined;

  return (
    <div className="catalog">
      <div className="catalog-head">
        <div>
          <h1>Curated definitions</h1>
          <p className="muted">
            <code>@scrapeloom/definitions</code>: plain JSON definitions with inputs, output schemas
            and examples, tested against recorded fixtures. Health checks run them live against
            their <code>exampleInputs</code>; generic definitions whose examples use a reserved{" "}
            <code>.example</code> host are fixture-only: open them in the Studio and run them on a
            real URL.
          </p>
        </div>
        <button
          type="button"
          className="primary"
          disabled={checkingAll || checkable.length === 0}
          onClick={() => void checkAll()}
          title="Live-checks every definition with real example inputs"
        >
          {checkingAll ? "Checking…" : `Check ${plural(checkable.length, "definition")}`}
        </button>
      </div>

      <div className="toolbar">
        <input
          type="search"
          className="search"
          placeholder="Filter by name, description or tag…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter definitions"
        />
        <div className="chips">
          <button
            type="button"
            className={category === null ? "chip active" : "chip"}
            onClick={() => setCategory(null)}
          >
            all
          </button>
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              className={category === c ? "chip active" : "chip"}
              onClick={() => setCategory(category === c ? null : c)}
            >
              {c}
            </button>
          ))}
        </div>
        {Object.keys(summary).length > 0 && (
          <div className="check-summary">
            {Object.entries(summary).map(([status, n]) => (
              <span key={status} className={`status-badge status-${status}`}>
                {n} {status}
              </span>
            ))}
          </div>
        )}
      </div>

      {catalog.isError && (
        <ErrorBox error={errorDetails(catalog.error)} title="Could not load the catalog" />
      )}
      {catalog.isPending && <div className="placeholder">Loading…</div>}
      {catalog.data && visible.length === 0 && <Empty>No definitions match.</Empty>}

      <div className="card-grid">
        {visible.map((entry) => {
          const check = checks[entry.name];
          const placeholder = placeholderHost(entry.definition);
          return (
            <article className="card definition-card" key={entry.name}>
              <header>
                <span className="code-pill">{entry.category}</span>
                <h3>{entry.name}</h3>
                {check?.state === "done" && (
                  <button
                    type="button"
                    className="badge-button"
                    onClick={() => setViewing(entry.name)}
                  >
                    <StatusBadge status={check.result.status} />
                  </button>
                )}
                {check?.state === "pending" && <span className="muted small-text">checking…</span>}
                {check?.state === "error" && (
                  <button
                    type="button"
                    className="badge-button"
                    onClick={() => setViewing(entry.name)}
                  >
                    <span className="status-badge status-invalid">error</span>
                  </button>
                )}
              </header>
              <p className="muted">{entry.description}</p>
              <div className="definition-inputs">
                {entry.inputs.map((input) => (
                  <code
                    key={input.name}
                    title={input.description}
                    className={input.required ? "required-input" : ""}
                  >
                    {input.name}
                    {input.required ? "" : "?"}
                  </code>
                ))}
                {placeholder && (
                  <span
                    className="code-pill"
                    title={`Its example inputs use the reserved host ${placeholder}: it is tested against recorded fixtures, not live.`}
                  >
                    fixture example
                  </span>
                )}
                {entry.requires.map((r) => (
                  <span key={r} className="code-pill warn" title="Optional peer dependency">
                    needs {r}
                  </span>
                ))}
              </div>
              {check?.state === "done" && (
                <p className="small-text check-message">
                  {check.result.message}{" "}
                  <span className="muted">({formatMs(check.result.durationMs)})</span>
                </p>
              )}
              <footer>
                <button
                  type="button"
                  className="primary small"
                  onClick={() => onOpen({ definition: entry.definition })}
                >
                  Open in Studio
                </button>
                <button
                  type="button"
                  className="small"
                  disabled={check?.state === "pending" || placeholder !== null}
                  title={
                    placeholder
                      ? `The example inputs point at ${placeholder}, which does not exist`
                      : undefined
                  }
                  onClick={() => void checkOne(entry)}
                >
                  Health check
                </button>
              </footer>
            </article>
          );
        })}
      </div>

      {viewing && viewed && viewed.state !== "pending" && (
        <Dialog title={viewing} subtitle="Live health check" onClose={() => setViewing(null)}>
          <div className="dialog-scroll">
            {viewed.state === "done" ? (
              <HealthPanel result={viewed.result} />
            ) : (
              <ErrorBox error={viewed.error} />
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
