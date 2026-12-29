import type {
  Diagnostic,
  FieldReport,
  RequestRecord,
  ScraperCheckResult,
  TraceEntry,
} from "@scrapeloom/core";
import { useMemo, useState } from "react";
import { CodeEditor } from "./CodeEditor.tsx";
import { CopyButton, CoverageBar, Empty, formatMs, formatNumber, StatusBadge } from "./common.tsx";

export function OutputPanel({
  data,
  onUseAsExample,
}: {
  data: unknown;
  onUseAsExample?: () => void;
}) {
  const text = useMemo(() => JSON.stringify(data, null, 2) ?? "undefined", [data]);
  return (
    <div className="output-panel">
      <div className="panel-actions">
        <span className="muted">{describeOutput(data)}</span>
        <span className="spacer" />
        {onUseAsExample && (
          <button
            type="button"
            className="small"
            onClick={onUseAsExample}
            title="Write this output into the definition's `example` (and the inputs into `exampleInputs`), so tests and health checks compare against it"
          >
            Save as example
          </button>
        )}
        <CopyButton text={text} />
      </div>
      <CodeEditor
        className="result-editor"
        value={text}
        language="json"
        readOnly
        ariaLabel="Output"
      />
    </div>
  );
}

function describeOutput(data: unknown): string {
  if (Array.isArray(data)) return `Array of ${formatNumber(data.length)}`;
  if (data === null) return "null";
  if (typeof data === "object") return `Object with ${formatNumber(Object.keys(data).length)} keys`;
  return typeof data;
}

export function FieldsTable({ fields }: { fields: FieldReport[] }) {
  if (fields.length === 0) return <Empty>No fields were evaluated.</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Field</th>
            <th>Coverage</th>
            <th className="num">Found</th>
            <th className="num">Missing</th>
            <th className="num">Defaulted</th>
            <th className="num">Omitted</th>
            <th className="num">Fallbacks</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f.path}>
              <td>
                <code>{f.path}</code>
              </td>
              <td>
                <CoverageBar value={f.coverage} />
              </td>
              <td className="num">
                {formatNumber(f.found)}/{formatNumber(f.total)}
              </td>
              <td className="num">{f.missing || ""}</td>
              <td className="num">{f.defaulted || ""}</td>
              <td className="num">{f.omitted || ""}</td>
              <td className={f.fallbacks > 0 ? "num warn-text" : "num"}>{f.fallbacks || ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Field coverage, or every extracted value behind it. */
export function FieldsPanel({
  fields,
  trace,
  truncated,
}: {
  fields: FieldReport[];
  trace: TraceEntry[] | undefined;
  truncated?: boolean;
}) {
  const [view, setView] = useState<"coverage" | "trace">("coverage");
  return (
    <div className="stack">
      <div>
        <div className="segmented" role="group" aria-label="Show fields as">
          <button
            type="button"
            className={view === "coverage" ? "active" : ""}
            aria-pressed={view === "coverage"}
            onClick={() => setView("coverage")}
          >
            Coverage
          </button>
          <button
            type="button"
            className={view === "trace" ? "active" : ""}
            aria-pressed={view === "trace"}
            onClick={() => setView("trace")}
            title="Every value each field extracted, in order"
          >
            Trace
          </button>
        </div>
      </div>
      {view === "coverage" ? (
        <FieldsTable fields={fields} />
      ) : (
        <TraceTable trace={trace} truncated={truncated} />
      )}
    </div>
  );
}

/** What happened during the run: diagnostics, then requests. */
export function LogPanel({
  diagnostics,
  requests,
}: {
  diagnostics: Diagnostic[];
  requests: RequestRecord[];
}) {
  return (
    <div className="stack">
      {diagnostics.length > 0 && (
        <section>
          <h3>Diagnostics</h3>
          <DiagnosticsList diagnostics={diagnostics} />
        </section>
      )}
      <section>
        <h3>Requests</h3>
        <RequestsTable requests={requests} />
      </section>
    </div>
  );
}

const TRACE_STATUSES = ["found", "missing", "default", "omitted"] as const;
const MAX_TRACE_ROWS = 1500;

export function TraceTable({
  trace,
  truncated,
}: {
  trace: TraceEntry[] | undefined;
  truncated?: boolean;
}) {
  const [filter, setFilter] = useState("");
  const [statuses, setStatuses] = useState<string[]>([...TRACE_STATUSES]);
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (trace ?? []).filter(
      (t) =>
        statuses.includes(t.status) &&
        (!needle ||
          t.path.toLowerCase().includes(needle) ||
          t.extractor.includes(needle) ||
          t.preview?.toLowerCase().includes(needle)),
    );
  }, [trace, filter, statuses]);

  if (!trace) return <Empty>Tracing was off for this run.</Empty>;
  if (trace.length === 0) {
    return <Empty>No fields were evaluated: the output is the source value itself.</Empty>;
  }
  return (
    <div className="trace">
      <div className="panel-actions">
        <input
          type="search"
          className="search small-search"
          placeholder="Filter by path, extractor or value…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {TRACE_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            className={statuses.includes(s) ? `chip active trace-${s}` : `chip trace-${s}`}
            aria-pressed={statuses.includes(s)}
            onClick={() =>
              setStatuses((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]))
            }
          >
            {s}
            <span className="chip-count">{trace.filter((t) => t.status === s).length}</span>
          </button>
        ))}
        {truncated && <span className="muted">Trace hit its 5000-entry bound.</span>}
      </div>
      <div className="table-wrap">
        <table className="trace-table">
          <thead>
            <tr>
              <th>Path</th>
              <th>Extractor</th>
              <th>Status</th>
              <th className="num">Page</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, MAX_TRACE_ROWS).map((t, i) => (
              <tr key={i}>
                <td>
                  <code>{t.path}</code>
                </td>
                <td>
                  <span className="code-pill">{t.extractor}</span>
                  {t.fallback !== undefined && (
                    <span
                      className="code-pill warn"
                      title="A `first` alternative other than the first produced the value"
                    >
                      fallback #{t.fallback}
                    </span>
                  )}
                </td>
                <td>
                  <span className={`trace-status trace-${t.status}`}>{t.status}</span>
                </td>
                <td className="num" title={t.url}>
                  {t.page}
                </td>
                <td>
                  <code className="preview">{t.preview ?? ""}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > MAX_TRACE_ROWS && (
        <p className="muted">
          Showing the first {formatNumber(MAX_TRACE_ROWS)} of {formatNumber(rows.length)} entries;
          filter to narrow down.
        </p>
      )}
    </div>
  );
}

