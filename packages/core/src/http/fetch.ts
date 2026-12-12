import { addDiagnostic, type RunState } from "../engine/state.ts";
import { errorMessage, ScraperFetchError } from "../errors/index.ts";
import type { RequestDefinition, RetryPolicy, SourceType } from "../types/definition.ts";
import { detectBotProtection } from "./bot-protection.ts";
import { decodeBody, mediaType } from "./charset.ts";
import { redactUrl } from "./redact.ts";

export const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRY_STATUSES = [408, 425, 429, 500, 502, 503, 504];

/** Default `Accept` header per source type. */
const ACCEPT: Record<string, string> = {
  json: "application/json, application/*+json;q=0.9, */*;q=0.8",
  html: "text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
  "embedded-json": "text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
  rsc: "text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
  "rsc-standalone": "text/x-component, */*;q=0.8",
  xml: "application/xml, text/xml;q=0.9, application/rss+xml;q=0.9, application/atom+xml;q=0.9, */*;q=0.8",
  text: "text/plain, */*;q=0.8",
  graphql: "application/graphql-response+json, application/json;q=0.9, */*;q=0.8",
  sitemap: "application/xml, text/xml;q=0.9, text/plain;q=0.8, */*;q=0.5",
  feed: "application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, */*;q=0.5",
  csv: "text/csv, text/tab-separated-values;q=0.9, text/plain;q=0.8, */*;q=0.5",
};

/** A fully resolved request, before runtime `fetchOptions` are merged in. */
export interface PreparedRequest {
  url: string;
  method: string;
  headers: Headers;
  body?: string | URLSearchParams;
  definition: RequestDefinition;
  /** Source type used for the default `Accept` header (`rsc-standalone` for Flight streams). */
  acceptProfile: SourceType | "rsc-standalone";
}

/** A completed response with its body already read. */
export interface FetchedResponse {
  /** Final URL after redirects. */
  url: string;
  requestedUrl: string;
  status: number;
  statusText: string;
  headers: Headers;
  bytes: Uint8Array;
  contentType: string | null;
  mediaType: string;
  /** Decoded body (charset-aware). */
  text(): string;
}

export function defaultHeaders(profile: PreparedRequest["acceptProfile"]): Headers {
  const headers = new Headers({ Accept: ACCEPT[profile] ?? "*/*" });
  if (profile === "rsc-standalone") headers.set("RSC", "1");
  return headers;
}

/**
 * Merges request settings deterministically:
 *
 * 1. Library defaults (`Accept`, `redirect: "follow"`).
 * 2. The definition's `request` (method, headers, body, RequestInit fields).
 * 3. Runtime `fetchOptions`: every field overrides; headers merge per name
 *    (runtime wins); `signal` is combined with the per-attempt timeout.
 */
export function buildRequestInit(
  prepared: PreparedRequest,
  runtime: RequestInit,
  signal: AbortSignal | undefined,
): RequestInit {
  const def = prepared.definition;
  const headers = new Headers(prepared.headers);
  if (runtime.headers) {
    for (const [name, value] of new Headers(runtime.headers)) headers.set(name, value);
  }

  const init: RequestInit = { redirect: "follow" };
  const passthrough = [
    "redirect",
    "credentials",
    "cache",
    "mode",
    "referrer",
    "referrerPolicy",
    "integrity",
    "keepalive",
    "priority",
  ] as const;
  for (const key of passthrough) {
    if (def[key] !== undefined) (init as Record<string, unknown>)[key] = def[key];
  }
  init.method = prepared.method;
  if (prepared.body !== undefined) init.body = prepared.body;

  const { headers: _headers, signal: _signal, ...rest } = runtime;
  Object.assign(init, rest);
  init.headers = headers;
  if (signal) init.signal = signal;
  return init;
}

function resolveRetry(retry: RequestDefinition["retry"]): Required<RetryPolicy> {
  const policy: RetryPolicy =
    typeof retry === "number" ? { retries: retry } : (retry ?? { retries: 0 });
  return {
    retries: Math.max(0, policy.retries ?? 2),
    backoff: policy.backoff ?? 500,
    factor: policy.factor ?? 2,
    maxDelay: policy.maxDelay ?? 10_000,
    statuses: policy.statuses ?? DEFAULT_RETRY_STATUSES,
    respectRetryAfter: policy.respectRetryAfter ?? true,
  };
}

