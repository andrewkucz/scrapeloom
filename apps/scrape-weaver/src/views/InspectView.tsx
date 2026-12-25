import { useMutation } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";
import type {
  InspectRequest,
  NetworkRequest,
  NetworkResult,
  Payload,
  RequestSpec,
} from "../../server/types.ts";
import { captureNetwork, errorDetails, inspectUrl } from "../api.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import { ErrorBox, formatMs, HeadersEditor, headersRecord, plural } from "../components/common.tsx";
import { Detected, Suggestions } from "../components/InspectReport.tsx";
import { NetworkPanel } from "../components/NetworkPanel.tsx";
import { PayloadExplorer } from "../components/PayloadExplorer.tsx";
import { useStoredState } from "../lib/storage.ts";

type Tab = "suggestions" | "detected" | "network" | "payloads";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const BODYLESS = new Set(["GET", "HEAD"]);
const CONTENT_TYPES = [
  ["", "Auto (JSON when it parses)"],
  ["application/json", "application/json"],
  ["application/x-www-form-urlencoded", "application/x-www-form-urlencoded"],
  ["text/plain", "text/plain"],
  ["application/xml", "application/xml"],
] as const;

function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

/** Captured responses and the rendered DOM, for the payload search. */
function networkPayloads(result: NetworkResult | undefined): Payload[] {
  if (!result) return [];
  const payloads: Payload[] = result.calls.map((call) => ({
    id: call.id,
    kind: "network",
    label: `${call.method} ${call.status} · ${call.graphql?.operationName ?? call.kind}`,
    detail: call.url,
    language: call.language,
    text: call.text,
    lines: lineCount(call.text),
  }));
  if (result.rendered) {
    payloads.push({
      id: "rendered-0",
      kind: "rendered",
      label: "Rendered DOM",
      detail: result.rendered.truncated ? "after scripts ran (truncated)" : "after scripts ran",
      language: "html",
      text: result.rendered.html,
      lines: lineCount(result.rendered.html),
    });
  }
  return payloads;
}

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
  const [method, setMethod] = useStoredState("playground:method", "GET");
  const [body, setBody] = useStoredState("playground:body", "");
  const [contentType, setContentType] = useStoredState("playground:contentType", "");
  const [autoCapture, setAutoCapture] = useStoredState("playground:autoCapture", false);
  const [scroll, setScroll] = useStoredState("playground:scroll", true);
  const [blockTrackers, setBlockTrackers] = useStoredState("playground:blockTrackers", true);
  const [tab, setTab] = useState<Tab>("suggestions");
  const [last, setLast] = useState<InspectRequest | null>(null);

  const inspect = useMutation({
    mutationFn: (request: InspectRequest) => inspectUrl(request),
    onSuccess: (_data, request) => {
      setRecent((prev) => [request.url, ...prev.filter((u) => u !== request.url)].slice(0, 10));
    },
  });
  const capture = useMutation({
    mutationFn: (request: NetworkRequest) => captureNetwork(request),
  });

  const hasBody = !BODYLESS.has(method);
  const requestSpec: RequestSpec | undefined =
    method === "GET"
      ? undefined
      : {
          method,
          ...(hasBody && body ? { body } : {}),
          ...(hasBody && body && contentType ? { contentType } : {}),
        };

  const startCapture = (request: InspectRequest) =>
    capture.mutate({ ...request, scroll, blockTrackers });

  const run = (url: string) => {
    setInput(url);
    const request: InspectRequest = {
      url,
      headers: headersRecord(headers),
      ...(requestSpec ? { request: requestSpec } : {}),
      fetchEndpoints,
      limit,
    };
    setLast(request);
    capture.reset();
    inspect.mutate(request);
    if (autoCapture) startCapture(request);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (input.trim()) run(input.trim());
  };

  const data = inspect.data;
  const report = data?.report;
  const activeOptions =
    headers.length + (fetchEndpoints ? 1 : 0) + (autoCapture ? 1 : 0) + (hasBody && body ? 1 : 0);
  const payloads = useMemo(
    () => [...(data?.payloads ?? []), ...networkPayloads(capture.data)],
    [data, capture.data],
  );

  return (
    <div className="inspect">
      <form className="url-form" onSubmit={submit}>
        <select
          className="method-select"
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          aria-label="Request method"
        >
          {METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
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

      {hasBody && (
        <section className="options panel request-body">
          <div className="row">
            <strong>{method} body</strong>
            <select
              value={contentType}
              onChange={(e) => setContentType(e.target.value)}
              aria-label="Body content type"
            >
              {CONTENT_TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <span className="muted small-text">
              JSON and form bodies become structured <code>request.body</code> in suggestions.
            </span>
          </div>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={'{ "query": "lamps", "page": 1 }'}
            spellCheck={false}
            aria-label="Request body"
          />
        </section>
      )}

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
            <label className="check">
              <input
                type="checkbox"
                checked={autoCapture}
                onChange={(e) => setAutoCapture(e.target.checked)}
              />
              <span>
                <strong>Capture network in a browser</strong>
                <span className="muted">
                  Also load the page in headless Chromium and record the API calls it makes (the
                  Network tab). Takes a few seconds more.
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
                ["network", "Network", capture.data ? capture.data.calls.length : null],
                ["payloads", "Payloads", payloads.length],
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
          {tab === "network" && (
            <NetworkPanel
              capture={capture}
              onCapture={() => last && startCapture(last)}
              scroll={scroll}
              onScrollChange={setScroll}
              blockTrackers={blockTrackers}
              onBlockTrackersChange={setBlockTrackers}
              onOpen={onOpen}
            />
          )}
          {tab === "payloads" && <PayloadExplorer payloads={payloads} />}
        </>
      )}

      {!data && !inspect.isPending && !inspect.isError && (
        <div className="intro">
          <h1>See everything ScrapeLoom can extract from a page.</h1>
          <p className="muted">
            <code>inspect()</code> fetches the URL once, detects embedded framework state, JSON-LD,
            microdata, Open Graph, React Server Components, lists, tables, pagination, feeds and
            data endpoints, and proposes definitions that were <em>run against the page</em>, so
            every example is real output. The Network tab loads the page in a browser to find the
            API calls behind it.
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

      {inspect.isPending && (
        <div className="placeholder">
          {method === "GET" ? "Fetching" : `Sending ${method} to`} and inspecting {input}…
        </div>
      )}
    </div>
  );
}
