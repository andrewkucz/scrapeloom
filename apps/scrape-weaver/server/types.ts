/**
 * Shapes shared by the API and the client. Everything here is plain JSON.
 */
import type {
  DefinitionIssue,
  InspectReport,
  InspectSuggestion,
  RequestDefinition,
  RunReport,
  ScraperCheckResult,
  ScraperDefinition,
  UrlMatchKind,
} from "@scrapeloom/core";

export type DefinitionFormat = "json" | "yaml";

/** A definition as text, the way the editor holds it. */
export interface DefinitionText {
  text: string;
  format: DefinitionFormat;
}

/** Extra request headers the user added in the request options panel. */
export type ExtraHeaders = Record<string, string>;

/** Any error, flattened for display. */
export interface SerializedError {
  name: string;
  code: string;
  message: string;
  status?: number;
  url?: string;
  path?: string;
  /** Definition issues (`INVALID_DEFINITION`) or input issues (`INVALID_INPUT`). */
  issues?: { pointer?: string; message: string; line?: number; column?: number }[];
  /** Bot protection vendor, for `BOT_PROTECTION`. */
  provider?: string;
  reason?: string;
}

export type Outcome<T> = ({ ok: true } & T) | { ok: false; error: SerializedError };

/** A response body the server fetched, for the payload explorer. */
export interface CapturedResponse {
  method: string;
  url: string;
  status: number;
  contentType: string | null;
  durationMs: number;
  bytes: number;
  /** True when the body was cut at the capture limit. */
  truncated: boolean;
  body: string;
}

export type PayloadKind = "embedded" | "rsc" | "metadata" | "response" | "network" | "rendered";
export type PayloadLanguage = "json" | "html" | "xml" | "text";

/** One searchable, viewable document in the payload explorer. */
export interface Payload {
  id: string;
  kind: PayloadKind;
  /** e.g. `json-ld`, `next-data`, `GET 200 text/html`. */
  label: string;
  /** e.g. `@type: Product`, `{ props, page, query, … }`. */
  detail: string;
  language: PayloadLanguage;
  text: string;
  lines: number;
}

/** A curated definition that accepts the inspected URL. */
export interface CuratedMatch {
  name: string;
  description: string;
  match: UrlMatchKind;
  /** Why it fits: the matching pattern, or evidence on the page. */
  reason: string;
  inputs: Record<string, unknown>;
}

/** The page request's method and body (Inspect options). */
export interface RequestSpec {
  /** Default `GET`. */
  method?: string;
  /** Raw body, for methods other than GET and HEAD. */
  body?: string;
  /** The body's `Content-Type`. Empty: JSON when the body parses as JSON. */
  contentType?: string;
}

export interface InspectRequest {
  url: string;
  headers: ExtraHeaders;
  request?: RequestSpec;
  fetchEndpoints: boolean;
  limit: number;
}

/** The inspected page, when its HTML can be searched and picked from. */
export interface HtmlPage {
  /** The payload that holds its HTML. */
  payload: string;
  /** Reads the page in a definition, with the method and body it was inspected with. */
  source: { type: "html"; url: string; request?: Pick<RequestDefinition, "method" | "body"> };
}

export interface InspectResult {
  report: InspectReport;
  payloads: Payload[];
  /** `null` when the response is not HTML, or is a block page. */
  html: HtmlPage | null;
  matches: CuratedMatch[];
  durationMs: number;
}

export interface ValidateResult {
  issues: DefinitionIssue[];
  /** The definition's name, when it parsed. */
  name: string | null;
}

export interface RunRequest extends DefinitionText {
  inputs?: Record<string, unknown>;
  url?: string;
  headers: ExtraHeaders;
  trace: boolean;
}

export interface RunResult {
  report: RunReport<unknown>;
}

export interface CheckRequest extends DefinitionText {
  mode: "shape" | "subset" | "exact";
  minCoverage?: number;
  headers: ExtraHeaders;
}

