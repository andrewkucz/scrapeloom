import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { NetworkCall, NetworkKind, RunResult } from "../../server/types.ts";
import { errorDetails, isCancellation } from "../api.ts";
import { type JobMutation, useJob } from "../lib/useJob.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import {
  CopyButton,
  Dialog,
  Empty,
  ErrorBox,
  formatBytes,
  formatMs,
  formatNumber,
  plural,
} from "./common.tsx";
import { SuggestionCard } from "./SuggestionCard.tsx";
import { JobStatus } from "./JobStatus.tsx";

const KIND_LABELS: Record<NetworkKind, string> = {
  json: "JSON",
  graphql: "GraphQL",
  rsc: "RSC",
  "turbo-stream": "turbo-stream",
  "remix-deferred": "Remix deferred",
  sse: "Event stream",
  ndjson: "NDJSON",
  feed: "Feed",
  xml: "XML",
  ical: "iCalendar",
  csv: "CSV",
};

type Sort = "order" | "size";
type DetailTab = "response" | "request" | "suggestions" | "definition";

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** `/api/products?page=2` for the page's own host, the full URL for others. */
function shortUrl(url: string, pageHost: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host === pageHost ? `${parsed.pathname}${parsed.search}` : parsed.href;
  } catch {
    return url;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export function useElapsedSeconds(running: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    setSeconds(0);
    const started = Date.now();
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(id);
  }, [running]);
  return seconds;
}