export function DiagnosticsList({ diagnostics }: { diagnostics: Diagnostic[] }) {
  if (diagnostics.length === 0) return <Empty>No diagnostics.</Empty>;
  return (
    <ul className="diagnostics">
      {diagnostics.map((d, i) => (
        <li key={i} className={`diagnostic diagnostic-${d.level}`}>
          <span className={`code-pill ${d.level === "warning" ? "warn" : ""}`}>{d.code}</span>
          <span>{d.message}</span>
          {(d.path || d.url) && (
            <span className="muted small-text">
              {d.path && <code>{d.path}</code>} {d.url}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function RequestsTable({ requests }: { requests: RequestRecord[] }) {
  if (requests.length === 0) return <Empty>No requests were made.</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Method</th>
            <th>URL</th>
            <th>Status</th>
            <th className="num">Attempts</th>
            <th className="num">Time</th>
          </tr>
        </thead>
        <tbody>
          {requests.map((r, i) => (
            <tr key={i}>
              <td>{r.method}</td>
              <td>
                <code className="wrap">{r.url}</code>
                {r.finalUrl && r.finalUrl !== r.url && (
                  <div className="muted small-text">→ {r.finalUrl}</div>
                )}
                {r.error && <div className="danger-text small-text">{r.error}</div>}
              </td>
              <td>
                {r.status !== undefined && (
                  <span className={`code-pill ${r.status < 400 ? "ok" : "danger"}`}>
                    {r.status}
                  </span>
                )}
              </td>
              <td className="num">{r.attempts}</td>
              <td className="num">{formatMs(r.durationMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HealthPanel({ result }: { result: ScraperCheckResult }) {
  return (
    <div className="health stack">
      <div className="health-head">
        <StatusBadge status={result.status} />
        <span>{result.message}</span>
      </div>
      <div className="muted small-text">
        {result.mode} comparison · {formatMs(result.durationMs)} · checked{" "}
        {new Date(result.checkedAt).toLocaleTimeString()}
        {result.coverage?.overall != null && (
          <> · overall coverage {Math.round(result.coverage.overall * 100)}%</>
        )}
        {result.coverage?.min != null && <> · lowest {Math.round(result.coverage.min * 100)}%</>}
      </div>
      {result.error && (
        <div className="error-box">
          <div className="error-head">
            <span className="code-pill danger">{result.error.code}</span>
            <span className="muted">{result.error.name}</span>
          </div>
          <p>{result.error.message}</p>
        </div>
      )}
      {result.differences.length > 0 && (
        <section>
          <h3>Differences from the example</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Path</th>
                  <th>Kind</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {result.differences.map((d, i) => (
                  <tr key={i}>
                    <td>
                      <code>{d.path || "/"}</code>
                    </td>
                    <td>
                      <span className="code-pill warn">{d.kind}</span>
                    </td>
                    <td>{d.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {result.warnings && result.warnings.length > 0 && (
        <section>
          <h3>Warnings</h3>
          <DiagnosticsList diagnostics={result.warnings} />
        </section>
      )}
      {result.coverage && result.coverage.fields.length > 0 && (
        <section>
          <h3>Coverage</h3>
          <FieldsTable fields={result.coverage.fields} />
        </section>
      )}
      {result.requests && result.requests.length > 0 && (
        <section>
          <h3>Requests</h3>
          <RequestsTable requests={result.requests} />
        </section>
      )}
    </div>
  );
}