export interface CheckResult {
  result: ScraperCheckResult;
}

export interface CatalogDefinition {
  name: string;
  description: string;
  category: string;
  tags: string[];
  inputs: { name: string; required: boolean; description?: string }[];
  requires: string[];
  definition: unknown;
}

export interface NetworkRequest extends InspectRequest {
  /** Scroll to the bottom a few times to trigger lazy loading. */
  scroll: boolean;
  /** Abort requests to known ad, analytics, and identity-sync hosts. */
  blockTrackers: boolean;
  /** Also render the HTML the browser received with JavaScript off, to compare. */
  compareStatic: boolean;
}

/** What a captured response holds, by content type (and request body, for GraphQL). */
export type NetworkKind =
  | "json"
  | "graphql"
  | "rsc"
  | "turbo-stream"
  | "remix-deferred"
  | "sse"
  | "ndjson"
  | "feed"
  | "xml"
  | "ical"
  | "csv";

/** One data response the browser received while loading the page. */
export interface NetworkCall {
  id: string;
  kind: NetworkKind;
  method: string;
  url: string;
  /** Playwright resource type: `fetch`, `xhr`, `document`, `eventsource`, … */
  resourceType: string;
  status: number;
  statusText: string;
  contentType: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  postData: string | null;
  /** GraphQL operation, when the request was one. */
  graphql: { operationName: string | null; persisted: boolean } | null;
  bytes: number;
  durationMs: number | null;
  /** e.g. `{ data, meta }`, `Array(24)`. */
  summary: string;
  /** The decoded body, pretty-printed (raw when it could not be decoded). */
  text: string;
  language: PayloadLanguage;
  /** A definition that repeats this request and returns the whole response. */
  definition: ScraperDefinition;
  /** Request headers the browser sent that the definition leaves out (cookies, tokens). */
  withheld: string[];
  /** Definitions `inspect()` proposed for this response, verified against it. */
  suggestions: InspectSuggestion[];
}

export interface PageShot {
  /** `data:image/jpeg` */
  src: string;
  width: number;
  height: number;
  /** The page is taller than the image. */
  truncated: boolean;
  /** The page's full height, in CSS pixels. */
  pageHeight: number;
}

export interface PageDocument {
  url: string;
  status: number;
  contentType: string;
  title: string;
  bytes: number;
}

/**
 * - `static`: the content is in the HTML the server sends.
 * - `partial`: scripts add a good part of it.
 * - `needs-js`: scripts build the page; the HTML has little content.
 * - `blocked`: a bot check or block page answered.
 * - `error`: the page answered with an error status.
 */
export type PageVerdictKind = "static" | "partial" | "needs-js" | "blocked" | "error";

export interface PageVerdict {
  kind: PageVerdictKind;
  message: string;
  /** Share of the visible text that is there without JavaScript (0 to 1). */
  staticShare: number | null;
}

