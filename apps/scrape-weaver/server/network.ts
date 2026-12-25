/**
 * Network capture: loads a page in headless Chromium (Playwright) and records
 * every data response it receives (fetch/XHR JSON, GraphQL, React Server
 * Components, turbo-stream, event streams, feeds, ...) until the network has
 * been idle for a moment.
 *
 * Each response is decoded by ScrapeLoom itself: the call becomes a
 * definition that repeats the request (method, body, and the headers that
 * matter), which runs against the captured response, so its output is
 * exactly what the definition returns. `inspect()` then proposes
 * definitions for the response, verified against it.
 */
import {
  inspect,
  run,
  type FetchLike,
  type InspectSuggestion,
  type RequestDefinition,
  type ScraperDefinition,
  type SourceDefinition,
} from "@scrapeloom/core";
import type { Browser, Request, Response } from "playwright";
import { describe, formatBody, toPrettyJson } from "./format.ts";
import { hasBody, methodOf, toRequestBody } from "./request.ts";
import type { NetworkCall, NetworkKind, NetworkRequest, NetworkResult } from "./types.ts";

const IDLE_MS = 2_000;
const MAX_MS = 15_000;
/** How long to wait for in-flight bodies once the page is done (streams never finish). */
const BODY_GRACE_MS = 2_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_CALLS = 80;
const MAX_RENDERED_CHARS = 2_000_000;
const SUGGESTIONS_PER_CALL = 4;

