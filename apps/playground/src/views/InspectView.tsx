import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { InspectRequest } from "../../server/types.ts";
import { errorDetails, inspectUrl } from "../api.ts";
import type { OpenInStudio } from "../App.tsx";
import { ErrorBox, formatMs, HeadersEditor, headersRecord, plural } from "../components/common.tsx";
import { Detected, Suggestions } from "../components/InspectReport.tsx";
import { PayloadExplorer } from "../components/PayloadExplorer.tsx";
import { useStoredState } from "../lib/storage.ts";

type Tab = "suggestions" | "detected" | "payloads";

const EXAMPLES = [
  "https://news.ycombinator.com/",
  "https://github.com/andrewkucz/scrapeloom",
  "https://www.npmjs.com/package/@scrapeloom/core",
  "https://en.wikipedia.org/wiki/Web_scraping",
  "https://hnrss.org/frontpage",
];

export function InspectView({
  headers,
  onHeadersChange,
  onOpen,
}: {
  headers: [string, string][];
  onHeadersChange: (rows: [string, string][]) => void;
  onOpen: (open: OpenInStudio) => void;
}) {
  const [input, setInput] = useState("");
  const [showOptions, setShowOptions] = useState(false);
  const [fetchEndpoints, setFetchEndpoints] = useStoredState("playground:fetchEndpoints", true);
  const [limit, setLimit] = useStoredState("playground:limit", 12);
  const [recent, setRecent] = useStoredState<string[]>("playground:recent", []);
  const [tab, setTab] = useState<Tab>("suggestions");

  const inspect = useMutation({
    mutationFn: (request: InspectRequest) => inspectUrl(request),
    onSuccess: (_data, request) => {
      setRecent((prev) => [request.url, ...prev.filter((u) => u !== request.url)].slice(0, 10));
    },
  });

  const run = (url: string) => {
    setInput(url);
    inspect.mutate({ url, headers: headersRecord(headers), fetchEndpoints, limit });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (input.trim()) run(input.trim());
  };

  const data = inspect.data;
  const report = data?.report;
  const activeOptions = headers.length + (fetchEndpoints ? 1 : 0);

  return (
    <div className="inspect">
      <form className="url-form" onSubmit={submit}>
        <input
          type="text"
          inputMode="url"
          placeholder="https://example.com/any/page, feed, API, sitemap…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          autoFocus
          aria-label="URL to inspect"
        />
        <button
          type="button"
          className={activeOptions > 0 ? "toggle active" : "toggle"}
          aria-expanded={showOptions}
          onClick={() => setShowOptions((v) => !v)}
        >
          Options {activeOptions > 0 && <span className="chip-count">{activeOptions}</span>}
        </button>
        <button type="submit" className="primary" disabled={inspect.isPending}>
          {inspect.isPending ? "Inspecting…" : "Inspect"}
        </button>
      </form>

      {showOptions && (
        <section className="options panel">
          <div className="option-grid">
            <label className="check">
              <input
                type="checkbox"
                checked={fetchEndpoints}
                onChange={(e) => setFetchEndpoints(e.target.checked)}
              />
              <span>
                <strong>Fetch endpoints</strong>
                <span className="muted">
                  Also request route-data and linked endpoints (oEmbed, WordPress, ActivityPub,
                  manifest; at most 5) and verify suggestions against them.
                </span>
              </span>
            </label>
            <label className="field">
              <span>Max suggestions</span>
              <input
                type="number"
                min={1}
                max={30}
                value={limit}
                onChange={(e) => setLimit(Math.min(30, Math.max(1, Number(e.target.value) || 1)))}
              />
            </label>
          </div>
          <div className="field">
            <span>
              Request headers <span className="muted">(shared with the Studio)</span>
            </span>
            <HeadersEditor value={headers} onChange={onHeadersChange} />
          </div>
        </section>
      )}

      {inspect.isError && <ErrorBox error={errorDetails(inspect.error)} title="Inspect failed" />}

      {report && data && !inspect.isPending && (
        <>
          <section className="summary panel">
            <div className="summary-main">
              <span className={`code-pill ${report.status < 400 ? "ok" : "danger"}`}>
                {report.status}
              </span>
              <span className="code-pill accent">{report.format}</span>
              <div className="summary-title">
                <strong>{report.title ?? "Untitled"}</strong>
                <a href={report.finalUrl} target="_blank" rel="noreferrer" className="muted">
                  {report.finalUrl}
                </a>
              </div>
            </div>
            <div className="summary-meta muted">
              {report.contentType ?? "no content type"} · {formatMs(data.durationMs)} ·{" "}
              {plural(data.payloads.filter((p) => p.kind === "response").length, "request")}
            </div>
          </section>

          {report.botProtection && (
            <div className="warning-box">
              <strong>Bot protection detected ({report.botProtection.provider}).</strong>{" "}
              {report.botProtection.reason}. Suggestions are based on the block page, not the real
              content. Try different request headers.
            </div>
          )}

          <nav className="subtabs" aria-label="Inspect results">
            {(
              [
                ["suggestions", "Suggestions", report.suggestions.length + data.matches.length],
                ["detected", "Detected", null],
                ["payloads", "Payloads", data.payloads.length],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={tab === key ? "subtab active" : "subtab"}
                onClick={() => setTab(key)}
              >
                {label}
                {count !== null && <span className="chip-count">{count}</span>}
              </button>
            ))}
          </nav>

          {tab === "suggestions" && (
            <Suggestions
              report={report}
              matches={data.matches}
              url={report.finalUrl}
              onOpen={onOpen}
            />
          )}
          {tab === "detected" && <Detected report={report} />}
          {tab === "payloads" && <PayloadExplorer payloads={data.payloads} />}
        </>
      )}

      {!data && !inspect.isPending && !inspect.isError && (
        <div className="intro">
          <h1>See everything ScrapeLoom can extract from a page.</h1>
          <p className="muted">
            <code>inspect()</code> fetches the URL once, detects embedded framework state, JSON-LD,
            microdata, Open Graph, React Server Components, lists, tables, pagination, feeds and
            data endpoints, and proposes definitions that were <em>run against the page</em>, so
            every example is real output.
          </p>
          <div className="example-links">
            {(recent.length > 0 ? recent : EXAMPLES).map((url) => (
              <button key={url} type="button" className="chip" onClick={() => run(url)}>
                {url.replace(/^https?:\/\//, "")}
              </button>
            ))}
            {recent.length > 0 && (
              <button type="button" className="ghost small" onClick={() => setRecent([])}>
                Clear recent
              </button>
            )}
          </div>
        </div>
      )}

      {inspect.isPending && <div className="placeholder">Fetching and inspecting {input}…</div>}
    </div>
  );
}