export interface NetworkResult {
  url: string;
  durationMs: number;
  /** False when the page was still busy at the time limit. */
  reachedIdle: boolean;
  totalRequests: number;
  /** Full-page screenshot once loading finished (cut off on very long pages). */
  screenshot: PageShot | null;
  /** The page's own document, as the browser received it (after redirects). */
  document: PageDocument | null;
  /** Characters of visible text once scripts ran. */
  textLength: number | null;
  /**
   * The received document rendered again with JavaScript off: roughly what
   * extracting from the HTML (no browser) works with. Null unless `compareStatic`.
   */
  staticRender: { screenshot: PageShot | null; textLength: number } | null;
  /** Whether the content needs JavaScript, from the two renders. */
  verdict: PageVerdict | null;
  calls: NetworkCall[];
  /** Data responses past the capture limit. */
  dropped: number;
  /** Requests to ad and tracker hosts that were aborted. */
  blocked: number;
  /** The DOM after scripts ran, for searching (capped). */
  rendered: { html: string; truncated: boolean } | null;
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

/** What a job does. Each kind has its own input and result shape (see `JobIO`). */
export type JobKind =
  | "inspect"
  | "network"
  | "run"
  | "check"
  | "scraper-check"
  | "generate"
  /** A saved scraper run from the public API, optionally as a connection. */
  | "api-run";

export type JobState = "queued" | "running" | "succeeded" | "failed" | "cancelled";

/** The resource a job holds a slot of while it runs. */
export type Pool = "fetch" | "browser" | "llm";

export interface JobSnapshot {
  id: string;
  kind: JobKind;
  /** e.g. the URL or definition name, for lists of jobs. */
  label: string;
  state: JobState;
  pool: Pool;
  background: boolean;
  /** Jobs ahead of this one in its pool, while it waits. */
  position: number | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** The latest progress message. */
  lastProgress: string | null;
}

/** What a job's event stream carries. */
export type JobEvent =
  | { type: "job"; job: JobSnapshot }
  | { type: "progress"; message: string; at: number; data?: unknown }
  | { type: "done"; job: JobSnapshot; outcome: Outcome<object> };

export interface QueueStats {
  pools: Record<Pool, { capacity: number; running: number; waiting: number }>;
  /** The caller's waiting and running jobs. */
  mine: JobSnapshot[];
  limits: { perUserRunning: number; perUserQueued: number };
}

/** Input and result of each job kind a client can submit. */
// ---------------------------------------------------------------------------
// Saved scrapers
// ---------------------------------------------------------------------------

export type Visibility = "private" | "unlisted" | "public";
export type CheckStatus = ScraperCheckResult["status"];

export interface ScraperSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  visibility: Visibility;
  sourceHost: string | null;
  sourceType: string;
  urlPatterns: string[];
  tags: string[];
  revision: number;
  owner: { id: string; name: string };
  /** Owned by the viewer. */
  mine: boolean;
  forkedFrom: string | null;
  lastCheck: { id: string | null; status: CheckStatus; at: number } | null;
  /** The latest checks, newest first (in the owner's list only). */
  recentChecks?: { status: CheckStatus; at: number }[];
  schedule: {
    /** Minutes between checks; null when not scheduled. */
    interval: number | null;
    mode: "shape" | "subset" | "exact";
    minCoverage: number | null;
    nextAt: number | null;
  };
  /** A check waiting or running right now. */
  checking?: "queued" | "running" | null;
  createdAt: number;
  updatedAt: number;
}

export interface CheckRunSummary {
  id: string;
  revision: number;
  trigger: "manual" | "schedule";
  status: CheckStatus;
  message: string;
  mode: "shape" | "subset" | "exact";
  coverage: number | null;
  durationMs: number;
  checkedAt: number;
}

export interface ScraperRevisionSummary {
  revision: number;
  message: string;
  format: DefinitionFormat;
  createdAt: number;
}

export interface ScraperDetail extends ScraperSummary {
  format: DefinitionFormat;
  text: string;
  definition: object;
  /** Newest first; only the owner sees checks. */
  checks: CheckRunSummary[];
  revisions: ScraperRevisionSummary[];
  forkedFromScraper: { id: string; title: string } | null;
}

/** A saved scraper that accepts a URL. */
export interface ScraperMatch {
  scraper: ScraperSummary;
  inputs: Record<string, unknown>;
  match: string;
}

export interface JobIO {
  inspect: { input: InspectRequest; result: InspectResult };
  network: { input: NetworkRequest; result: NetworkResult };
  run: { input: RunRequest; result: RunResult };
  check: { input: CheckRequest; result: CheckResult };
  generate: { input: GenerateRequest; result: GenerateResult };
}
export type ClientJobKind = keyof JobIO;

// ---------------------------------------------------------------------------
// AI generation
// ---------------------------------------------------------------------------

export interface GenerateRequest {
  url: string;
  /** What the user wants from the page, in their words (may be empty). */
  intent: string;
  headers: ExtraHeaders;
  request?: RequestSpec;
}

