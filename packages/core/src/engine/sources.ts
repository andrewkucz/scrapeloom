import { discoverEmbedded, discoverEmbeddedInScript } from "../embedded/discover.ts";
import {
  errorMessage,
  ScraperDefinitionError,
  ScraperFetchError,
  ScraperSourceError,
} from "../errors/index.ts";
import { detectDelimiter, parseCsv } from "../formats/csv.ts";
import { parseFeed } from "../formats/feed.ts";
import { parseICalendar, unfoldBytes } from "../formats/ical.ts";
import { createEventStreamWatcher, parseEventStream, resolveStreamFormat } from "../formats/sse.ts";
import { parseSitemap, type SitemapEntry } from "../formats/sitemap.ts";
import { isMissing, isTruthy, materialize } from "../extract/context.ts";
import { evaluate } from "../extract/evaluate.ts";
import { evaluateJsonata } from "../extract/jsonata.ts";
import type { Scope } from "../extract/scope.ts";
import { selectCandidates, selectRsc } from "../extract/select.ts";
import { documentBaseUrl, isHttpUrl, linkTarget, resolveUrl } from "../extract/urls.ts";
import { parseDevalueBody } from "../formats/devalue.ts";
import { parseRemixDeferredBody } from "../formats/remix-deferred.ts";
import { parseTextXScriptTurboStreamBody } from "../formats/turbo-stream.ts";
import { toPlainData } from "../formats/plain.ts";
import { loadHtml, loadXml } from "../html/load.ts";
import {
  defaultHeaders,
  type FetchedResponse,
  performRequest,
  type PreparedRequest,
} from "../http/fetch.ts";
import { headerCharset } from "../http/charset.ts";
import { parseLinkHeader } from "../http/link-header.ts";
import { isSensitiveHeader, redactHeaders, redactUrl } from "../http/redact.ts";
import { looksLikeFlight } from "../rsc/flight.ts";
import { expandUriTemplate } from "../templates/uri-template.ts";
import type {
  DynamicValue,
  EmbeddedKind,
  Extractor,
  GraphqlSourceDefinition,
  JsonSourceDefinition,
  RequestDefinition,
  SitemapSourceDefinition,
  SourceDefinition,
} from "../types/definition.ts";
import { rootNode, rscPayload, reportSkipped, type SourceDocument } from "./document.ts";
import { addDiagnostic } from "./state.ts";

/** A source whose URL may already be resolved (for `follow` with an extracted URL). */
export type ResolvedSource = SourceDefinition & {
  /** An already-resolved absolute URL (e.g. extracted by `follow`); skips template expansion. */
  resolvedUrl?: string;
  /** Base URL for relative template expansions (the referring document, inside `follow`). */
  relativeTo?: string;
  /**
   * URL of the document `resolvedUrl` was extracted from. Content-chosen URLs on
   * another origin are fetched without the definition's sensitive headers.
   */
  foundOn?: string;
};

/** Evaluates a source's `variables` against `context` and merges them over `base`. */
export async function sourceVariables(
  definitions: Record<string, Extractor> | undefined,
  context: unknown,
  base: Record<string, unknown>,
  scope: Scope,
): Promise<Record<string, unknown>> {
  const variables = { ...base };
  if (!definitions) return variables;
  for (const [name, extractor] of Object.entries(definitions)) {
    const value = materialize(
      await evaluate(extractor, context, { ...scope, path: `${scope.path}{${name}}` }),
    );
    if (!isMissing(value)) variables[name] = value;
    else delete variables[name];
  }
  return variables;
}

/**
 * Loads a source (all of its pages) and runs `extract` on each page's
 * document, combining page results per the pagination policy.
 */