export class NetworkCaptureError extends Error {
  readonly code: "INVALID_URL" | "BROWSER_UNAVAILABLE" | "NAVIGATION_FAILED";
  constructor(code: NetworkCaptureError["code"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "NetworkCaptureError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// The browser
// ---------------------------------------------------------------------------

interface SharedBrowser {
  browser: Browser;
  /** The real user agent with "HeadlessChrome" replaced, since many sites block on it. */
  userAgent: string;
}

// One browser serves every capture (each gets its own context). It lives on
// globalThis so dev-server reloads don't leak Chromium processes.
const shared = globalThis as { __scrapeloomBrowser?: Promise<SharedBrowser> };

async function launch(): Promise<SharedBrowser> {
  let chromium: typeof import("playwright").chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch (cause) {
    throw new NetworkCaptureError(
      "BROWSER_UNAVAILABLE",
      'Playwright is not installed. Run "vp install" in the repository root.',
      { cause },
    );
  }
  let browser: Browser;
  try {
    browser = await chromium.launch();
  } catch (bundled) {
    // Playwright's own Chromium is missing: try an installed Google Chrome.
    try {
      browser = await chromium.launch({ channel: "chrome" });
    } catch {
      throw new NetworkCaptureError(
        "BROWSER_UNAVAILABLE",
        'Could not launch a browser. Run "vp exec playwright install chromium" in apps/scrape-weaver.',
        { cause: bundled },
      );
    }
  }
  const page = await browser.newPage();
  const userAgent = (await page.evaluate(() => navigator.userAgent)).replace(
    "HeadlessChrome",
    "Chrome",
  );
  await page.close();
  return { browser, userAgent };
}

function getBrowser(): Promise<SharedBrowser> {
  let browser = shared.__scrapeloomBrowser;
  if (!browser) {
    const launching = launch();
    shared.__scrapeloomBrowser = browser = launching;
    const forget = () => {
      if (shared.__scrapeloomBrowser === launching) shared.__scrapeloomBrowser = undefined;
    };
    launching.then(({ browser }) => browser.on("disconnected", forget), forget);
  }
  return browser;
}

/** Closes the shared browser, if one was launched. */
export async function closeBrowser(): Promise<void> {
  const launching = shared.__scrapeloomBrowser;
  shared.__scrapeloomBrowser = undefined;
  await launching?.then(({ browser }) => browser.close()).catch(() => {});
}

// ---------------------------------------------------------------------------
// Ads and trackers
// ---------------------------------------------------------------------------

/**
 * Ad-tech, analytics, and identity-sync hosts. Pages with ads make dozens of
 * JSON calls to them (bids, cookie syncs, consent), which bury the page's own
 * data; with `blockTrackers` their requests are aborted.
 */
const TRACKER_HOSTS = [
  "2mdn.net",
  "3lift.com",
  "a-mo.net",
  "a-mx.com",
  "ad.gt",
  "adnxs.com",
  "adform.net",
  "adsafeprotected.com",
  "adsrvr.org",
  "adservice.google.com",
  "amazon-adsystem.com",
  "analytics.yahoo.com",
  "atmtd.com",
  "bat.bing.com",
  "bids.ws",
  "bidswitch.net",
  "browser-intake-datadoghq.com",
  "casalemedia.com",
  "ccgateway.net",
  "chartbeat.com",
  "clarity.ms",
  "cog-tr101.com",
  "connect.facebook.net",
  "criteo.com",
  "criteo.net",
  "crwdcntrl.net",
  "demdex.net",
  "dotomi.com",
  "doubleclick.net",
  "doubleverify.com",
  "everesttech.net",
  "fms.azerion.com",
  "google-analytics.com",
  "googlesyndication.com",
  "googletagmanager.com",
  "googletagservices.com",
  "gumgum.com",
  "hadronid.net",
  "hotjar.com",
  "hotjar.io",
  "id5-sync.com",
  "id5-tech.io",
  "indexww.com",
  "lijit.com",
  "liadm.com",
  "media.net",
  "moatads.com",
  "mxpnl.com",
  "nr-data.net",
  "omtrdc.net",
  "openx.net",
  "outbrain.com",
  "pubmatic.com",
  "quantserve.com",
  "richaudience.com",
  "rubiconproject.com",
  "scorecardresearch.com",
  "sharethrough.com",
  "smartadserver.com",
  "smilewanted.com",
  "taboola.com",
  "teads.tv",
  "the-ozone-project.com",
  "yieldmo.com",
];
const TRACKER = new RegExp(
  `(^|\\.)(${TRACKER_HOSTS.map((host) => host.replaceAll(".", "\\.")).join("|")})$`,
);

export const isTracker = (url: URL) => TRACKER.test(url.hostname);

// ---------------------------------------------------------------------------
// Classifying responses
// ---------------------------------------------------------------------------

function kindOf(contentType: string, resourceType: string): NetworkKind | null {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  if (/ndjson|jsonl|json-seq|jsonlines/.test(type)) return "ndjson";
  if (type === "application/feed+json" || /(rss|atom)\+xml/.test(type)) return "feed";
  if (/[/+]json$/.test(type)) return "json";
  if (type === "text/x-component") return "rsc";
  if (type === "text/x-script" || type === "text/x-turbo") return "turbo-stream";
  if (type === "text/remix-deferred") return "remix-deferred";
  if (type === "text/event-stream") return "sse";
  if (type === "text/calendar") return "ical";
  if (type === "text/csv") return "csv";
  // XML documents are data when a script asked for them (not stylesheets, SVG, ...).
  if (/[/+]xml$/.test(type) && (resourceType === "fetch" || resourceType === "xhr")) return "xml";
  return null;
}

interface GraphqlRequest {
  query?: string;
  operationName?: string;
  variables?: Record<string, unknown>;
  persistedQuery?: { sha256Hash: string; version?: number };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function persistedOf(extensions: unknown): GraphqlRequest["persistedQuery"] {
  const persisted = isObject(extensions) ? extensions.persistedQuery : undefined;
  if (!isObject(persisted) || typeof persisted.sha256Hash !== "string") return undefined;
  return {
    sha256Hash: persisted.sha256Hash,
    ...(typeof persisted.version === "number" ? { version: persisted.version } : {}),
  };
}

/** The GraphQL operation in a request (a POST body or GET parameters), if it is one. */
function graphqlOf(method: string, url: URL, postData: string | null): GraphqlRequest | null {
  let fields: Record<string, unknown>;
  if (method === "POST" && postData) {
    try {
      const body = JSON.parse(postData) as unknown;
      if (!isObject(body)) return null; // Batched operations stay plain JSON requests.
      fields = body;
    } catch {
      return null;
    }
  } else if (method === "GET") {
    const params = url.searchParams;
    const parse = (name: string) => {
      const value = params.get(name);
      if (value === null) return undefined;
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return undefined;
      }
    };
    fields = {
      query: params.get("query") ?? undefined,
      operationName: params.get("operationName") ?? undefined,
      variables: parse("variables"),
      extensions: parse("extensions"),
    };
  } else {
    return null;
  }
  const persistedQuery = persistedOf(fields.extensions);
  const query = typeof fields.query === "string" ? fields.query : undefined;
  if (!query && !persistedQuery) return null;
  if (query && !/^\s*(query|mutation|subscription|fragment|\{)/.test(query)) return null;
  return {
    ...(query ? { query } : {}),
    ...(typeof fields.operationName === "string" ? { operationName: fields.operationName } : {}),
    ...(isObject(fields.variables) ? { variables: fields.variables } : {}),
    ...(persistedQuery ? { persistedQuery } : {}),
  };
}

// ---------------------------------------------------------------------------
// Turning a call into a definition
// ---------------------------------------------------------------------------

/** Headers the browser manages; a definition never needs to repeat them. */
const BROWSER_HEADERS = new Set([
  "accept-encoding",
  "accept-language",
  "cache-control",
  "connection",
  "content-length",
  "dnt",
  "host",
  "if-modified-since",
  "if-none-match",
  "origin",
  "pragma",
  "priority",
  "purpose",
  "referer",
  "te",
  "upgrade-insecure-requests",
  "user-agent",
]);

/** Headers that carry credentials or session state: left out, and listed as withheld. */
const SECRET_HEADER =
  /^(cookie|authorization|proxy-authorization)$|auth|token|csrf|xsrf|session|secret|api-?key|signature/i;

function replayHeaders(
  headers: Record<string, string>,
  bodyType: string | undefined,
): { keep: Record<string, string>; withheld: string[] } {
  const keep: Record<string, string> = {};
  const withheld: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (lower.startsWith(":") || lower.startsWith("sec-") || BROWSER_HEADERS.has(lower)) continue;
    if (SECRET_HEADER.test(lower)) {
      withheld.push(name);
      continue;
    }
    if (lower === "accept" && /^\*\/\*$|^text\/html/.test(value)) continue;
    // Structured bodies set their own content type.
    if (lower === "content-type" && bodyType !== "text") continue;
    keep[name] = value;
  }
  return { keep, withheld };
}

const templateSafe = (url: string) => url.replace(/[{}]/g, (char) => encodeURIComponent(char));

function slugOf(url: URL, kind: NetworkKind, operation: string | undefined): string {
  const base = operation
    ? `${url.hostname}-${operation}`
    : `${url.hostname}${url.pathname}`.replace(/\.(json|data)$/, "");
  const slug = base
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)
    .replace(/-$/, "");
  return slug || kind;
}

function sourceFor(
  kind: NetworkKind,
  url: string,
  graphql: GraphqlRequest | null,
  method: string,
): SourceDefinition {
  if (graphql) {
    const target = new URL(url);
    if (method === "GET") {
      for (const name of ["query", "operationName", "variables", "extensions"]) {
        target.searchParams.delete(name);
      }
    }
    return {
      type: "graphql",
      url: templateSafe(target.href),
      ...(graphql.query ? { query: graphql.query } : {}),
      ...(graphql.operationName ? { operationName: graphql.operationName } : {}),
      ...(graphql.variables ? { queryVariables: graphql.variables as Record<string, never> } : {}),
      ...(graphql.persistedQuery ? { persistedQuery: graphql.persistedQuery } : {}),
    };
  }
  const safe = templateSafe(url);
  switch (kind) {
    case "rsc":
      return { type: "rsc", url: safe, mode: "standalone", select: "root" };
    case "ndjson":
      return { type: "json", url: safe, format: "ndjson" };
    case "sse":
      return { type: "sse", url: safe };
    case "feed":
      return { type: "feed", url: safe };
    case "ical":
      return { type: "ical", url: safe };
    case "csv":
      return { type: "csv", url: safe };
    case "xml":
      return { type: "text", url: safe };
    default:
      // json, turbo-stream, remix-deferred: the json source decodes by content type.
      return { type: "json", url: safe };
  }
}

interface Captured {
  order: number;
  method: string;
  url: string;
  resourceType: string;
  status: number;
  statusText: string;
  contentType: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  postData: string | null;
  body: string;
  durationMs: number | null;
}

const withoutPseudo = (headers: Record<string, string>) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !name.startsWith(":")));