export interface GenerateStep {
  /** The tool the model called, or null for a note from the model. */
  tool: string | null;
  title: string;
  detail?: string;
  /** False when the step failed (a run that threw, say); null for notes. */
  ok: boolean | null;
  at: number;
}

export interface GenerateUsage {
  model: string;
  turns: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  /** OpenRouter credits (US dollars). */
  cost: number;
}

export interface GenerateResult {
  url: string;
  intent: string;
  definition: ScraperDefinition;
  /** The definition as YAML. */
  text: string;
  format: "yaml";
  /** What it returned from the page (trimmed). */
  output: unknown;
  /** The model's summary of what it built and how. */
  explanation: string;
  steps: GenerateStep[];
  usage: GenerateUsage;
  durationMs: number;
}

export interface AiStatus {
  enabled: boolean;
  model: string | null;
  dailyLimit: number;
  usedToday: number;
}

// ---------------------------------------------------------------------------
// OAuth apps (internal API: `/api/oauth-apps`)
//
// Connections and OAuth apps are the public API's types from `@scrapeloom/client`
// (`Connection`, `OAuthApp`), in the internal API too. Writing OAuth apps and starting a connect
// flow are for Scrape Weaver's own pages only: other apps use connect sessions.
// ---------------------------------------------------------------------------

/** `POST /api/oauth-apps`, and `PATCH` (every field optional). */
export interface OAuthAppInput {
  name: string;
  slug?: string;
  clientId: string;
  /** Omit to keep the stored one; null removes it (public clients). */
  clientSecret?: string | null;
  authorizationUrl: string;
  tokenUrl: string;
  scopes?: string[];
  authParams?: Record<string, string>;
  apiDomains?: string[];
}

/** `POST /api/oauth-apps/:app/connect`. */
export interface ConnectInput {
  /** The new connection's label. Required unless `connection` is given. */
  label?: string;
  /**
   * Connect again: an existing OAuth connection of this app whose tokens the new grant
   * replaces (after the person re-authorizes), keeping its id. Default: a new connection.
   */
  connection?: string;
}

export interface ConnectStarted {
  /** Send the browser here. After the provider, it comes back to the connection's page. */
  url: string;
  /** The link stops working after this. */
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// Tokens and the bridge (internal API: `/api/tokens`, `/api/bridge`)
// ---------------------------------------------------------------------------

export type TokenKind = "api" | "bridge";

/** What a bridge said about itself when it connected (no secrets). */
export interface BridgeHelloInfo {
  protocol: number | null;
  version: string;
  browser: string;
  platform: string;
  headless: boolean;
}

/** A token as lists show it: never the token itself, which is shown once. */
export interface TokenInfo {
  id: string;
  kind: TokenKind;
  name: string;
  /** The first characters, e.g. `swk_AbC1x2`, to tell tokens apart. */
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** API tokens: when it stops working; null for never. */
  expiresAt: number | null;
  /** Bridge tokens: the last hello. */
  lastHello: BridgeHelloInfo | null;
}

/** `POST /api/tokens`: the token, once. */
export interface CreatedToken extends TokenInfo {
  token: string;
}

export interface BridgeStatus {
  connected: boolean;
  tokenId: string | null;
  tokenName: string | null;
  connectedAt: number | null;
  hello: BridgeHelloInfo | null;
  /** Browser sessions open right now. */
  sessions: { session: string; url: string; title: string }[];
  /** The protocol this server speaks; a bridge must speak the same. */
  protocol: number;
  /** The WebSocket URL a bridge connects to. */
  connectUrl: string;
}

/** `POST /api/bridge/try`: a page opened, inspected and closed in the bridge's browser. */
export interface BridgeTry {
  url: string;
  title: string;
  status: number | null;
  /** A JPEG data URL. */
  screenshot: string;
  /** The value-free page outline an AI proposer would see. */
  outline: string;
  loginEntry: string | null;
  loginForm: "password" | "identifier" | null;
  challenge: string | null;
  requests: number;
}