export async function withSourcePages(
  source: ResolvedSource,
  variables: Record<string, unknown>,
  scope: Scope,
  extract: (doc: SourceDocument, page: number) => Promise<unknown>,
): Promise<unknown> {
  const pagination = source.pagination;
  if (!pagination) {
    const doc = await loadDocument(source, variables, source.resolvedUrl, scope, 1, source.foundOn);
    return extract(doc, 1);
  }

  if (source.resolvedUrl !== undefined && pagination.type !== "next") {
    throw new ScraperDefinitionError(
      `"${pagination.type}" pagination needs a URL template; it cannot be used with an extracted URL`,
      [{ pointer: "", message: "increment/cursor pagination requires a template URL" }],
      { scraper: scope.state.scraper, path: scope.path },
    );
  }

  const maxPages = Math.max(1, pagination.maxPages ?? 10);
  const stopWhenEmpty = pagination.stopWhenEmpty ?? true;
  const results: unknown[] = [];
  const seen = new Set<string>();
  const pageVariables = { ...variables };
  if (pagination.type === "increment") pageVariables[pagination.variable] = pagination.start ?? 1;
  // The cursor is unset on the first request, even if an input has the same name.
  if (pagination.type === "cursor") delete pageVariables[pagination.variable];
  let nextUrl = source.resolvedUrl;
  let foundOn = source.foundOn;
  let stopReason = `reached maxPages (${maxPages})`;

  for (let page = 1; page <= maxPages; page++) {
    const doc = await loadDocument(source, pageVariables, nextUrl, scope, page, foundOn);
    const pageScope: Scope = { ...scope, doc, page, path: `${scope.path}<page ${page}>` };
    // A repeated page means a loop: the same final URL for `next` links, and
    // for increment/cursor (whose pages may share a URL, e.g. GraphQL or POST)
    // the same final URL *and* the same response body. That also catches
    // redirects back to page 1 and page variables the request ignores.
    const pageKey = pagination.type === "next" ? doc.url : `${doc.url}\n${fingerprint(doc.text)}`;
    if (seen.has(pageKey)) {
      stopReason = `page ${page} repeated ${doc.safeUrl}`;
      break;
    }
    seen.add(pageKey);

    const result = await extract(doc, page);
    if (stopWhenEmpty && isMissing(result)) {
      stopReason = `page ${page} was empty`;
      break;
    }
    results.push(result);
    if (page === maxPages) break;

    if (pagination.stopWhen) {
      if (isTruthy(await evaluate(pagination.stopWhen, doc.root, pageScope))) {
        stopReason = `stopWhen matched on page ${page}`;
        break;
      }
    }

    if (pagination.type === "next") {
      const next = materialize(await evaluate(pagination.next, doc.root, pageScope));
      const target = linkTarget(next);
      const url = target === undefined ? undefined : resolveUrl(target, doc.baseUrl);
      // `javascript:`, `mailto:`, `#` placeholders and the like end pagination.
      if (!url || !isHttpUrl(url)) {
        stopReason = `no next page URL on page ${page}`;
        break;
      }
      nextUrl = url;
      foundOn = doc.url;
    } else if (pagination.type === "increment") {
      pageVariables[pagination.variable] =
        (pageVariables[pagination.variable] as number) + (pagination.step ?? 1);
    } else {
      const cursor = materialize(await evaluate(pagination.cursor, doc.root, pageScope));
      if (isMissing(cursor)) {
        stopReason = `no cursor on page ${page}`;
        break;
      }
      pageVariables[pagination.variable] = cursor;
    }
  }

  addDiagnostic(scope.state, {
    level: "info",
    code: "PAGINATION_STOPPED",
    message: `Pagination stopped after ${results.length} page(s): ${stopReason}`,
    path: scope.path,
  });

  if (pagination.combine === "pages") return results;
  return results.flatMap((result) => (Array.isArray(result) ? result : [result]));
}

