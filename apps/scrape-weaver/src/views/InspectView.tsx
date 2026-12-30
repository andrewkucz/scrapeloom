import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { InspectRequest, NetworkResult, Payload, RequestSpec } from "../../server/types.ts";
import { errorDetails, isCancellation } from "../api.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import type { StudioDraft } from "./StudioView.tsx";
import { AiButton, AiIcon, AiUsage } from "../components/Ai.tsx";
import { AiPanel } from "../components/AiPanel.tsx";
import { ErrorBox, formatMs, HeadersEditor, headersRecord, plural } from "../components/common.tsx";
import { Detected, Suggestions } from "../components/InspectReport.tsx";
import { JobStatus } from "../components/JobStatus.tsx";
import { NetworkPanel } from "../components/NetworkPanel.tsx";
import { PreviewPanel, VerdictAlert } from "../components/PreviewPanel.tsx";
import { PayloadExplorer } from "../components/PayloadExplorer.tsx";
import { load, useStoredState } from "../lib/storage.ts";
import { AI_STATUS_KEY, useAi } from "../lib/ai.ts";
import { useJob } from "../lib/useJob.ts";

type Tab = "suggestions" | "ai" | "preview" | "detected" | "network" | "payloads";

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

/** Prompts to start from: a page, and what to ask for. */
const AI_EXAMPLES = [
  {
    label: "Front page stories",
    url: "https://news.ycombinator.com/",
    intent: "the stories with title, link, points, author and number of comments",
  },
  {
    label: "An article's outline",
    url: "https://en.wikipedia.org/wiki/Web_scraping",
    intent: "the title, the first paragraph and the section headings",
  },
  {
    label: "Repository facts",
    url: "https://github.com/andrewkucz/scrapeloom",
    intent: "the description, stars, main language and latest release",
  },
];

/** Inspect and the Studio once shared the Studio's key: start from what was saved there. */
const INITIAL_HEADERS = load<[string, string][]>("playground:headers", []);

