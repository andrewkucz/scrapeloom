/**
 * `checkScraper()`: is a definition still working against the live site?
 *
 * Runs the definition with its own `exampleInputs` / `exampleUrl`, compares
 * the output with its `example` (shape by default), and condenses the
 * outcome into one JSON-serializable result with a status. Meant for
 * scheduled canaries and health endpoints, so it never throws for scraping
 * failures. Pure: no Node-only APIs, so it runs wherever `fetch` does.
 */
import { isScraperError, type ScraperErrorCode, ScraperFetchError } from "../errors/index.ts";
import type { BotProtectionDetection, BotProtectionProvider } from "../http/bot-protection.ts";
import { redactUrl, redactUrlsInText } from "../http/redact.ts";
import { runWithReport } from "../run.ts";
import type { ScraperDefinition } from "../types/definition.ts";
import type {
  Diagnostic,
  FieldReport,
  RequestRecord,
  RunOptions,
  RunReport,
} from "../types/options.ts";
import {
  type CompareMode,
  compareWithExample,
  coverageDifferences,
  type Difference,
} from "./compare.ts";

/**
 * Outcome of a check, from best to worst:
 *
 * - `ok`: the run succeeded and the output matches the example.
 * - `degraded`: the output matches, but a field's coverage is below
 *   `minCoverage`, or the run produced warning diagnostics.
 * - `broken`: the output does not match the example, or extraction failed
 *   (the site or the definition changed).
 * - `blocked`: the site refused the request: bot protection, rate limiting
 *   (429), or authorization (401/403).
 * - `unreachable`: the site could not be reached: DNS or connection failure,
 *   timeout, or a 5xx/408 response.
 * - `invalid`: the check could not run as configured: invalid definition,
 *   example inputs, URL template, or a missing optional dependency.
 */
export type ScraperCheckStatus =
  | "ok"
  | "degraded"
  | "broken"
  | "blocked"
  | "unreachable"
  | "invalid";

export interface CheckScraperOptions extends Omit<RunOptions, "schema" | "trace"> {
  /** Run inputs. Default (when neither `inputs` nor `url` is given): the definition's `exampleInputs` and `exampleUrl`. */
  inputs?: Record<string, unknown>;
  /** How strictly the output must match `example`. Default `shape` (values may change, structure may not). */
  mode?: CompareMode;
  /** JSON Pointers (with `*` wildcards) excluded from the comparison. */
  ignore?: readonly string[];
  /** Report `degraded` when any field's coverage (see `RunReport.fields`) is below this ratio (0–1). */
  minCoverage?: number;
  /** Warning diagnostic codes that should not make the result `degraded`, e.g. `["LIMIT_REACHED"]`. */
  ignoreDiagnostics?: readonly Diagnostic["code"][];
  /** Give up after this many milliseconds (the whole check, not per request); the result is `unreachable`. */
  timeout?: number;
  /** Cancels the check. Unlike scraping failures, cancellation rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Include the run's output as `data`. Default `false` (keeps stored results small). */
  includeData?: boolean;
}

/** Field coverage of a completed run. Fields that `missing: "omit"` removed every time are not counted. */
export interface CheckCoverage {
  /** Lowest field coverage (0–1), or `null` when the output has no fields. */
  min: number | null;
  /** Values found across all field evaluations (0–1), or `null` when the output has no fields. */
  overall: number | null;
  /** Per-field coverage, as in `RunReport.fields`. */
  fields: FieldReport[];
}

/** An error as plain JSON. Messages and URLs are redacted. */
export interface SerializedScraperError {
  /** Error class name, e.g. `ScraperFetchError`. */
  name: string;
  /** The `ScraperErrorCode`, for errors thrown by ScrapeLoom. */
  code?: ScraperErrorCode;
  message: string;
  /** HTTP status, for fetch errors that got a response. */
  status?: number;
  /** Redacted URL being processed. */
  url?: string;
  /** Extraction path, e.g. `$.items[2].price`. */
  path?: string;
}

/** The outcome of {@link checkScraper}. Plain JSON: safe to store or return from a health endpoint. */
export interface ScraperCheckResult {
  /** The definition's `name`. */
  scraper?: string;
  status: ScraperCheckStatus;
  /** One-line, human-readable summary (redacted). */
  message: string;
  /** ISO 8601 time the check started. */
  checkedAt: string;
  durationMs: number;
  /** The comparison mode used. */
  mode: CompareMode;
  /** Differences from the example (including `coverage` ones). Empty when the run failed. */
  differences: Difference[];
  /** Field coverage, when the run completed. */
  coverage?: CheckCoverage;
  /** Warning diagnostics that made the result `degraded` (not ignored), when the run completed. */
  warnings?: Diagnostic[];
  /** Request log (redacted), when the run completed. */
  requests?: RequestRecord[];
  /** The bot protection that blocked the run (`blocked` only). */
  botProtection?: BotProtectionDetection;
  /** Why the run failed. */
  error?: SerializedScraperError;
  /** The run's output, with `includeData: true`. */
  data?: unknown;
}