/** Fetches and parses one document (for sitemaps: every sitemap reachable from it). */
export async function loadDocument(
  source: ResolvedSource,
  variables: Record<string, unknown>,
  resolvedUrl: string | undefined,
  scope: Scope,
  page: number,
  foundOn?: string,
): Promise<SourceDocument> {
  let url = resolvedUrl ?? expandUriTemplate(source.url, variables);
  // Relative template expansions (inside `follow`) resolve against the referring document.
  if (resolvedUrl === undefined && source.relativeTo)
    url = resolveUrl(url, source.relativeTo) ?? url;
  if (source.type === "ical") url = webcalToHttps(url);
  const doc = await fetchDocument(
    source,
    url,
    variables,
    scope,
    page,
    resolvedUrl === undefined ? undefined : foundOn,
  );
  if (source.type === "sitemap" && source.recurse !== false) {
    await expandSitemaps(doc, source, variables, scope, page);
  }
  return doc;
}

async function fetchDocument(
  source: SourceDefinition,
  url: string,
  variables: Record<string, unknown>,
  scope: Scope,
  page: number,
  foundOn?: string,
): Promise<SourceDocument> {
  const state = scope.state;
  const requestScope: Scope = { ...scope, page };
  const prepared = await prepareRequest(
    source,
    url,
    variables,
    requestScope,
    foundOn !== undefined && !sameOrigin(url, foundOn),
  );

  // Shared only between requests that are identical in every respect that
  // affects the outcome: method, URL, headers, and request policy (status
  // acceptance, bot detection, retries, timeout, RequestInit fields).
  const cacheKey =
    prepared.body === undefined && (prepared.method === "GET" || prepared.method === "HEAD")
      ? JSON.stringify([
          prepared.method,
          prepared.url,
          [...prepared.headers],
          requestPolicy(prepared.definition),
          // An event stream is only read up to its stop conditions.
          source.type === "sse"
            ? [source.format, source.data, source.maxEvents, source.until, source.done]
            : null,
        ])
      : undefined;
  let responsePromise = cacheKey ? state.responses.get(cacheKey) : undefined;
  if (!responsePromise) {
    responsePromise = performRequest(state, prepared);
    if (cacheKey) {
      state.responses.set(cacheKey, responsePromise);
      responsePromise.catch(() => state.responses.delete(cacheKey));
    }
  }
  const response = await responsePromise;
  return parseDocument(source, response, { ...scope, page });
}

/**
 * Follows a sitemap index (or robots.txt `Sitemap:` lines) breadth-first and
 * concatenates the entries of every sitemap reached, up to `maxSitemaps`.
 * Child sitemaps that fail with an HTTP error are skipped with a diagnostic.
 */
async function expandSitemaps(
  doc: SourceDocument,
  source: SitemapSourceDefinition,
  variables: Record<string, unknown>,
  scope: Scope,
  page: number,
): Promise<void> {
  const max = Math.max(1, source.maxSitemaps ?? 50);
  const entries = [...(doc.root as SitemapEntry[])];
  const childrenOf = (parent: SourceDocument) =>
    ((parent.cache.get("sitemaps") as { loc: string }[] | undefined) ?? []).map(({ loc }) => ({
      loc,
      foundOn: parent.url,
    }));
  const queue = childrenOf(doc);
  const seen = new Set([doc.url]);
  let fetched = 1;
  while (queue.length > 0 && fetched < max) {
    const { loc, foundOn } = queue.shift()!;
    if (seen.has(loc) || !isHttpUrl(loc)) continue;
    seen.add(loc);
    fetched++;
    let child: SourceDocument;
    try {
      // Sitemap URLs come from the content: other origins get no credentials.
      child = await fetchDocument(source, loc, variables, scope, page, foundOn);
    } catch (error) {
      // One broken child sitemap (HTTP error, timeout, block page, bad XML) is skipped;
      // cancellation and the request limit still end the run.
      const fatal =
        error instanceof ScraperFetchError &&
        (error.code === "ABORTED" || error.code === "REQUEST_LIMIT_EXCEEDED");
      if (fatal || !(error instanceof ScraperFetchError || error instanceof ScraperSourceError)) {
        throw error;
      }
      addDiagnostic(scope.state, {
        level: "warning",
        code: "SITEMAP_SKIPPED",
        message: `Skipped sitemap ${redactUrl(loc)}: ${error.message}`,
        path: scope.path,
        url: redactUrl(loc),
      });
      continue;
    }
    entries.push(...(child.root as SitemapEntry[]));
    queue.push(...childrenOf(child));
  }
  const remaining = new Set(queue.map(({ loc }) => loc).filter((loc) => !seen.has(loc))).size;
  if (remaining > 0) {
    addDiagnostic(scope.state, {
      level: "warning",
      code: "LIMIT_REACHED",
      message: `Stopped after ${max} sitemaps (maxSitemaps); ${remaining} more were not fetched`,
      path: scope.path,
      url: doc.safeUrl,
    });
  }
  doc.root = entries;
}