export function InspectView({
  aiRequest,
  onOpen,
  onOpenDraft,
}: {
  /** Counts the times another view sent the user here to build with AI. */
  aiRequest: number;
  onOpen: (open: OpenInStudio) => void;
  onOpenDraft: (draft: StudioDraft) => void;
}) {
  const [input, setInput] = useState("");
  const [intent, setIntent] = useState("");
  const [showOptions, setShowOptions] = useState(false);
  const [headers, setHeaders] = useStoredState("playground:inspectHeaders", INITIAL_HEADERS);
  const [fetchEndpoints, setFetchEndpoints] = useStoredState("playground:fetchEndpoints", true);
  const [limit, setLimit] = useStoredState("playground:limit", 12);
  const [recent, setRecent] = useStoredState<string[]>("playground:recent", []);
  const [method, setMethod] = useStoredState("playground:method", "GET");
  const [body, setBody] = useStoredState("playground:body", "");
  const [contentType, setContentType] = useStoredState("playground:contentType", "");
  const [autoCapture, setAutoCapture] = useStoredState("playground:autoCapture", true);
  const [scroll, setScroll] = useStoredState("playground:scroll", true);
  const [blockTrackers, setBlockTrackers] = useStoredState("playground:blockTrackers", true);
  const [tab, setTab] = useState<Tab>("suggestions");
  const [last, setLast] = useState<InspectRequest | null>(null);

  const inspect = useJob("inspect", {
    onSuccess: (_data, request) => {
      setRecent((prev) => [request.url, ...prev.filter((u) => u !== request.url)].slice(0, 10));
    },
  });
  const capture = useJob("network");
  const ai = useJob("generate");
  const { enabled: aiEnabled, loading: aiLoading, left: aiLeft } = useAi();
  /** A generation is running, or its result or error is there to see. */
  const aiActive =
    ai.isPending || ai.data !== undefined || (ai.isError && !isCancellation(ai.error));
  const urlInput = useRef<HTMLInputElement>(null);
  const intentInput = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  // A generation that started or ended changes how many are left today.
  useEffect(() => {
    if (!ai.isPending) void queryClient.invalidateQueries({ queryKey: AI_STATUS_KEY });
  }, [ai.isPending, queryClient]);
  useEffect(() => {
    if (aiRequest === 0) return;
    (urlInput.current?.value.trim() ? intentInput : urlInput).current?.focus();
  }, [aiRequest]);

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
    capture.mutate({ ...request, scroll, blockTrackers, compareStatic: true });

  const generate = (request: InspectRequest) => {
    setTab("ai");
    ai.mutate({
      url: request.url,
      intent,
      headers: request.headers,
      ...(request.request ? { request: request.request } : {}),
    });
  };

  const requestFor = (url: string): InspectRequest => ({
    url,
    headers: headersRecord(headers),
    ...(requestSpec ? { request: requestSpec } : {}),
    fetchEndpoints,
    limit,
  });

  const run = (url: string) => {
    setInput(url);
    const request = requestFor(url);
    setLast(request);
    setTab((current) => (current === "ai" ? "suggestions" : current));
    capture.cancel();
    ai.cancel();
    inspect.mutate(request);
    if (autoCapture) startCapture(request);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (input.trim()) run(input.trim());
  };

  /** Builds with AI from the form, inspecting the page too unless that was just done. */
  const build = () => {
    const url = input.trim();
    if (!url) {
      urlInput.current?.focus();
      return;
    }
    const request = requestFor(url);
    const inspected =
      (inspect.isPending || inspect.data !== undefined) &&
      JSON.stringify(last) === JSON.stringify(request);
    if (!inspected) run(url);
    generate(request);
  };

  const data = inspect.data;
  const report = data?.report;
  const activeOptions =
    headers.length + (fetchEndpoints ? 1 : 0) + (autoCapture ? 1 : 0) + (hasBody && body ? 1 : 0);
  const payloads = useMemo(
    () => [...(data?.payloads ?? []), ...networkPayloads(capture.data)],
    [data, capture.data],
  );

  const pageHtml = data?.html && data.payloads.find((p) => p.id === data.html!.payload)?.text;

  /** The prompt row holds its place while the server says whether AI is set up. */
  const showPrompt = aiEnabled || aiLoading;
  const aiPanel = (
    <AiPanel
      ai={ai}
      intent={intent}
      onGenerate={() => last && generate(last)}
      onOpenDraft={onOpenDraft}
    />
  );

  return (
    <div className="inspect">
      <form className={showPrompt ? "inspect-form with-ai" : "inspect-form"} onSubmit={submit}>
        <div className="url-form">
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
            ref={urlInput}
            type="text"
            inputMode="url"
            placeholder="https://example.com/any/page, feed, API, sitemap…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            autoFocus
            aria-label="URL to inspect"
          />
          {!showPrompt && (
            <input
              type="text"
              className="intent-input"
              placeholder="What do you want from it? (optional)"
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
              aria-label="What you want to scrape"
              title="e.g. “the latest posts” or “product prices”: ranks the suggestions"
            />
          )}
          <button
            type="button"
            className={activeOptions > 0 ? "toggle active" : "toggle"}
            aria-expanded={showOptions}
            onClick={() => setShowOptions((v) => !v)}
          >
            Options {activeOptions > 0 && <span className="chip-count">{activeOptions}</span>}
          </button>
          <button
            type="submit"
            className={showPrompt ? "" : "primary"}
            disabled={inspect.isPending}
            title="See everything the page offers, without AI"
          >
            {inspect.isPending ? "Inspecting…" : "Inspect"}
          </button>
        </div>
        {showPrompt && (
          <div className="ai-prompt">
            <AiIcon />
            <input
              ref={intentInput}
              type="text"
              placeholder="Tell AI what you want: “the latest posts with title, link and date”"
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
              onKeyDown={(e) => {
                // Enter here asks the AI, not the form's plain Inspect.
                if (e.key !== "Enter" || e.nativeEvent.isComposing || !intent.trim()) return;
                e.preventDefault();
                if (aiEnabled && aiLeft !== 0 && !ai.isPending) build();
              }}
              aria-label="What you want from the page"
            />
            <AiUsage />
            <AiButton
              primary
              busy={ai.isPending ? "Building…" : null}
              title="A model writes a scraper for what you asked for, and runs it until it works"
              onClick={build}
            >
              Build with AI
            </AiButton>
          </div>
        )}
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
                <strong>Load in a browser</strong>
                <span className="muted">
                  Also open the page in headless Chromium: a screenshot next to the page without
                  JavaScript (Preview), and the API calls it makes (Network). Takes a few seconds
                  more.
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
            <span>Request headers</span>
            <HeadersEditor value={headers} onChange={setHeaders} />
          </div>
        </section>
      )}

      {inspect.isError && !isCancellation(inspect.error) && (
        <ErrorBox error={errorDetails(inspect.error)} title="Inspect failed" />
      )}

      {report && data && !inspect.isPending && (
        <>
          <section className="summary panel">
            <div className="summary-title">
              <strong>{report.title ?? "Untitled"}</strong>
              <a href={report.finalUrl} target="_blank" rel="noreferrer" className="muted">
                {report.finalUrl}
              </a>
            </div>
            <div className="summary-meta muted">
              <span className={`code-pill ${report.status < 400 ? "ok" : "danger"}`}>
                {report.status}
              </span>{" "}
              <span className="code-pill">{report.format}</span>{" "}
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

          {capture.data?.verdict && !capture.isPending && !report.botProtection && (
            <VerdictAlert verdict={capture.data.verdict} />
          )}

          <nav className="subtabs" aria-label="Inspect results">
            {(
              [
                ["suggestions", "Suggestions", report.suggestions.length + data.matches.length],
                ["ai", "AI", null],
                ["preview", "Preview", null],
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
                {key === "ai" && <AiIcon />}
                {label}
                {key === "ai" && ai.isPending && (
                  <span className="job-dot" role="img" aria-label="Working" />
                )}
                {key === "ai" && ai.data && <span className="chip-count">ready</span>}
                {count !== null && <span className="chip-count">{count}</span>}
              </button>
            ))}
          </nav>

          {tab === "suggestions" && (
            <Suggestions
              report={report}
              matches={data.matches}
              url={report.finalUrl}
              intent={intent}
              html={
                data.html && pageHtml
                  ? {
                      page: data.html,
                      text: pageHtml,
                      rendered: capture.data?.rendered?.html,
                    }
                  : null
              }
              onShow={setTab}
              onOpen={onOpen}
              onOpenDraft={onOpenDraft}
              {...(aiEnabled && !aiActive && last ? { onGenerate: () => generate(last) } : {})}
            />
          )}
          {tab === "ai" && aiPanel}
          {tab === "preview" && (
            <PreviewPanel
              capture={capture}
              onCapture={() => last && startCapture(last)}
              report={report}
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

      {/* The AI doesn't wait for the inspection, and can work where it failed. */}
      {aiActive && (!report || inspect.isPending) && aiPanel}

      {!data && !inspect.isPending && !inspect.isError && !aiActive && (
        <div className="intro">
          {aiEnabled && (
            <section className="ai-intro">
              <h1>Say what you want. AI builds the scraper.</h1>
              <p className="muted">
                Enter a page and describe the data. A model reads the page, writes a definition and
                runs it until it returns what you asked for. You get a working scraper to save, or
                to refine in the Studio.
              </p>
              <div className="ai-examples">
                {AI_EXAMPLES.map((example) => (
                  <button
                    key={example.url}
                    type="button"
                    className="ai-example"
                    onClick={() => {
                      setInput(example.url);
                      setIntent(example.intent);
                      intentInput.current?.focus();
                    }}
                  >
                    <strong>{example.label}</strong>
                    <span className="muted small-text">{example.intent}</span>
                    <code>{example.url.replace(/^https?:\/\//, "")}</code>
                  </button>
                ))}
              </div>
            </section>
          )}
          {aiEnabled ? (
            <h2>Or inspect a page yourself</h2>
          ) : (
            <h1>See everything ScrapeLoom can extract from a page.</h1>
          )}
          <p className="muted">
            <code>inspect()</code> fetches the URL once, detects embedded framework state, JSON-LD,
            microdata, Open Graph, React Server Components, feeds and data endpoints, and proposes
            definitions that were <em>run against the page</em>, so every example is real output.
            For anything else, search the page and pick it. The Network tab loads the page in a
            browser to find the API calls behind it.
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
          <JobStatus
            progress={inspect.progress}
            running={`${method === "GET" ? "Fetching" : `Sending ${method} to`} and inspecting ${input}…`}
            onCancel={inspect.cancel}
          />
        </div>
      )}
    </div>
  );
}