/** A fetch that answers the definition's first request with the captured response. */
function replayOnce(call: Captured): FetchLike {
  let served = false;
  return async (input) => {
    if (served) return new Response("not captured", { status: 404 });
    served = true;
    const response = new Response(call.body, {
      status: call.status >= 200 && call.status < 300 ? call.status : 200,
      headers: { "content-type": call.contentType || "application/json" },
    });
    Object.defineProperty(response, "url", { value: input });
    return response;
  };
}

async function describeCall(call: Captured, pageUrl: URL, id: string): Promise<NetworkCall> {
  const contentKind = kindOf(call.contentType, call.resourceType)!;
  const url = new URL(call.url);
  const graphql = contentKind === "json" ? graphqlOf(call.method, url, call.postData) : null;
  const kind: NetworkKind = graphql ? "graphql" : contentKind;

  const sentBody =
    call.postData && call.method !== "GET" && call.method !== "HEAD"
      ? toRequestBody(call.postData, call.requestHeaders["content-type"])
      : undefined;
  // A graphql source builds its own body; it POSTs unless told otherwise.
  const body = graphql ? undefined : sentBody;
  const method = graphql ? (call.method === "POST" ? undefined : call.method) : call.method;
  const { keep, withheld } = replayHeaders(call.requestHeaders, body?.type);
  const request: RequestDefinition = {
    ...(method && (method !== "GET" || graphql) ? { method } : {}),
    ...(body ? { body } : {}),
    ...(Object.keys(keep).length > 0 ? { headers: keep } : {}),
  };
  const sameSite = url.host === pageUrl.host;
  const definition: ScraperDefinition = {
    name: slugOf(url, kind, graphql?.operationName),
    description: `${graphql ? `The ${graphql.operationName ?? "GraphQL"} operation` : `${call.method} ${sameSite ? url.pathname : url.href}`}, captured while ${pageUrl.href} loaded in a browser: the whole response.`,
    source: {
      ...sourceFor(kind, call.url, graphql, call.method),
      ...(Object.keys(request).length > 0 ? { request } : {}),
    } as SourceDefinition,
    extract: {},
    example: null,
  };

  // ScrapeLoom decodes the response (turbo-stream, RSC, events, feeds, ...).
  let decoded: unknown;
  let ok = false;
  try {
    decoded = await run(definition, { fetch: replayOnce(call), validateOutput: false });
    ok = true;
  } catch {
    // Shown raw: it is still searchable.
  }
  const text = ok ? toPrettyJson(decoded) : formatBody(call.body, call.contentType).text;
  if (ok) definition.example = trim(decoded) as ScraperDefinition["example"];

  let suggestions: InspectSuggestion[] = [];
  if (call.status < 400 && kind !== "sse") {
    try {
      const report = await inspect(
        { content: call.body, url: call.url, contentType: call.contentType },
        {
          limit: SUGGESTIONS_PER_CALL,
          ...(call.method !== "GET"
            ? { request: { method: call.method, ...(sentBody ? { body: sentBody } : {}) } }
            : {}),
        },
      );
      suggestions = report.suggestions.map((suggestion) => withHeaders(suggestion, keep));
    } catch {
      // No suggestions for this response.
    }
  }

  return {
    id,
    kind,
    method: call.method,
    url: call.url,
    resourceType: call.resourceType,
    status: call.status,
    statusText: call.statusText,
    contentType: call.contentType,
    requestHeaders: call.requestHeaders,
    responseHeaders: call.responseHeaders,
    postData: call.postData,
    graphql: graphql
      ? { operationName: graphql.operationName ?? null, persisted: !!graphql.persistedQuery }
      : null,
    bytes: call.body.length,
    durationMs: call.durationMs,
    summary: ok ? describe(decoded) : "",
    text,
    language: ok ? "json" : formatBody(call.body, call.contentType).language,
    definition,
    withheld,
    suggestions,
  };
}