async function prepareRequest(
  source: SourceDefinition,
  url: string,
  variables: Record<string, unknown>,
  scope: Scope,
  withholdCredentials = false,
): Promise<PreparedRequest> {
  const definition = mergeRequests(scope.state.definition.definition.request, source.request);
  const profile =
    source.type === "rsc" && source.mode === "standalone" ? "rsc-standalone" : source.type;
  const headers = defaultHeaders(profile);

  const withheld: string[] = [];
  for (const [name, value] of Object.entries(definition.headers ?? {})) {
    if (withholdCredentials && (typeof value !== "string" || isSensitiveHeader(name))) {
      withheld.push(name);
      continue;
    }
    if (typeof value === "string") {
      headers.set(name, value);
    } else {
      const computed = await evaluateJsonata(value.jsonata, variables, scope);
      if (!isMissing(computed)) headers.set(name, String(computed));
    }
  }
  if (withheld.length > 0) {
    addDiagnostic(scope.state, {
      level: "info",
      code: "CREDENTIALS_WITHHELD",
      message: `Did not send ${withheld.join(", ")} to ${redactUrl(url)}: the URL came from page content and is on another origin`,
      path: scope.path,
      url: redactUrl(url),
    });
  }

  let body: string | URLSearchParams | undefined;
  const bodyDefinition = definition.body;
  if (source.type === "graphql") {
    const graphql = await graphqlPayload(source, variables, scope);
    const method = (definition.method ?? "POST").toUpperCase();
    if (method === "GET") {
      const target = new URL(url);
      for (const [key, value] of Object.entries(graphql)) {
        target.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
      }
      url = target.href;
    } else {
      body = JSON.stringify(graphql);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    }
    return {
      url,
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      definition,
      acceptProfile: profile,
    };
  }
  if (bodyDefinition) {
    const value =
      bodyDefinition.jsonata !== undefined
        ? await evaluateJsonata(bodyDefinition.jsonata, variables, scope)
        : bodyDefinition.value;
    if (bodyDefinition.type === "json") {
      body = JSON.stringify(value ?? null);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    } else if (bodyDefinition.type === "form") {
      const params = new URLSearchParams();
      for (const [key, item] of Object.entries((value ?? {}) as Record<string, unknown>)) {
        for (const entry of Array.isArray(item) ? item : [item]) {
          if (entry !== undefined && entry !== null) params.append(key, String(entry));
        }
      }
      body = params;
    } else {
      body =
        value === undefined || value === null
          ? ""
          : typeof value === "string"
            ? value
            : JSON.stringify(value);
      if (!headers.has("content-type"))
        headers.set("content-type", bodyDefinition.contentType ?? "text/plain;charset=UTF-8");
    }
  }

  return {
    url,
    method: (definition.method ?? (body === undefined ? "GET" : "POST")).toUpperCase(),
    headers,
    ...(body === undefined ? {} : { body }),
    definition,
    acceptProfile: profile,
    ...(source.type === "sse"
      ? { stream: (mediaType: string) => createEventStreamWatcher(source, mediaType) }
      : {}),
  };
}

