/**
 * Shapes shared by the API and the client. Everything here is plain JSON.
 */
import type {
  DefinitionIssue,
  InspectReport,
  InspectSuggestion,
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

export interface InspectResult {
  report: InspectReport;
  payloads: Payload[];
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

export interface NetworkResult {
  url: string;
  durationMs: number;
  /** False when the page was still busy at the time limit. */
  reachedIdle: boolean;
  totalRequests: number;
  /** Viewport screenshot (`data:image/jpeg`), once loading finished. */
  screenshot: string | null;
  calls: NetworkCall[];
  /** Data responses past the capture limit. */
  dropped: number;
  /** Requests to ad and tracker hosts that were aborted. */
  blocked: number;
  /** The DOM after scripts ran, for searching (capped). */
  rendered: { html: string; truncated: boolean } | null;
}
