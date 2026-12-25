import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { DefinitionFormat } from "../../server/types.ts";
import { checkDefinition, errorDetails, runDefinition, validateDefinition } from "../api.ts";
import { CodeEditor, type EditorIssue } from "../components/CodeEditor.tsx";
import {
  CopyButton,
  Dialog,
  Empty,
  ErrorBox,
  formatMs,
  HeadersEditor,
  headersRecord,
  plural,
  StatusBadge,
} from "../components/common.tsx";
import {
  fromValues,
  InputsForm,
  toValues,
  type InputsSchema,
  type InputValues,
} from "../components/InputsForm.tsx";
import {
  DiagnosticsList,
  FieldsTable,
  HealthPanel,
  OutputPanel,
  RequestsTable,
  TraceTable,
} from "../components/RunResults.tsx";
import {
  convert,
  EMPTY_DEFINITION,
  parameterizeUrl,
  parseLoose,
  setProperty,
  toText,
} from "../lib/definitionText.ts";
import { useStoredState } from "../lib/storage.ts";
import { useDebounced } from "../lib/useDebounced.ts";

export interface StudioDraft {
  text: string;
  format: DefinitionFormat;
}

/** Inputs handed over by another view, applied once per `nonce`. */
export interface StudioPreset {
  url?: string;
  inputs?: Record<string, unknown>;
  nonce: number;
}

interface SavedDefinition {
  name: string;
  text: string;
  format: DefinitionFormat;
  savedAt: string;
}

type ResultTab = "output" | "fields" | "trace" | "diagnostics" | "requests" | "health";
type InputMode = "inputs" | "url";

interface LooseDefinition {
  name?: string;
  description?: string;
  inputs?: InputsSchema;
  exampleInputs?: Record<string, unknown>;
  exampleUrl?: string;
  source?: { url?: unknown };
}