/** `webcal:` / `webcals:` calendar subscription links are fetched over HTTPS. */
export function webcalToHttps(url: string): string {
  return url.replace(/^webcals?:\/\//i, "https://");
}

function baseDocument(source: SourceDefinition, response: FetchedResponse): SourceDocument {
  return {
    sourceType: source.type,
    url: response.url,
    safeUrl: redactUrl(response.url),
    baseUrl: response.url,
    response: {
      url: redactUrl(response.url),
      status: response.status,
      headers: redactHeaders(response.headers),
      contentType: response.contentType,
      // Parsed from the raw header: these URLs are followed (`next` pagination on `rel="next"`).
      links: parseLinkHeader(response.headers.get("link"), response.url),
    },
    text: response.text(),
    root: undefined,
    cache: new Map(),
  };
}

async function parseDocument(
  source: SourceDefinition,
  response: FetchedResponse,
  scope: Scope,
): Promise<SourceDocument> {
  const doc = baseDocument(source, response);
  const docScope: Scope = { ...scope, doc };
  const sourceError = (message: string, code: "PARSE_FAILED" | "DATA_NOT_FOUND", cause?: unknown) =>
    new ScraperSourceError(message, code, {
      scraper: scope.state.scraper,
      url: doc.safeUrl,
      sourceType: source.type,
      ...(cause === undefined ? {} : { cause }),
    });

  switch (source.type) {
    case "html": {
      doc.$ = loadHtml(doc.text);
      doc.baseUrl = documentBaseUrl(doc.$, doc.url);
      doc.root = rootNode(doc);
      return doc;
    }
    case "xml": {
      doc.$ = loadXml(doc.text);
      doc.root = rootNode(doc);
      return doc;
    }
    case "text":
      doc.root = doc.text;
      return doc;
    case "graphql": {
      let body: unknown;
      try {
        body = decodeJsonBody(doc.text, response.mediaType, "json");
      } catch (cause) {
        throw sourceError(
          `Failed to parse GraphQL response from ${doc.safeUrl}: ${errorMessage(cause)}`,
          "PARSE_FAILED",
          cause,
        );
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw sourceError(
          `Not a GraphQL response from ${doc.safeUrl}: expected an object with "data"`,
          "PARSE_FAILED",
        );
      }
      const { data, errors } = body as { data?: unknown; errors?: unknown };
      const list = Array.isArray(errors) ? errors : [];
      if (list.length > 0 && source.errors !== "ignore") {
        const summary = list
          .slice(0, 3)
          .map((error) => truncate(graphqlErrorMessage(error), 200))
          .join("; ");
        if (data === undefined || data === null) {
          throw new ScraperSourceError(
            `GraphQL request to ${doc.safeUrl} failed: ${summary}`,
            "GRAPHQL_ERROR",
            {
              scraper: scope.state.scraper,
              url: doc.safeUrl,
              sourceType: source.type,
            },
          );
        }
        addDiagnostic(scope.state, {
          level: "warning",
          code: "GRAPHQL_ERRORS",
          message: `GraphQL response from ${doc.safeUrl} has partial data and ${list.length} error(s): ${summary}`,
          path: scope.path,
          url: doc.safeUrl,
        });
      }
      doc.root = data ?? null;
      return doc;
    }
    case "sitemap": {
      try {
        const parsed = parseSitemap(doc.text, doc.url);
        doc.root = parsed.entries;
        doc.cache.set("sitemaps", parsed.sitemaps);
      } catch (cause) {
        throw sourceError(
          `Failed to parse sitemap ${doc.safeUrl}: ${errorMessage(cause)}`,
          "PARSE_FAILED",
          cause,
        );
      }
      return doc;
    }
    case "feed": {
      try {
        doc.root = parseFeed(doc.text, doc.url);
      } catch (cause) {
        throw sourceError(
          `Failed to parse feed ${doc.safeUrl}: ${errorMessage(cause)}`,
          "PARSE_FAILED",
          cause,
        );
      }
      return doc;
    }
    case "csv": {
      const delimiter =
        source.delimiter ??
        (response.mediaType === "text/tab-separated-values" || /\.tsv(?:$|[?#])/i.test(doc.url)
          ? "\t"
          : detectDelimiter(doc.text));
      try {
        doc.root = parseCsv(doc.text, {
          delimiter,
          ...(source.header !== undefined ? { header: source.header } : {}),
          ...(source.columns ? { columns: source.columns } : {}),
        });
      } catch (cause) {
        throw sourceError(
          `Failed to parse CSV from ${doc.safeUrl}: ${errorMessage(cause)}`,
          "PARSE_FAILED",
          cause,
        );
      }
      return doc;
    }
    case "sse": {
      const auto = source.format === undefined || source.format === "auto";
      if (auto && (isJsonMedia(response.mediaType) || response.mediaType.includes("html"))) {
        throw new ScraperSourceError(
          `Expected an event stream from ${doc.safeUrl}, got ${response.mediaType}${doc.text.trim() ? `: ${truncate(doc.text.trim().replace(/\s+/g, " "), 200)}` : ""} (set "format": "event-stream" to parse it anyway)`,
          "UNSUPPORTED_CONTENT_TYPE",
          { scraper: scope.state.scraper, url: doc.safeUrl, sourceType: source.type },
        );
      }
      const format = resolveStreamFormat(source.format, response.mediaType);
      // Event streams are always UTF-8 (a BOM is ignored).
      doc.text = new TextDecoder("utf-8").decode(response.bytes);
      let result: ReturnType<typeof parseEventStream>;
      try {
        result = parseEventStream(
          doc.text,
          { ...source, format },
          response.incomplete === undefined,
        );
      } catch (cause) {
        throw sourceError(
          `Failed to parse event stream from ${doc.safeUrl}: ${errorMessage(cause)}`,
          "PARSE_FAILED",
          cause,
        );
      }
      doc.root = result.events;
      const count = `${result.events.length} event(s)`;
      if (response.incomplete !== undefined) {
        addDiagnostic(scope.state, {
          level: "warning",
          code: "STREAM_INCOMPLETE",
          message: `Stopped reading the stream from ${doc.safeUrl} after ${count}: ${response.incomplete}`,
          path: scope.path,
          url: doc.safeUrl,
        });
      } else if (result.stopped !== undefined) {
        addDiagnostic(scope.state, {
          level: "info",
          code: "STREAM_STOPPED",
          message: `Stopped reading the stream from ${doc.safeUrl} after ${count}: ${result.stopped}`,
          path: scope.path,
          url: doc.safeUrl,
        });
      } else if (result.unterminated) {
        addDiagnostic(scope.state, {
          level: "info",
          code: "STREAM_UNTERMINATED",
          message: `The stream from ${doc.safeUrl} ended without a blank line after its last event; the event was kept`,
          path: scope.path,
          url: doc.safeUrl,
        });
      }
      return doc;
    }
    case "ical": {
      const charset = headerCharset(response.contentType);
      // Folds are removed before decoding, so a fold inside a UTF-8 sequence is harmless.
      if (charset === undefined || charset === "utf-8" || charset === "utf8") {
        doc.text = new TextDecoder("utf-8").decode(unfoldBytes(response.bytes));
      }
      try {
        doc.root = parseICalendar(doc.text);
      } catch (cause) {
        throw sourceError(
          `Failed to parse iCalendar data from ${doc.safeUrl}: ${errorMessage(cause)}`,
          "PARSE_FAILED",
          cause,
        );
      }
      return doc;
    }
    case "json":
      try {
        doc.root = decodeJsonBody(doc.text, response.mediaType, source.format ?? "auto");
      } catch (cause) {
        throw sourceError(
          `Failed to parse ${source.format && source.format !== "auto" ? source.format : "JSON"} response from ${doc.safeUrl}: ${cause instanceof Error ? cause.message : String(cause)}`,
          "PARSE_FAILED",
          cause,
        );
      }
      return doc;
    case "embedded-json": {
      const kinds = normalizeKinds(source.kind);
      const variables = typeof source.variable === "string" ? [source.variable] : source.variable;
      const callees = typeof source.callee === "string" ? [source.callee] : source.callee;
      const options = {
        ...(kinds ? { kinds } : {}),
        ...(source.selector ? { selector: source.selector } : {}),
        ...(source.attribute ? { attribute: source.attribute } : {}),
        ...(variables ? { variables } : {}),
        ...(callees ? { callees } : {}),
      };
      let values: unknown[];
      if (isJsonMedia(response.mediaType)) {
        values = [decodeJsonBody(doc.text, response.mediaType, "auto")];
      } else if (/javascript|ecmascript/.test(response.mediaType)) {
        const result = discoverEmbeddedInScript(doc.text, options);
        reportSkipped(scope.state, doc, result);
        values = result.candidates.map((candidate) => candidate.value);
      } else {
        doc.$ = loadHtml(doc.text);
        doc.baseUrl = documentBaseUrl(doc.$, doc.url);
        const result = discoverEmbedded(doc.$, options);
        reportSkipped(scope.state, doc, result);
        values = result.candidates.map((candidate) => candidate.value);
        if (values.length === 0) {
          const skipped = result.skipped.map((item) => `${item.kind}: ${item.reason}`).join("; ");
          throw sourceError(
            `No embedded data${kinds ? ` of kind ${kinds.join(", ")}` : ""} found in ${doc.safeUrl}${skipped ? ` (skipped: ${skipped})` : ""}`,
            "DATA_NOT_FOUND",
          );
        }
      }
      const selected = await selectCandidates(values, source.match, source.all, docScope);
      if (isMissing(selected)) {
        throw sourceError(
          `No embedded data in ${doc.safeUrl} matched${source.match ? ` ${JSON.stringify(source.match)}` : ""} (${values.length} candidate(s) checked)`,
          "DATA_NOT_FOUND",
        );
      }
      doc.root = selected;
      return doc;
    }
    case "rsc": {
      const isFlight =
        response.mediaType === "text/x-component" ||
        (!response.mediaType.includes("html") && looksLikeFlight(doc.text));
      if (!isFlight) {
        doc.$ = loadHtml(doc.text);
        doc.baseUrl = documentBaseUrl(doc.$, doc.url);
      }
      const payload = rscPayload(doc, docScope);
      if (!payload) {
        throw sourceError(
          `No React Server Component (Flight) data found in ${doc.safeUrl}`,
          "DATA_NOT_FOUND",
        );
      }
      const selected = await selectRsc(payload, source, docScope);
      if (isMissing(selected)) {
        throw sourceError(
          `No RSC ${source.select ?? "props"} in ${doc.safeUrl} matched ${JSON.stringify(source.match)}`,
          "DATA_NOT_FOUND",
        );
      }
      doc.root = selected;
      return doc;
    }
  }
}

/**
 * Merges the definition-wide `request` defaults with a source's own
 * `request`: headers merge per name (case-insensitively, the source wins);
 * every other field is replaced.
 */
export function mergeRequests(
  defaults: RequestDefinition | undefined,
  own: RequestDefinition | undefined,
): RequestDefinition {
  if (!defaults) return own ?? {};
  if (!own) return defaults;
  const merged: RequestDefinition = { ...defaults, ...own };
  if (defaults.headers || own.headers) {
    const headers: Record<string, string | DynamicValue> = {};
    const names = new Map<string, string>();
    for (const [name, value] of [
      ...Object.entries(defaults.headers ?? {}),
      ...Object.entries(own.headers ?? {}),
    ]) {
      const previous = names.get(name.toLowerCase());
      if (previous !== undefined) delete headers[previous];
      names.set(name.toLowerCase(), name);
      headers[name] = value;
    }
    merged.headers = headers;
  }
  return merged;
}

/** Builds the `{ query, operationName, variables, extensions }` GraphQL request. */
async function graphqlPayload(
  source: GraphqlSourceDefinition,
  variables: Record<string, unknown>,
  scope: Scope,
): Promise<Record<string, unknown>> {
  const payload: Record<string, unknown> = {};
  if (source.query !== undefined) payload.query = source.query;
  if (source.operationName !== undefined) payload.operationName = source.operationName;
  const declared = source.queryVariables;
  if (declared !== undefined) {
    const value = isDynamicValue(declared)
      ? await evaluateJsonata(declared.jsonata, variables, scope)
      : declared;
    if (value !== undefined && value !== null) payload.variables = value;
  }
  if (source.persistedQuery) {
    payload.extensions = {
      persistedQuery: {
        version: source.persistedQuery.version ?? 1,
        sha256Hash: source.persistedQuery.sha256Hash,
      },
    };
  }
  return payload;
}

/** `{ "jsonata": "..." }` (and nothing else) is a computed value. */
export function isDynamicValue(value: unknown): value is DynamicValue {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    typeof (value as { jsonata?: unknown }).jsonata === "string"
  );
}

/** The request settings (other than headers and body) that change how a response is handled. */
function requestPolicy(definition: RequestDefinition): unknown {
  const { headers: _headers, body: _body, method: _method, ...policy } = definition;
  return Object.fromEntries(Object.entries(policy).sort(([a], [b]) => a.localeCompare(b)));
}

function normalizeKinds(
  kind: EmbeddedKind | EmbeddedKind[] | undefined,
): EmbeddedKind[] | undefined {
  if (kind === undefined) return undefined;
  return Array.isArray(kind) ? kind : [kind];
}

function isJsonMedia(mediaType: string): boolean {
  return (
    mediaType === "application/json" || mediaType === "text/json" || mediaType.endsWith("+json")
  );
}

/** Anti-JSON-hijacking prefixes some APIs prepend to JSON bodies. */
const XSSI_PREFIX =
  /^(?:\)\]\}'?,?\s*|while\s*\(\s*1\s*\)\s*;\s*|for\s*\(\s*;\s*;\s*\)\s*;\s*|\/\*\s*\*\/\s*)/;

