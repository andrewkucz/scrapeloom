/**
 * Shapes shared by the API and the client. Everything here is plain JSON.
 */
import type {
  DefinitionIssue,
  InspectReport,
  RunReport,
  ScraperCheckResult,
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

export type PayloadKind = "embedded" | "rsc" | "metadata" | "response";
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

export interface InspectRequest {
  url: string;
  headers: ExtraHeaders;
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