export interface CheckScrapersOptions extends Omit<CheckScraperOptions, "inputs" | "url"> {
  /** How many checks run at once. Default 4. */
  concurrency?: number;
}

/** Statuses that mean the site refused the client, when no bot protection vendor was recognized. */
const REFUSED_STATUSES = new Set([401, 403, 429]);

/**
 * Runs a definition against the live site (or the given `fetch`) and reports
 * whether it still works. Never throws for scraping failures: they become a
 * status (`broken`, `blocked`, `unreachable`, `invalid`) with a serialized
 * `error`. Only cancellation through `signal` rejects.
 *
 * @example
 * ```ts
 * const result = await checkScraper(product, { minCoverage: 0.9, timeout: 30_000 });
 * if (result.status !== "ok") alert(`${result.scraper}: ${result.status}: ${result.message}`);
 * await db.insert("scraper_checks", result); // plain JSON
 * ```
 */
export async function checkScraper(
  definition: ScraperDefinition,
  options: CheckScraperOptions = {},
): Promise<ScraperCheckResult> {
  const {
    mode = "shape",
    ignore,
    minCoverage,
    ignoreDiagnostics,
    timeout,
    signal,
    includeData,
    inputs,
    ...runOptions
  } = options;
  const started = Date.now();
  const scraper = nameOf(definition);
  const base = scraper !== undefined ? { scraper } : {};
  const checkedAt = new Date(started).toISOString();

  const callerSignals = [signal, runOptions.fetchOptions?.signal ?? undefined].filter(
    (item): item is AbortSignal => item !== undefined,
  );
  for (const callerSignal of callerSignals) callerSignal.throwIfAborted();

  const timeoutController = new AbortController();
  const timer =
    timeout !== undefined && timeout > 0
      ? setTimeout(() => timeoutController.abort(), timeout)
      : undefined;
  const combined = AbortSignal.any([...callerSignals, timeoutController.signal]);
  // Settles as soon as the check is cancelled or times out, even if a custom `fetch` ignores the signal.
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(combined.reason);
    combined.addEventListener("abort", onAbort, { once: true });
  });
  cancelled.catch(() => {});

  // Without explicit inputs or url, run the definition's own example (exampleUrl and/or exampleInputs).
  const useExample = inputs === undefined && runOptions.url === undefined;
  const runInputs = useExample
    ? (definition?.exampleInputs as Record<string, unknown> | undefined)
    : inputs;
  const runUrl = useExample ? definition?.exampleUrl : runOptions.url;

  const finish = (
    result: Omit<ScraperCheckResult, "checkedAt" | "durationMs" | "mode" | "scraper">,
  ): ScraperCheckResult => {
    const { status, message, differences, ...rest } = result;
    return {
      ...base,
      status,
      message,
      checkedAt,
      durationMs: Date.now() - started,
      mode,
      differences,
      ...rest,
    };
  };

  let report: RunReport<unknown>;
  try {
    const running = runWithReport(definition, {
      ...runOptions,
      fetchOptions: { ...runOptions.fetchOptions, signal: combined },
      ...(runInputs ? { inputs: runInputs } : {}),
      ...(runUrl !== undefined ? { url: runUrl } : {}),
    });
    running.catch(() => {});
    report = await Promise.race([running, cancelled]);
  } catch (caught) {
    const aborted = callerSignals.find((callerSignal) => callerSignal.aborted);
    if (aborted) throw aborted.reason;
    const error = timeoutController.signal.aborted
      ? new ScraperFetchError(
          `The check timed out after ${timeout}ms`,
          "TIMEOUT",
          scraper !== undefined ? { scraper } : {},
        )
      : caught;
    const status = statusForError(error);
    const serialized = serializeError(error);
    const botProtection = botProtectionOf(error);
    return finish({
      status,
      message: `${subject(scraper)} is ${status}: ${serialized.message}`,
      differences: [],
      ...(botProtection ? { botProtection } : {}),
      error: serialized,
    });
  } finally {
    clearTimeout(timer);
    if (onAbort) combined.removeEventListener("abort", onAbort);
  }

  const mismatches = compareWithExample(definition.example, report.data, {
    mode,
    ...(ignore ? { ignore } : {}),
  });
  const lowCoverage =
    minCoverage !== undefined ? coverageDifferences(report.fields, minCoverage) : [];
  const ignored = new Set(ignoreDiagnostics ?? []);
  const warnings = report.diagnostics.filter(
    (diagnostic) => diagnostic.level === "warning" && !ignored.has(diagnostic.code),
  );

  let status: ScraperCheckStatus;
  let message: string;
  if (mismatches.length > 0) {
    status = "broken";
    message = `${subject(scraper)} is broken: the output does not match its example (${count(mismatches.length, "difference")}; first: ${mismatches[0]!.message})`;
  } else if (lowCoverage.length > 0 || warnings.length > 0) {
    status = "degraded";
    const reasons: string[] = [];
    if (lowCoverage.length > 0) {
      reasons.push(
        `${count(lowCoverage.length, "field")} below coverage ${minCoverage} (${lowCoverage
          .map((difference) => `${difference.path} ${String(difference.actual)}`)
          .join(", ")})`,
      );
    }
    if (warnings.length > 0) {
      reasons.push(
        `${count(warnings.length, "warning")} (${[...new Set(warnings.map((warning) => warning.code))].join(", ")})`,
      );
    }
    message = `${subject(scraper)} is degraded: ${reasons.join("; ")}`;
  } else {
    status = "ok";
    message = `${subject(scraper)} is ok: the output matches its example (${mode})`;
  }

  return finish({
    status,
    message: redactUrlsInText(message),
    differences: [...mismatches, ...lowCoverage],
    coverage: summarizeCoverage(report.fields),
    warnings,
    requests: report.requests,
    ...(includeData ? { data: report.data } : {}),
  });
}