export function StudioView({
  draft,
  onDraftChange,
  preset,
  headers,
  onHeadersChange,
}: {
  draft: StudioDraft;
  onDraftChange: (draft: StudioDraft) => void;
  preset: StudioPreset | null;
  headers: [string, string][];
  onHeadersChange: (rows: [string, string][]) => void;
}) {
  const { text, format } = draft;
  const setText = (next: string) => onDraftChange({ text: next, format });

  // --- Parsing and validation -------------------------------------------------
  const loose = useMemo(() => {
    const value = parseLoose(text, format);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as LooseDefinition)
      : undefined;
  }, [text, format]);
  // Keep the last definition that parsed, so the inputs form doesn't flicker while typing.
  const [lastGood, setLastGood] = useState<LooseDefinition | undefined>(loose);
  useEffect(() => {
    if (loose) setLastGood(loose);
  }, [loose]);
  const definition = loose ?? lastGood;

  const debounced = useDebounced(draft, 350);
  const validation = useQuery({
    queryKey: ["validate", debounced],
    queryFn: ({ signal }) => validateDefinition(debounced, signal),
    placeholderData: (previous) => previous,
  });
  const issues: EditorIssue[] = useMemo(
    () =>
      (validation.data?.issues ?? []).map((issue) => ({
        message: issue.pointer ? `${issue.pointer}: ${issue.message}` : issue.message,
        line: issue.line,
        column: issue.column,
      })),
    [validation.data],
  );
  const stale = debounced !== draft || validation.isFetching;

  // --- Inputs -----------------------------------------------------------------
  const [mode, setMode] = useState<InputMode>("inputs");
  const [values, setValues] = useState<InputValues>(() =>
    toValues(definition?.inputs, definition?.exampleInputs),
  );
  const [url, setUrl] = useState(definition?.exampleUrl ?? "");
  const name = definition?.name;

  // A different definition: start from its examples, or from what another view handed over.
  const [appliedPreset, setAppliedPreset] = useState(preset?.nonce);
  useEffect(() => {
    if (preset && preset.nonce !== appliedPreset) {
      setAppliedPreset(preset.nonce);
      setValues(toValues(definition?.inputs, preset.inputs ?? definition?.exampleInputs));
      setUrl(preset.url ?? definition?.exampleUrl ?? "");
      setMode(preset.inputs || !preset.url ? "inputs" : "url");
      return;
    }
    setValues(toValues(definition?.inputs, definition?.exampleInputs));
    setUrl(definition?.exampleUrl ?? "");
  }, [name, preset?.nonce]);

  const fillExamples = () => {
    setValues(toValues(definition?.inputs, definition?.exampleInputs));
    setUrl(definition?.exampleUrl ?? "");
  };

  // --- Run and check ----------------------------------------------------------
  const [trace, setTrace] = useStoredState("playground:trace", true);
  const [checkMode, setCheckMode] = useStoredState<"shape" | "subset" | "exact">(
    "playground:checkMode",
    "shape",
  );
  const [minCoverage, setMinCoverage] = useStoredState<string>("playground:minCoverage", "");
  const [showHeaders, setShowHeaders] = useState(false);
  const [tab, setTab] = useState<ResultTab>("output");

  const run = useMutation({
    mutationFn: () =>
      runDefinition({
        text,
        format,
        ...(mode === "url" ? { url } : { inputs: fromValues(definition?.inputs, values) }),
        headers: headersRecord(headers),
        trace,
      }),
    onSuccess: () => setTab((t) => (t === "health" ? "output" : t)),
  });
  const check = useMutation({
    mutationFn: () =>
      checkDefinition({
        text,
        format,
        mode: checkMode,
        ...(minCoverage !== "" ? { minCoverage: Number(minCoverage) } : {}),
        headers: headersRecord(headers),
      }),
    onSuccess: () => setTab("health"),
  });

  const saveAsExample = () => {
    const data = run.data?.report.data;
    let next = setProperty(text, format, "example", data ?? null);
    if (next === undefined) return;
    next =
      mode === "url"
        ? setProperty(next, format, "exampleUrl", url)
        : setProperty(next, format, "exampleInputs", fromValues(definition?.inputs, values));
    if (next !== undefined) setText(next);
  };

  // --- Format and library -----------------------------------------------------
  const switchFormat = (to: DefinitionFormat) => {
    const converted = convert(text, format, to);
    if (converted !== undefined) onDraftChange({ text: converted, format: to });
  };
  const [library, setLibrary] = useStoredState<SavedDefinition[]>("playground:library", []);
  const [showLibrary, setShowLibrary] = useState(false);
  const saveToLibrary = () => {
    const key = name ?? "untitled";
    setLibrary((prev) => [
      { name: key, text, format, savedAt: new Date().toISOString() },
      ...prev.filter((d) => d.name !== key),
    ]);
  };
  const savedVersion = library.find((d) => d.name === (name ?? "untitled"));
  const unsaved = !savedVersion || savedVersion.text !== text;

  const parameterized = useMemo(() => parameterizeUrl(text, format), [text, format]);

  const report = run.data?.report;
  const warnings = report?.diagnostics.filter((d) => d.level === "warning").length ?? 0;

  const resultTabs: [ResultTab, string, number | null][] = [
    ["output", "Output", null],
    ["fields", "Fields", report?.fields.length ?? null],
    ["trace", "Trace", report?.trace?.length ?? null],
    ["diagnostics", "Diagnostics", report?.diagnostics.length ?? null],
    ["requests", "Requests", report?.requests.length ?? null],
    ["health", "Health", null],
  ];

  return (
    <div className="studio">
      <section className="studio-editor panel">
        <div className="editor-toolbar">
          <div className="segmented" role="group" aria-label="Definition format">
            {(["json", "yaml"] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={format === f ? "active" : ""}
                disabled={format !== f && loose === undefined}
                title={
                  format !== f && loose === undefined
                    ? "Fix the syntax first"
                    : `Edit as ${f.toUpperCase()}`
                }
                onClick={() => switchFormat(f)}
              >
                {f.toUpperCase()}
              </button>
            ))}
          </div>
          <span className="definition-name">
            <code>{name ?? "untitled"}</code>
            {unsaved && (
              <span className="muted" title="Not saved to the library">
                {" "}
                •
              </span>
            )}
          </span>
          <span className="spacer" />
          {parameterized !== undefined && (
            <button
              type="button"
              className="small"
              title="Replace the literal source URL with a {+url} template and a url input, so the definition works for any page like this one"
              onClick={() => {
                const literal = definition?.source?.url;
                setText(parameterized);
                if (typeof literal === "string") setValues((v) => ({ ...v, url: literal }));
                setMode("inputs");
              }}
            >
              Make URL an input
            </button>
          )}
          <button type="button" className="small" onClick={saveToLibrary}>
            Save
          </button>
          <button type="button" className="small" onClick={() => setShowLibrary(true)}>
            Library {library.length > 0 && <span className="chip-count">{library.length}</span>}
          </button>
          <button
            type="button"
            className="small"
            onClick={() => onDraftChange({ text: toText(EMPTY_DEFINITION, format), format })}
          >
            New
          </button>
          <CopyButton text={text} />
        </div>
        <CodeEditor
          className="definition-editor"
          value={text}
          language={format}
          onChange={setText}
          issues={issues}
          ariaLabel="Definition"
        />
        <div className={`validation-bar ${issues.length > 0 ? "has-issues" : ""}`}>
          {validation.isError ? (
            <span className="danger-text">
              Validation unavailable: {errorDetails(validation.error).message}
            </span>
          ) : issues.length > 0 ? (
            <span className="danger-text">
              {plural(issues.length, "issue")}: {issues[0]!.message}
              {issues[0]!.line !== undefined && ` (line ${issues[0]!.line})`}
            </span>
          ) : validation.data ? (
            <span className="ok-text">✓ Valid definition</span>
          ) : (
            <span className="muted">Validating…</span>
          )}
          {stale && <span className="muted"> · checking…</span>}
          <span className="spacer" />
          <a
            className="muted"
            href="https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md"
            target="_blank"
            rel="noreferrer"
          >
            Definition reference ↗
          </a>
        </div>
      </section>

      <section className="studio-side">
        <div className="panel run-panel">
          <div className="run-head">
            <div className="segmented" role="group" aria-label="Run with">
              <button
                type="button"
                className={mode === "inputs" ? "active" : ""}
                onClick={() => setMode("inputs")}
              >
                Inputs
              </button>
              <button
                type="button"
                className={mode === "url" ? "active" : ""}
                onClick={() => setMode("url")}
                title="Turn a page URL into inputs via the definition's urlPattern, url input, or source URL template"
              >
                From URL
              </button>
            </div>
            <span className="spacer" />
            <button type="button" className="ghost small" onClick={fillExamples}>
              Use example inputs
            </button>
          </div>

          {mode === "inputs" ? (
            <InputsForm schema={definition?.inputs} values={values} onChange={setValues} />
          ) : (
            <div className="field">
              <label htmlFor="run-url">Page URL</label>
              <input
                id="run-url"
                type="text"
                inputMode="url"
                spellCheck={false}
                placeholder="https://…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <span className="muted small-text">
                Matched against <code>urlPattern</code>, then a <code>url</code> input, then the
                source URL template.
              </span>
            </div>
          )}

          <div className="run-options">
            <label className="check inline">
              <input type="checkbox" checked={trace} onChange={(e) => setTrace(e.target.checked)} />
              Trace fields
            </label>
            <button type="button" className="ghost small" onClick={() => setShowHeaders((v) => !v)}>
              Headers {headers.length > 0 && <span className="chip-count">{headers.length}</span>}{" "}
              {showHeaders ? "▴" : "▾"}
            </button>
          </div>
          {showHeaders && <HeadersEditor value={headers} onChange={onHeadersChange} />}

          <div className="run-actions">
            <button
              type="button"
              className="primary"
              disabled={run.isPending}
              onClick={() => run.mutate()}
              title="runWithReport(): output plus coverage, trace, diagnostics and the request log"
            >
              {run.isPending ? "Running…" : "▶ Run"}
            </button>
            <div className="check-group">
              <button
                type="button"
                disabled={check.isPending}
                onClick={() => check.mutate()}
                title="checkScraper(): run with the definition's example inputs and compare against its example"
              >
                {check.isPending ? "Checking…" : "Health check"}
              </button>
              <select
                value={checkMode}
                onChange={(e) => setCheckMode(e.target.value as typeof checkMode)}
                aria-label="Comparison mode"
              >
                <option value="shape">shape</option>
                <option value="subset">subset</option>
                <option value="exact">exact</option>
              </select>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                placeholder="min cov."
                value={minCoverage}
                onChange={(e) => setMinCoverage(e.target.value)}
                aria-label="Minimum coverage"
                title="Minimum field coverage (0–1); below it the check is degraded"
              />
            </div>
          </div>
        </div>

        <div className="panel results">
          <nav className="subtabs" aria-label="Run results">
            {resultTabs.map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={tab === key ? "subtab active" : "subtab"}
                onClick={() => setTab(key)}
              >
                {label}
                {count !== null && count > 0 && (
                  <span
                    className={
                      key === "diagnostics" && warnings > 0 ? "chip-count warn" : "chip-count"
                    }
                  >
                    {count}
                  </span>
                )}
                {key === "health" && check.data && (
                  <StatusBadge status={check.data.result.status} />
                )}
              </button>
            ))}
            {report && <span className="muted run-time">{formatMs(report.durationMs)}</span>}
          </nav>

          <div className="results-body">
            {tab === "health" ? (
              check.isError ? (
                <ErrorBox error={errorDetails(check.error)} title="Check failed" />
              ) : check.data ? (
                <HealthPanel result={check.data.result} />
              ) : (
                <Empty>
                  <strong>Health check</strong> runs the definition with its{" "}
                  <code>exampleInputs</code> (or <code>exampleUrl</code>) against the live site and
                  compares the output with its <code>example</code>, reporting <code>ok</code>,{" "}
                  <code>degraded</code>, <code>broken</code>, <code>blocked</code>,{" "}
                  <code>unreachable</code> or <code>invalid</code>.
                </Empty>
              )
            ) : run.isError ? (
              <ErrorBox error={errorDetails(run.error)} title="Run failed" />
            ) : !report ? (
              <Empty>
                {run.isPending
                  ? "Running…"
                  : "Run the definition to see its output, field coverage and a trace of every field."}
              </Empty>
            ) : tab === "output" ? (
              <OutputPanel data={report.data} onUseAsExample={saveAsExample} />
            ) : tab === "fields" ? (
              <FieldsTable fields={report.fields} />
            ) : tab === "trace" ? (
              <TraceTable trace={report.trace} truncated={report.traceTruncated} />
            ) : tab === "diagnostics" ? (
              <DiagnosticsList diagnostics={report.diagnostics} />
            ) : (
              <RequestsTable requests={report.requests} />
            )}
          </div>
        </div>
      </section>

      {showLibrary && (
        <Dialog
          title="Library"
          subtitle="Definitions saved in this browser"
          onClose={() => setShowLibrary(false)}
        >
          {library.length === 0 ? (
            <Empty>Nothing saved yet. Use Save to keep the current definition here.</Empty>
          ) : (
            <ul className="library">
              {library.map((saved) => (
                <li key={saved.name}>
                  <button
                    type="button"
                    className="library-open"
                    onClick={() => {
                      onDraftChange({ text: saved.text, format: saved.format });
                      setShowLibrary(false);
                    }}
                  >
                    <code>{saved.name}</code>
                    <span className="code-pill">{saved.format}</span>
                    <span className="muted small-text">
                      {new Date(saved.savedAt).toLocaleString()}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ghost small"
                    aria-label={`Delete ${saved.name}`}
                    onClick={() => setLibrary((prev) => prev.filter((d) => d.name !== saved.name))}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
    </div>
  );
}