export function decodeJsonBody(
  text: string,
  mediaType: string,
  format: NonNullable<JsonSourceDefinition["format"]>,
): unknown {
  let resolved = format;
  if (resolved === "auto") {
    if (mediaType === "text/x-script") resolved = "turbo-stream";
    else if (mediaType === "text/remix-deferred") resolved = "remix-deferred";
    else if (mediaType === "text/sveltekit-data") resolved = "devalue";
    else if (
      /^application\/(?:x-)?(?:nd|jsonl|jsonlines|json-seq)/.test(mediaType) ||
      mediaType === "application/jsonl"
    )
      resolved = "ndjson";
    else if (
      /javascript|ecmascript/.test(mediaType) &&
      /^\s*(?:\/\*\*\/\s*)?[\w$.]+\s*\(/.test(text)
    )
      resolved = "jsonp";
    else resolved = "json";
  }

  const body = text.replace(/^﻿/, "");
  switch (resolved) {
    case "turbo-stream":
      return toPlainData(parseTextXScriptTurboStreamBody(body));
    case "remix-deferred":
      return toPlainData(parseRemixDeferredBody(body));
    case "devalue":
      return parseDevalueBody(body);
    case "ndjson":
      return (
        body
          .split(/\r?\n/)
          // RFC 7464 JSON text sequences prefix each record with RS (U+001E).
          // oxlint-disable-next-line no-control-regex
          .map((line) => line.replace(/^\u001e/, "").trim())
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as unknown)
      );
    case "jsonp": {
      const match = /^\s*(?:\/\*\*\/\s*)?[\w$.]+\s*\(([\s\S]*)\)\s*;?\s*$/.exec(body);
      if (!match) throw new SyntaxError("Response is not a JSONP callback");
      return JSON.parse(match[1]!);
    }
    default:
      return JSON.parse(body.replace(XSSI_PREFIX, ""));
  }
}

function truncate(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function graphqlErrorMessage(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : (JSON.stringify(error) ?? "unknown error");
}

/** A cheap content fingerprint (length + 32-bit FNV-1a) for loop detection. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}
