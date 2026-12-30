import { type FormEvent, useId, useState } from "react";
import type { ScraperDetail } from "../../server/types.ts";
import { errorDetails, isCancellation } from "../api.ts";
import { useJob } from "../lib/useJob.ts";
import { ErrorBox, formatMs } from "./common.tsx";
import { fromValues, InputsForm, type InputsSchema, toValues } from "./InputsForm.tsx";
import { JobStatus } from "./JobStatus.tsx";
import { FieldsPanel, LogPanel, OutputPanel } from "./RunResults.tsx";

const TABS = { output: "Output", fields: "Fields", log: "Log" } as const;

/** Runs a saved scraper with any inputs or page URL. Nothing about the scraper changes. */
export function TryPanel({ scraper }: { scraper: ScraperDetail }) {
  const definition = scraper.definition as {
    inputs?: InputsSchema;
    exampleInputs?: Record<string, unknown>;
    exampleUrl?: string;
  };
  const hasInputs = Object.keys(definition.inputs?.properties ?? {}).length > 0;
  const takesUrl = hasInputs || scraper.urlPatterns.length > 0;
  const examples = toValues(definition.inputs, definition.exampleInputs);

  const [mode, setMode] = useState<"inputs" | "url">(hasInputs || !takesUrl ? "inputs" : "url");
  const [values, setValues] = useState(examples);
  const [url, setUrl] = useState(definition.exampleUrl ?? "");
  const [tab, setTab] = useState<keyof typeof TABS>("output");
  const run = useJob("run");
  const urlId = useId();
  const report = run.data?.report;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    run.mutate({
      text: scraper.text,
      format: scraper.format,
      ...(mode === "url" ? { url: url.trim() } : { inputs: fromValues(definition.inputs, values) }),
      headers: {},
      trace: true,
    });
  };

  return (
    <section className="panel stack">
      <form className="stack" onSubmit={submit}>
        <div className="section-row">
          <h2>Try it</h2>
          {hasInputs && (
            <div className="segmented" role="group" aria-label="Run with">
              <button
                type="button"
                className={mode === "inputs" ? "active" : ""}
                aria-pressed={mode === "inputs"}
                onClick={() => setMode("inputs")}
              >
                Inputs
              </button>
              <button
                type="button"
                className={mode === "url" ? "active" : ""}
                aria-pressed={mode === "url"}
                onClick={() => setMode("url")}
              >
                From URL
              </button>
            </div>
          )}
          <span className="spacer" />
          {takesUrl && (
            <button
              type="button"
              className="ghost small"
              onClick={() => {
                setValues(examples);
                setUrl(definition.exampleUrl ?? "");
              }}
            >
              Reset to example
            </button>
          )}
          <button type="submit" className="primary small" disabled={run.isPending}>
            {run.isPending ? "Running…" : "Run"}
          </button>
        </div>
        {mode === "url" ? (
          <div className="field">
            <label htmlFor={urlId}>Page URL</label>
            <input
              id={urlId}
              type="text"
              inputMode="url"
              spellCheck={false}
              required
              placeholder="https://…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <span className="muted small-text">The scraper's inputs are read from this URL.</span>
          </div>
        ) : hasInputs ? (
          <InputsForm schema={definition.inputs} values={values} onChange={setValues} />
        ) : (
          <p className="muted small-text">
            This scraper takes no inputs, so it always runs the same way.
          </p>
        )}
      </form>

      {run.isPending ? (
        <JobStatus progress={run.progress} running="Running…" onCancel={run.cancel} />
      ) : run.isError && !isCancellation(run.error) ? (
        <ErrorBox error={errorDetails(run.error)} title="Run failed" />
      ) : (
        report && (
          <div className="scraper-try">
            <div className="subtabs" role="group" aria-label="Run results">
              {(Object.keys(TABS) as (keyof typeof TABS)[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={tab === key ? "subtab active" : "subtab"}
                  aria-pressed={tab === key}
                  onClick={() => setTab(key)}
                >
                  {TABS[key]}
                </button>
              ))}
              <span className="muted run-time">{formatMs(report.durationMs)}</span>
            </div>
            {tab === "output" ? (
              <OutputPanel data={report.data} />
            ) : tab === "fields" ? (
              <FieldsPanel
                fields={report.fields}
                trace={report.trace}
                truncated={report.traceTruncated}
              />
            ) : (
              <LogPanel diagnostics={report.diagnostics} requests={report.requests} />
            )}
          </div>
        )
      )}
    </section>
  );
}