/**
 * Checks several definitions with {@link checkScraper}, at most
 * `concurrency` (default 4) at a time. Each runs with its own example inputs.
 * Results are in the order of `definitions`.
 */
export async function checkScrapers(
  definitions: readonly ScraperDefinition[],
  options: CheckScrapersOptions = {},
): Promise<ScraperCheckResult[]> {
  const { concurrency = 4, ...checkOptions } = options;
  const results: ScraperCheckResult[] = Array.from({ length: definitions.length });
  let next = 0;
  const worker = async () => {
    while (next < definitions.length) {
      const index = next++;
      results[index] = await checkScraper(definitions[index]!, checkOptions);
    }
  };
  const workers = Math.min(definitions.length, Math.max(1, Math.floor(concurrency) || 1));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

/** Maps a run failure to a check status (see {@link ScraperCheckStatus}). */
function statusForError(error: unknown): ScraperCheckStatus {
  if (!isScraperError(error)) {
    return error instanceof TypeError && error.message.includes("fetch implementation")
      ? "invalid"
      : "broken";
  }
  switch (error.code) {
    case "INVALID_DEFINITION":
    case "INVALID_INPUT":
    case "INVALID_TEMPLATE":
    case "TEMPLATE_EXPANSION_FAILED":
    case "INVALID_URL":
    case "UNSUPPORTED_PROTOCOL":
    case "OPTIONAL_DEPENDENCY_MISSING":
      return "invalid";
    case "TIMEOUT":
    case "ABORTED":
    case "NETWORK_ERROR":
      return "unreachable";
    case "BOT_PROTECTION":
      return "blocked";
    case "HTTP_ERROR": {
      const status = (error as ScraperFetchError).status;
      if (status === undefined) return "broken";
      if (status >= 500 || status === 408) return "unreachable";
      return REFUSED_STATUSES.has(status) ? "blocked" : "broken";
    }
    default:
      return "broken";
  }
}

function serializeError(error: unknown): SerializedScraperError {
  if (!(error instanceof Error)) {
    return { name: "Error", message: redactUrlsInText(String(error)) };
  }
  const serialized: SerializedScraperError = {
    name: error.name,
    ...(isScraperError(error) ? { code: error.code } : {}),
    message: redactUrlsInText(error.message),
  };
  if (isScraperError(error)) {
    const status = (error as ScraperFetchError).status;
    if (typeof status === "number") serialized.status = status;
    if (error.url !== undefined) serialized.url = redactUrl(error.url);
    if (error.path !== undefined) serialized.path = error.path;
  }
  return serialized;
}

function botProtectionOf(error: unknown): BotProtectionDetection | undefined {
  if (!isScraperError(error, "BOT_PROTECTION")) return undefined;
  const { provider, reason } = error as ScraperFetchError;
  return {
    provider: (provider ?? "unknown") as BotProtectionProvider,
    reason: redactUrlsInText(reason ?? error.message),
  };
}

function summarizeCoverage(fields: readonly FieldReport[]): CheckCoverage {
  const counted = fields.filter((field) => field.omitted < field.total);
  if (counted.length === 0) return { min: null, overall: null, fields: [...fields] };
  let found = 0;
  let total = 0;
  for (const field of counted) {
    found += field.found;
    total += field.total;
  }
  return {
    min: Math.min(...counted.map((field) => field.coverage)),
    overall: Math.round((found / total) * 1000) / 1000,
    fields: [...fields],
  };
}

function nameOf(definition: unknown): string | undefined {
  const name = (definition as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" ? name : undefined;
}

function subject(scraper: string | undefined): string {
  return scraper !== undefined ? `Scraper "${scraper}"` : "The scraper";
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