export function NetworkPanel({
  capture,
  onCapture,
  scroll,
  onScrollChange,
  blockTrackers,
  onBlockTrackersChange,
  onOpen,
}: {
  capture: JobMutation<"network">;
  onCapture: () => void;
  scroll: boolean;
  onScrollChange: (value: boolean) => void;
  blockTrackers: boolean;
  onBlockTrackersChange: (value: boolean) => void;
  onOpen: (open: OpenInStudio) => void;
}) {
  const elapsed = useElapsedSeconds(capture.isPending);
  const [showScreenshot, setShowScreenshot] = useState(false);
  const [filter, setFilter] = useState("");
  const [kinds, setKinds] = useState<NetworkKind[]>([]);
  const [sameSite, setSameSite] = useState(false);
  const [sort, setSort] = useState<Sort>("order");
  const [selected, setSelected] = useState<string | null>(null);
  const data = capture.data;
  const pageHost = data ? hostOf(data.url) : "";
  const needle = useDeferredValue(filter.trim().toLowerCase());

  const presentKinds = useMemo(
    () => [...new Set((data?.calls ?? []).map((call) => call.kind))],
    [data],
  );
  const visible = useMemo(() => {
    const calls = (data?.calls ?? []).filter(
      (call) =>
        (kinds.length === 0 || kinds.includes(call.kind)) &&
        (!sameSite || hostOf(call.url).endsWith(pageHost.replace(/^www\./, ""))) &&
        (!needle ||
          call.url.toLowerCase().includes(needle) ||
          call.graphql?.operationName?.toLowerCase().includes(needle) ||
          call.text.toLowerCase().includes(needle)),
    );
    return sort === "size" ? [...calls].sort((a, b) => b.bytes - a.bytes) : calls;
  }, [data, kinds, sameSite, pageHost, needle, sort]);

  const current = visible.find((call) => call.id === selected) ?? visible[0];

  return (
    <div className="stack">
      <section className="panel network-head">
        <div className="network-controls">
          <button
            type="button"
            className="primary"
            onClick={onCapture}
            disabled={capture.isPending}
          >
            {capture.isPending
              ? `Capturing… ${elapsed}s`
              : data || capture.isError
                ? "Capture again"
                : "Capture in a browser"}
          </button>
          <label className="check inline">
            <input
              type="checkbox"
              checked={scroll}
              onChange={(e) => onScrollChange(e.target.checked)}
            />
            <span>Scroll to load more</span>
          </label>
          <label className="check inline">
            <input
              type="checkbox"
              checked={blockTrackers}
              onChange={(e) => onBlockTrackersChange(e.target.checked)}
            />
            <span>Block ads &amp; trackers</span>
          </label>
          <span className="spacer" />
          {data && !capture.isPending && (
            <span className="muted small-text">
              {plural(data.calls.length, "data response")} of{" "}
              {plural(data.totalRequests, "request")} · {formatMs(data.durationMs)}
              {!data.reachedIdle && " (never idle)"}
              {data.blocked > 0 && ` · ${formatNumber(data.blocked)} blocked`}
              {data.dropped > 0 && ` · ${formatNumber(data.dropped)} past the limit`}
            </span>
          )}
          {data?.screenshot && !capture.isPending && (
            <button type="button" className="small" onClick={() => setShowScreenshot(true)}>
              Screenshot
            </button>
          )}
        </div>
        {!data && !capture.isPending && !capture.isError && (
          <p className="muted">
            Loads the page in headless Chromium (Playwright), waits for the network to go quiet, and
            records every data response it received: fetch/XHR JSON, GraphQL operations, React
            Server Components, turbo-stream, event streams, and feeds. ScrapeLoom decodes each one,
            turns it into a definition that repeats the request (method, body and headers), and runs{" "}
            <code>inspect()</code> on it, so you can find the API behind a page and scrape it
            without a browser.
          </p>
        )}
      </section>

      {capture.isError && !isCancellation(capture.error) && (
        <ErrorBox error={errorDetails(capture.error)} title="Network capture failed" />
      )}
      {capture.isPending && (
        <div className="placeholder">
          <JobStatus
            progress={capture.progress}
            running="Loading the page in a browser and recording its requests…"
            onCancel={capture.cancel}
          />
        </div>
      )}

      {data && !capture.isPending && (
        <>
          <div className="toolbar">
            <input
              type="search"
              className="search"
              placeholder="Filter by URL, operation, or anything in a response…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter captured responses"
            />
            <div className="chips">
              {presentKinds.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={kinds.includes(kind) ? "chip active" : "chip"}
                  onClick={() =>
                    setKinds((prev) =>
                      prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind],
                    )
                  }
                >
                  {KIND_LABELS[kind]}
                </button>
              ))}
              <button
                type="button"
                className={sameSite ? "chip active" : "chip"}
                onClick={() => setSameSite((v) => !v)}
                title={`Only ${pageHost} and its subdomains`}
              >
                same site
              </button>
            </div>
            <label className="field inline">
              <span>Sort</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                <option value="order">Request order</option>
                <option value="size">Largest first</option>
              </select>
            </label>
          </div>

          {data.calls.length === 0 ? (
            <Empty>
              The page made no data requests that were captured. Its data may be in the HTML: see
              Suggestions and Detected.
            </Empty>
          ) : visible.length === 0 ? (
            <Empty>No responses match.</Empty>
          ) : (
            <div className="network">
              <ul className="network-list">
                {visible.map((call) => (
                  <li key={call.id}>
                    <button
                      type="button"
                      className={call === current ? "network-row active" : "network-row"}
                      onClick={() => setSelected(call.id)}
                    >
                      <span className="network-row-head">
                        <span className="code-pill">{call.method}</span>
                        <span className={`code-pill ${call.status < 400 ? "ok" : "danger"}`}>
                          {call.status}
                        </span>
                        <span className="code-pill accent">{KIND_LABELS[call.kind]}</span>
                        <span className="muted small-text network-size">
                          {formatBytes(call.bytes)}
                        </span>
                      </span>
                      <span className="network-url">
                        {call.graphql?.operationName ? (
                          <>
                            <strong>{call.graphql.operationName}</strong>{" "}
                            <span className="muted">{shortUrl(call.url, pageHost)}</span>
                          </>
                        ) : (
                          shortUrl(call.url, pageHost)
                        )}
                      </span>
                      {call.summary && (
                        <span className="muted small-text">
                          {call.summary}
                          {call.suggestions.length > 0 &&
                            ` · ${plural(call.suggestions.length, "suggestion")}`}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {current && (
                <CallDetail key={current.id} call={current} search={needle} onOpen={onOpen} />
              )}
            </div>
          )}
        </>
      )}

      {showScreenshot && data?.screenshot && (
        <Dialog
          title="Screenshot"
          subtitle={`${data.url}, once the capture finished`}
          onClose={() => setShowScreenshot(false)}
        >
          <div className="dialog-scroll screenshot">
            <img src={data.screenshot.src} alt={`Screenshot of ${data.url}`} />
          </div>
        </Dialog>
      )}
    </div>
  );
}

function CallDetail({
  call,
  search,
  onOpen,
}: {
  call: NetworkCall;
  search: string;
  onOpen: (open: OpenInStudio) => void;
}) {
  const [tab, setTab] = useState<DetailTab>("response");
  const definitionText = json(call.definition);
  const replay = useJob("run");

  return (
    <section className="panel network-detail">
      <header className="network-detail-head">
        <div>
          <code className="wrap">
            {call.method} {call.url}
          </code>
          <div className="muted small-text">
            {call.status} {call.statusText} · {call.contentType || "no content type"} ·{" "}
            {call.resourceType}
            {call.durationMs !== null && ` · ${formatMs(call.durationMs)}`}
          </div>
        </div>
        <div className="panel-actions">
          <button
            type="button"
            className="primary small"
            onClick={() => onOpen({ definition: call.definition })}
          >
            Open in Studio
          </button>
          <button
            type="button"
            className="small"
            disabled={replay.isPending}
            onClick={() =>
              replay.mutate({ text: definitionText, format: "json", headers: {}, trace: false })
            }
            title="Runs the definition with a plain fetch: does the API answer without a browser?"
          >
            {replay.isPending ? "Replaying…" : "Replay without a browser"}
          </button>
          <CopyButton text={definitionText} label="Copy definition" />
        </div>
      </header>

      {call.withheld.length > 0 && (
        <div className="warning-box small-text">
          The browser also sent <strong>{call.withheld.join(", ")}</strong>. The definition leaves
          credentials and session headers out; if a replay fails, add them as request headers.
        </div>
      )}
      {replay.isError && <ErrorBox error={errorDetails(replay.error)} title="Replay failed" />}
      {replay.data && <ReplayOutcome result={replay.data} />}

      <nav className="subtabs" aria-label="Captured response">
        {(
          [
            ["response", "Response", null],
            ["request", "Request", null],
            ["suggestions", "Suggestions", call.suggestions.length],
            ["definition", "Definition", null],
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

      {tab === "response" && (
        <CodeEditor
          className="network-editor"
          value={call.text}
          language={call.language}
          readOnly
          {...(search ? { search } : {})}
        />
      )}
      {tab === "request" && <RequestDetails call={call} />}
      {tab === "suggestions" &&
        (call.suggestions.length === 0 ? (
          <Empty>
            No suggestions: <code>inspect()</code> found nothing more specific than the whole
            response.
          </Empty>
        ) : (
          <div className="card-grid">
            {call.suggestions.map((suggestion, i) => (
              <SuggestionCard
                key={i}
                suggestion={suggestion}
                inspected="captured"
                onOpen={onOpen}
              />
            ))}
          </div>
        ))}
      {tab === "definition" && (
        <CodeEditor className="network-editor" value={definitionText} language="json" readOnly />
      )}
    </section>
  );
}

function ReplayOutcome({ result }: { result: RunResult }) {
  const request = result.report.requests[0];
  const data = result.report.data;
  const items = Array.isArray(data) ? plural(data.length, "item") : null;
  return (
    <div className="replay-ok small-text">
      <strong className="ok-text">Replays without a browser.</strong>{" "}
      {request?.status !== undefined && `HTTP ${request.status} · `}
      {formatMs(result.report.durationMs)}
      {items && ` · ${items}`}. The definition works with a plain fetch.
    </div>
  );
}

function RequestDetails({ call }: { call: NetworkCall }) {
  return (
    <div className="stack">
      {call.graphql && (
        <p className="small-text">
          GraphQL {call.graphql.persisted ? "persisted query" : "operation"}
          {call.graphql.operationName && (
            <>
              {" "}
              <code>{call.graphql.operationName}</code>
            </>
          )}
          : the definition uses a <code>graphql</code> source with its query and variables.
        </p>
      )}
      {call.postData && (
        <div>
          <h3 className="section-title">Request body</h3>
          <pre className="example-preview">{prettyBody(call.postData)}</pre>
        </div>
      )}
      <HeaderTable title="Request headers" headers={call.requestHeaders} />
      <HeaderTable title="Response headers" headers={call.responseHeaders} />
    </div>
  );
}

function prettyBody(body: string): string {
  try {
    return json(JSON.parse(body));
  } catch {
    return body;
  }
}

function HeaderTable({ title, headers }: { title: string; headers: Record<string, string> }) {
  const rows = Object.entries(headers).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div>
      <h3 className="section-title">{title}</h3>
      <div className="table-wrap">
        <table className="header-table">
          <tbody>
            {rows.map(([name, value]) => (
              <tr key={name}>
                <th>{name}</th>
                <td>
                  <code className="wrap">{value}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
