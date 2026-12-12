import type { StandardSchemaV1 } from "@standard-schema/spec";

/**
 * Any function with the shape of the global `fetch`. Use it for proxies,
 * custom agents/dispatchers, caching layers, or test fixtures.
 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Options accepted by `run()`. Every field is optional. */
export interface RunOptions<TSchema extends StandardSchemaV1 = StandardSchemaV1> {
  /** Values for the definition's inputs. Validated against `definition.inputs` when present. */
  inputs?: Record<string, unknown>;
  /**
   * A page URL to scrape, turned into inputs: through the definition's
   * `urlPattern`, its `url` input, or by matching its source URL template.
   * Explicit `inputs` win over values taken from the URL.
   */
  url?: string;
  /**
   * A Standard Schema (Zod, Valibot, ArkType, ...) validating, and possibly
   * transforming, the output. Applied after the definition's `output` JSON
   * Schema, to the same (untransformed) value.
   */
  schema?: TSchema;
  /**
   * Validate the result against the definition's `output` JSON Schema, when it
   * has one. Default `true`. `false` skips only that check; `schema` still applies.
   */
  validateOutput?: boolean;
  /**
   * `RequestInit` applied to every request of the run, merged over the
   * definition's request settings (runtime values win; headers merge per name;
   * `signal` is combined with the per-request timeout).
   */
  fetchOptions?: RequestInit;
  /** Fetch implementation. Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /**
   * `runWithReport()` only: record a {@link TraceEntry} for every field
   * evaluated (bounded to 5000 entries). Field coverage is always reported.
   */
  trace?: boolean;
}

export type DiagnosticLevel = "info" | "warning";

/** A non-fatal observation made during a run. */
export interface Diagnostic {
  level: DiagnosticLevel;
  code:
    | "MISSING_VALUE"
    | "DEFAULT_USED"
    | "FALLBACK_USED"
    | "UNPARSABLE_VALUE"
    | "CANDIDATE_SKIPPED"
    | "PAGINATION_STOPPED"
    | "RETRY"
    | "GRAPHQL_ERRORS"
    | "SITEMAP_SKIPPED"
    | "LIMIT_REACHED"
    | "CREDENTIALS_WITHHELD"
    | "STREAM_STOPPED"
    | "STREAM_INCOMPLETE"
    | "STREAM_UNTERMINATED";
  message: string;
  /** Extraction path, e.g. `$.items[3].price`. */
  path?: string;
  /** Redacted URL of the document involved. */
  url?: string;
}

/** A record of one logical HTTP request (retries are folded into `attempts`). */
export interface RequestRecord {
  method: string;
  /** Redacted request URL. */
  url: string;
  /** Redacted final URL after redirects. */
  finalUrl?: string;
  status?: number;
  attempts: number;
  durationMs: number;
  /** Set when the request ultimately failed. */
  error?: string;
}

/**
 * How often one output field was found, across every object that has it.
 * List items share a field path: `items[].price` covers `items[0].price`,
 * `items[1].price`, and so on.
 */
export interface FieldReport {
  /** Normalized field path, e.g. `title`, `items[].price`, `items[].seller.name`. */
  path: string;
  /** Number of times the field was evaluated. */
  total: number;
  /** Evaluations that found a value in the document. */
  found: number;
  /** Evaluations that produced a missing value (`null`, `[]`). */
  missing: number;
  /** Evaluations that fell back to the field's `default`. */
  defaulted: number;
  /** Evaluations removed from the output by `missing: "omit"`. */
  omitted: number;
  /** Evaluations where a `first` alternative other than the first produced the value. */
  fallbacks: number;
  /** `found / total`, between 0 and 1. */
  coverage: number;
}

/** Outcome of evaluating one field (recorded with `trace: true`). */
export interface TraceEntry {
  /** Concrete extraction path, e.g. `$.items[3].price`. */
  path: string;
  /** Extractor kind of the field: `css`, `jsonata`, `first`, ... (`context` for none). */
  extractor: string;
  status: "found" | "missing" | "default" | "omitted";
  /** Index of the `first` alternative that produced the value, when not the first. */
  fallback?: number;
  /** Redacted URL of the document the field was read from. */
  url?: string;
  /** Page number of that document (with pagination). */
  page: number;
  /** Compact JSON preview of the value (at most 120 characters). */
  preview?: string;
}

/** Detailed outcome of a run, returned by `runWithReport()`. */
export interface RunReport<T> {
  data: T;
  diagnostics: Diagnostic[];
  requests: RequestRecord[];
  /** Per-field coverage, in the order fields were first evaluated. */
  fields: FieldReport[];
  /** Per-field evaluation log, when `trace: true` was passed. */
  trace?: TraceEntry[];
  /** `true` when the trace hit its 5000-entry bound and later entries were dropped. */
  traceTruncated?: boolean;
  durationMs: number;
}