/** Executes a request with limits, spacing, timeout, retries, and status/bot checks. */
export async function performRequest(
  state: RunState,
  prepared: PreparedRequest,
): Promise<FetchedResponse> {
  const safeUrl = redactUrl(prepared.url);
  const method = prepared.method;
  const common = { scraper: state.scraper, url: safeUrl, method };

  validateUrl(prepared.url, common);

  if (state.requestCount >= state.limits.maxRequests) {
    throw new ScraperFetchError(
      `Request limit of ${state.limits.maxRequests} exceeded (limits.maxRequests)`,
      "REQUEST_LIMIT_EXCEEDED",
      common,
    );
  }
  state.requestCount++;

  // The caller's signal, combined with the run's own signal (aborted when the run fails).
  const callerSignal = state.fetchOptions.signal ?? undefined;
  const runtimeSignal = callerSignal
    ? AbortSignal.any([callerSignal, state.runSignal])
    : state.runSignal;
  await waitForSlot(state, runtimeSignal, common);

  const retry = resolveRetry(prepared.definition.retry);
  const timeout = prepared.definition.timeout ?? DEFAULT_TIMEOUT_MS;
  const started = Date.now();
  const record = {
    method,
    url: safeUrl,
    attempts: 0,
    durationMs: 0,
  } as RunState["requests"][number];
  state.requests.push(record);

  for (let attempt = 0; ; attempt++) {
    record.attempts = attempt + 1;
    const timeoutSignal = timeout > 0 ? AbortSignal.timeout(timeout) : undefined;
    const signals = [runtimeSignal, timeoutSignal].filter((s): s is AbortSignal => s !== undefined);
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const options = { ...common, attempts: attempt + 1 };

    let response: Response;
    let bytes: Uint8Array;
    try {
      signal?.throwIfAborted();
      response = await state.fetch(
        prepared.url,
        buildRequestInit(prepared, state.fetchOptions, signal),
      );
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (cause) {
      record.durationMs = Date.now() - started;
      if (runtimeSignal?.aborted) {
        record.error = "ABORTED";
        throw new ScraperFetchError(`Request aborted: ${method} ${safeUrl}`, "ABORTED", {
          ...options,
          cause: runtimeSignal.reason ?? cause,
        });
      }
      const timedOut = timeoutSignal?.aborted === true;
      if (attempt < retry.retries) {
        await retryDelay(
          state,
          retry,
          attempt,
          null,
          runtimeSignal,
          options,
          timedOut ? "timeout" : errorMessage(cause),
        );
        continue;
      }
      record.error = timedOut ? "TIMEOUT" : "NETWORK_ERROR";
      if (timedOut) {
        throw new ScraperFetchError(
          `Request timed out after ${timeout}ms: ${method} ${safeUrl}`,
          "TIMEOUT",
          {
            ...options,
            cause,
          },
        );
      }
      throw new ScraperFetchError(
        `Request failed: ${method} ${safeUrl}: ${errorMessage(cause).replaceAll(prepared.url, safeUrl)}`,
        "NETWORK_ERROR",
        { ...options, cause },
      );
    }

    const finalUrl = response.url || prepared.url;
    let contentType = response.headers.get("content-type");
    // A `.gz` file served as-is (no Content-Encoding), e.g. `sitemap.xml.gz`.
    if (isGzip(bytes)) {
      const inflated = await gunzip(bytes);
      if (inflated === "too-large") {
        record.durationMs = Date.now() - started;
        record.error = "LIMIT_EXCEEDED";
        throw new ScraperFetchError(
          `Response from ${safeUrl} inflates to more than ${MAX_INFLATED_BYTES / 1024 / 1024} MB of gzip data`,
          "LIMIT_EXCEEDED",
          { ...options, status: response.status },
        );
      }
      if (inflated) {
        bytes = inflated;
        if (/gzip|octet-stream/.test(mediaType(contentType))) contentType = null;
      }
    }
    let decoded: string | undefined;
    const fetched: FetchedResponse = {
      url: finalUrl,
      requestedUrl: prepared.url,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      bytes,
      contentType,
      mediaType: mediaType(contentType),
      text: () => (decoded ??= decodeBody(bytes, contentType, isMarkup(contentType))),
    };

    record.status = response.status;
    record.finalUrl = redactUrl(finalUrl);
    const accepted =
      response.ok || (prepared.definition.acceptStatus?.includes(response.status) ?? false);

    if (!accepted && attempt < retry.retries && retry.statuses.includes(response.status)) {
      await retryDelay(
        state,
        retry,
        attempt,
        retry.respectRetryAfter ? response.headers.get("retry-after") : null,
        runtimeSignal,
        options,
        `HTTP ${response.status}`,
      );
      continue;
    }

    record.durationMs = Date.now() - started;

    if (prepared.definition.detectBotProtection !== false) {
      const body = !accepted || bytes.byteLength <= 64_000 ? fetched.text() : "";
      const detection = detectBotProtection({
        status: response.status,
        headers: response.headers,
        body,
      });
      if (detection) {
        record.error = "BOT_PROTECTION";
        throw new ScraperFetchError(
          `Request to ${redactUrl(finalUrl)} was blocked by ${detection.provider} bot protection (HTTP ${response.status}): ${detection.reason}`,
          "BOT_PROTECTION",
          { ...options, url: redactUrl(finalUrl), status: response.status, ...detection },
        );
      }
    }

    if (!accepted) {
      record.error = "HTTP_ERROR";
      throw new ScraperFetchError(
        `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}: ${method} ${redactUrl(finalUrl)}`,
        "HTTP_ERROR",
        { ...options, url: redactUrl(finalUrl), status: response.status },
      );
    }

    return fetched;
  }
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes.byteLength > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** Largest body a gzip file may inflate to (guards against decompression bombs). */
export const MAX_INFLATED_BYTES = 50 * 1024 * 1024;

/**
 * Inflates a gzip body with the standard `DecompressionStream`, reading
 * incrementally and stopping at {@link MAX_INFLATED_BYTES}. Returns
 * `undefined` when unavailable or corrupt, `"too-large"` past the cap.
 */
async function gunzip(bytes: Uint8Array): Promise<Uint8Array | "too-large" | undefined> {
  if (typeof DecompressionStream === "undefined") return undefined;
  try {
    const reader = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"))
      .getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_INFLATED_BYTES) {
        await reader.cancel();
        return "too-large";
      }
      chunks.push(value);
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  } catch {
    return undefined;
  }
}

function isMarkup(contentType: string | null): boolean {
  const type = mediaType(contentType);
  return type === "" || type.includes("html") || type.includes("xml");
}

function validateUrl(url: string, options: { scraper: string; url: string; method: string }): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (cause) {
    throw new ScraperFetchError(`Invalid request URL: ${options.url}`, "INVALID_URL", {
      ...options,
      cause,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ScraperFetchError(
      `Unsupported URL protocol "${parsed.protocol}" (only http: and https: are allowed): ${options.url}`,
      "UNSUPPORTED_PROTOCOL",
      options,
    );
  }
}

async function waitForSlot(
  state: RunState,
  signal: AbortSignal | undefined,
  options: { scraper: string; url: string; method: string },
): Promise<void> {
  if (state.limits.delay <= 0) return;
  const now = Date.now();
  const startAt = Math.max(now, state.nextRequestAt);
  state.nextRequestAt = startAt + state.limits.delay;
  if (startAt > now) await sleep(startAt - now, signal, options);
}

async function retryDelay(
  state: RunState,
  retry: Required<RetryPolicy>,
  attempt: number,
  retryAfter: string | null,
  signal: AbortSignal | undefined,
  options: { scraper: string; url: string; method: string },
  reason: string,
): Promise<void> {
  let delay = Math.min(retry.maxDelay, retry.backoff * retry.factor ** attempt);
  const after = parseRetryAfter(retryAfter);
  if (after !== undefined) delay = Math.min(retry.maxDelay, after);
  addDiagnostic(state, {
    level: "info",
    code: "RETRY",
    message: `Retrying ${options.method} ${options.url} after ${reason} (attempt ${attempt + 2}, waiting ${delay}ms)`,
    url: options.url,
  });
  await sleep(delay, signal, options);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function sleep(
  ms: number,
  signal: AbortSignal | undefined,
  options: { scraper: string; url: string; method: string },
): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new ScraperFetchError(`Request aborted: ${options.method} ${options.url}`, "ABORTED", {
          ...options,
          cause: signal?.reason,
        }),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}