/** Adds the replayed headers to a suggestion's source (they may matter, e.g. `Accept`). */
function withHeaders(
  suggestion: InspectSuggestion,
  headers: Record<string, string>,
): InspectSuggestion {
  if (Object.keys(headers).length === 0) return suggestion;
  const source = suggestion.definition.source as SourceDefinition & { request?: RequestDefinition };
  return {
    ...suggestion,
    definition: {
      ...suggestion.definition,
      source: {
        ...source,
        request: { ...source.request, headers: { ...headers, ...source.request?.headers } },
      } as SourceDefinition,
    },
  };
}

/** Keeps examples small: long arrays and strings are cut. */
function trim(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.slice(0, 3).map((item) => trim(item, depth + 1));
  if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (!isObject(value)) return value ?? null;
  if (depth > 6) return "…";
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 40)
      .map(([key, item]) => [key, trim(item, depth + 1)]),
  );
}

// ---------------------------------------------------------------------------
// Capturing
// ---------------------------------------------------------------------------

/**
 * Splits a `Cookie` header into cookies for the page's origin. Playwright
 * ignores a Cookie header passed to `route.continue()`, so they go into the
 * context's cookie store (and are sent on the page's same-site requests).
 */
function cookiesFromHeader(header: string, pageUrl: URL) {
  return header.split(";").flatMap((pair) => {
    const eq = pair.indexOf("=");
    const name = (eq === -1 ? "" : pair.slice(0, eq)).trim();
    if (!name) return [];
    return [{ name, value: pair.slice(eq + 1).trim(), url: `${pageUrl.origin}/` }];
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function race<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([promise, sleep(ms).then(() => fallback)]);
}

export async function captureNetwork(
  options: NetworkRequest & { url: string },
  signal: AbortSignal,
): Promise<NetworkResult> {
  let pageUrl: URL;
  try {
    pageUrl = new URL(options.url);
  } catch {
    throw new NetworkCaptureError("INVALID_URL", `Invalid URL: ${options.url}`);
  }
  if (pageUrl.protocol !== "http:" && pageUrl.protocol !== "https:") {
    throw new NetworkCaptureError("INVALID_URL", `Unsupported protocol "${pageUrl.protocol}"`);
  }

  const { browser, userAgent } = await getBrowser();
  const context = await browser.newContext({ userAgent, viewport: { width: 1366, height: 900 } });
  const abort = () => void context.close().catch(() => {});
  signal.addEventListener("abort", abort, { once: true });

  try {
    const headers = Object.entries(options.headers).map(
      ([name, value]) => [name.toLowerCase(), value] as const,
    );
    // One at a time: Chromium rejects a whole batch when one cookie is invalid.
    for (const [, value] of headers.filter(([name]) => name === "cookie")) {
      for (const cookie of cookiesFromHeader(value, pageUrl)) {
        await context.addCookies([cookie]).catch(() => {});
      }
    }
    let blocked = 0;
    if (options.blockTrackers) {
      await context.route(isTracker, (route) => {
        blocked++;
        return route.abort("blockedbyclient");
      });
    }
    const page = await context.newPage();

    // The page request carries the custom headers (not third-party subresources, so an
    // Authorization header doesn't leak) and, for a non-GET page, its method and body:
    // a browser navigation is a GET, so the first request is rewritten.
    const pageHeaders = headers.filter(([name]) => name !== "cookie");
    const method = methodOf(options.request);
    if (pageHeaders.length > 0 || method !== "GET") {
      await page.route(
        (url) => url.href === pageUrl.href,
        async (route) => {
          const sent = { ...(await route.request().allHeaders()) };
          for (const [name, value] of pageHeaders) sent[name] = value;
          if (hasBody(options.request) && options.request.contentType) {
            sent["content-type"] = options.request.contentType;
          } else if (hasBody(options.request) && !sent["content-type"]) {
            const body = toRequestBody(options.request.body, undefined);
            if (body.type === "json") sent["content-type"] = "application/json";
          }
          await route.continue({
            headers: withoutPseudo(sent),
            ...(method !== "GET" ? { method } : {}),
            ...(hasBody(options.request) ? { postData: options.request.body } : {}),
          });
        },
        { times: 1 },
      );
    }

    const started = performance.now();
    const inflight = new Set<Request>();
    const order = new Map<Request, number>();
    const pending: Promise<Captured | null>[] = [];
    let lastActivity = started;
    let dropped = 0;

    page.on("request", (request) => {
      order.set(request, order.size);
      inflight.add(request);
      lastActivity = performance.now();
    });
    const settle = (request: Request) => {
      inflight.delete(request);
      lastActivity = performance.now();
    };
    page.on("requestfinished", settle);
    page.on("requestfailed", settle);
    page.on("response", (response) => {
      if (!capturable(response)) return;
      if (pending.length >= MAX_CALLS) {
        dropped++;
        return;
      }
      pending.push(collect(response, order.get(response.request()) ?? order.size));
    });

    try {
      await page.goto(pageUrl.href, { waitUntil: "commit", timeout: MAX_MS });
    } catch (error) {
      signal.throwIfAborted();
      throw new NetworkCaptureError(
        "NAVIGATION_FAILED",
        error instanceof Error ? error.message.split("\n")[0]! : String(error),
        { cause: error },
      );
    }

    let reachedIdle = false;
    let scrolls = options.scroll ? 3 : 0;
    let lastHeight = -1;
    while (performance.now() - started < MAX_MS) {
      signal.throwIfAborted();
      const now = performance.now();
      if (inflight.size === 0 && now - lastActivity >= IDLE_MS) {
        if (scrolls === 0) {
          reachedIdle = true;
          break;
        }
        // Lazy lists and infinite scroll load more when the bottom comes into view;
        // stop once the page no longer grows.
        scrolls--;
        const height = await page
          .evaluate(() => {
            window.scrollTo(0, document.documentElement.scrollHeight);
            return document.documentElement.scrollHeight;
          })
          .catch(() => lastHeight);
        if (height === lastHeight) scrolls = 0;
        lastHeight = height;
        lastActivity = performance.now() - IDLE_MS / 2;
      }
      await sleep(100);
    }
    const durationMs = Math.round(performance.now() - started);

    const [screenshot, rendered, settled] = await Promise.all([
      page
        .screenshot({ type: "jpeg", quality: 70, timeout: BODY_GRACE_MS })
        .then((buffer) => `data:image/jpeg;base64,${buffer.toString("base64")}`)
        .catch(() => null),
      race(
        page.content().then((html) => ({
          html: html.slice(0, MAX_RENDERED_CHARS),
          truncated: html.length > MAX_RENDERED_CHARS,
        })),
        BODY_GRACE_MS,
        null,
      ).catch(() => null),
      Promise.all(pending.map((p) => race(p, BODY_GRACE_MS, null))),
    ]);
    const captured = settled
      .filter((call): call is Captured => call !== null)
      .sort((a, b) => a.order - b.order);
    const calls: NetworkCall[] = [];
    for (const [index, call] of captured.entries()) {
      signal.throwIfAborted();
      calls.push(await describeCall(call, pageUrl, `network-${index}`));
    }

    return {
      url: pageUrl.href,
      durationMs,
      reachedIdle,
      totalRequests: order.size,
      screenshot,
      calls,
      dropped,
      blocked,
      rendered,
    };
  } finally {
    signal.removeEventListener("abort", abort);
    await context.close().catch(() => {});
  }
}

function capturable(response: Response): boolean {
  const status = response.status();
  if (status === 204 || (status >= 300 && status < 400)) return false;
  const request = response.request();
  if (request.method() === "OPTIONS") return false;
  return kindOf(response.headers()["content-type"] ?? "", request.resourceType()) !== null;
}

async function collect(response: Response, order: number): Promise<Captured | null> {
  const request = response.request();
  try {
    const [requestHeaders, responseHeaders, buffer] = await Promise.all([
      request.allHeaders(),
      response.allHeaders(),
      response.body(),
    ]);
    if (buffer.byteLength > MAX_BODY_BYTES) return null;
    const { responseEnd } = request.timing();
    return {
      order,
      method: request.method(),
      url: request.url(),
      resourceType: request.resourceType(),
      status: response.status(),
      statusText: response.statusText(),
      contentType: responseHeaders["content-type"] ?? "",
      requestHeaders: withoutPseudo(requestHeaders),
      responseHeaders: withoutPseudo(responseHeaders),
      postData: request.postData(),
      body: buffer.toString("utf8"),
      durationMs: responseEnd >= 0 ? Math.round(responseEnd) : null,
    };
  } catch {
    // The body is gone (the page navigated, the request was aborted, ...).
    return null;
  }
}
