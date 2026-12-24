/**
 * `inspect()`: explore a page while writing a definition.
 *
 * Fetches a URL (or analyses content you already have), reports what can be
 * extracted — embedded framework data, JSON-LD, microdata, RDFa,
 * microformats, Open Graph, RSC payloads, repeated lists, tables, pagination
 * links, feeds, JSON arrays — and proposes ready-to-run definitions. Every
 * suggestion is executed against the fetched content, so its `example` is
 * real output and the definition is known to work on that page.
 */
import { discoverEmbedded, type DiscoveryResult } from "../embedded/discover.ts";
import { documentBaseUrl } from "../extract/urls.ts";
import {
  looksLikeFlight,
  decodeFlightChunks,
  normalizeFlight,
  type FlightPayload,
} from "../rsc/flight.ts";
import { extractNextFlight } from "../rsc/next.ts";
import { findDehydratedState, isDehydratedQuery } from "../formats/tanstack-query.ts";
import { detectBotProtection, type BotProtectionDetection } from "../http/bot-protection.ts";
import { mediaType as parseMediaType } from "../http/charset.ts";
import { loadHtml } from "../html/load.ts";
import type { WebLink } from "../http/link-header.ts";
import { extractMetadata, type PageLink } from "../metadata/metadata.ts";
import { extractMicroformats } from "../metadata/microformats.ts";
import { extractRdfa } from "../metadata/rdfa.ts";
import { DEFINITION_SCHEMA_URL } from "../definition/format.ts";
import { run } from "../run.ts";
import type {
  EmbeddedSelector,
  Extractor,
  RequestDefinition,
  ScraperDefinition,
  SourceDefinition,
} from "../types/definition.ts";
import type { JsonValue } from "../types/json.ts";
import type { FetchLike } from "../types/options.ts";
import {
  detectLists,
  detectPagination,
  detectTables,
  type ListCandidate,
  type PaginationCandidate,
  type TableCandidate,
} from "./lists.ts";
import { jsonFormatProposals, textFormatProposals } from "./hypermedia.ts";
import {
  detectFrameworks,
  type FrameworkDetection,
  type LiveViewDetection,
  type LivewireDetection,
  type TurboDetection,
} from "./frameworks.ts";
import {
  discoverLinkedEndpoints,
  endpointRequest,
  LINK_HEADER_PAGINATION,
  linkedProposal,
  type LinkedEndpoint,
  type LinkedEndpointKind,
} from "./linked.ts";
import { discoverRouteData, type RouteDataEndpoint } from "./route-data.ts";
import { describe, findJsonArrays, type JsonArrayCandidate, trimExample } from "./summarize.ts";

export type {
  FrameworkDetection,
  JsonArrayCandidate,
  LinkedEndpoint,
  LinkedEndpointKind,
  ListCandidate,
  LiveViewDetection,
  LivewireDetection,
  PaginationCandidate,
  RouteDataEndpoint,
  TableCandidate,
  TurboDetection,
};

export interface InspectOptions {
  /** Fetch implementation (proxies, test fixtures). Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /** `RequestInit` merged into the request, as with `run()`. */
  fetchOptions?: RequestInit;
  /**
   * Declarative request settings (method, body, headers, timeout, retry) for
   * fetching the page. A non-GET `method` and its `body` are carried into the
   * suggestions that read the page itself; endpoint requests (`fetchEndpoints`)
   * are always GETs without a body.
   */
  request?: RequestDefinition;
  /** Maximum number of suggestions. Default `8`. */
  limit?: number;
  /**
   * Fetch the endpoints found in the page — route data (`report.routeData`:
   * Next.js data routes, Nuxt payloads, SvelteKit `__data.json`, ...) and
   * linked endpoints (`report.linkedEndpoints`: oEmbed, the WordPress REST
   * API, ActivityPub, the Web App Manifest, JSON alternates) — and propose
   * definitions that read them, verified against those responses. At most
   * {@link MAX_ENDPOINT_REQUESTS} (5) extra requests, with the same `fetch`,
   * `fetchOptions`, and `request` settings; a failed request only leaves the
   * endpoint without a suggestion. Default `false`: `inspect()` makes one
   * request.
   */
  fetchEndpoints?: boolean;
}

/** Content to analyse without fetching. */
export interface InspectContent {
  content: string;
  /** The content's URL, used to resolve links and in suggested definitions. Default `https://example.com/`. */
  url?: string;
  contentType?: string;
}

export type InspectFormat =
  | "html"
  | "json"
  | "xml"
  | "feed"
  | "sitemap"
  | "rsc"
  | "csv"
  | "sse"
  | "ical"
  | "text";

/** A proposed definition, verified against the inspected content. */
export interface InspectSuggestion {
  title: string;
  description: string;
  /** A complete definition; `example` is its (trimmed) output on the inspected content. */
  definition: ScraperDefinition;
}

export interface EmbeddedSummary {
  kind: string;
  name?: string;
  summary: string;
  /** Selects this payload, as an `embedded-json` source or `from: { embedded }`. */
  selector: EmbeddedSelector;
}

export interface InspectReport {
  url: string;
  /** Final URL after redirects. */
  finalUrl: string;
  status: number;
  contentType: string | null;
  format: InspectFormat;
  title: string | null;
  /** Set when the response looks like a bot-protection challenge or block page. */
  botProtection: BotProtectionDetection | null;
  /** Ready-to-run definitions, most useful first. */
  suggestions: InspectSuggestion[];
  embedded: EmbeddedSummary[];
  jsonLd: { types: string[]; summary: string }[];
  microdata: { types: string[]; properties: string[] }[];
  rdfa: { types: string[]; properties: string[] }[];
  microformats: { types: string[]; properties: string[] }[];
  openGraph: Record<string, unknown>;
  feeds: PageLink[];
  rsc: { elements: number; props: number; root: string } | null;
  lists: ListCandidate[];
  tables: TableCandidate[];
  pagination: PaginationCandidate[];
  jsonArrays: JsonArrayCandidate[];
  /** Server-rendered UI frameworks (Livewire, Phoenix LiveView, Hotwire Turbo) found in the page. */
  frameworks: FrameworkDetection[];
  /**
   * Endpoints serving this page's data as a separate response (Next.js data
   * routes, Nuxt `_payload.json`, SvelteKit `__data.json`, React Router
   * `.data`, Remix `?_data=`, Gatsby `page-data.json`), derived from
   * evidence in the page. Listed whether or not they were fetched.
   */
  routeData: RouteDataEndpoint[];
  /**
   * Machine-readable endpoints the page links to, from `<link>` elements and
   * the `Link` response header (RFC 8288): oEmbed, the WordPress REST API,
   * ActivityPub, the Web App Manifest, and other JSON alternates. Listed
   * whether or not they were fetched.
   */
  linkedEndpoints: LinkedEndpoint[];
  /** Payloads that looked like data but could not be decoded. */
  skipped: string[];
}

/**
 * Inspects a page and proposes definitions.
 *
 * @example
 * ```ts
 * const report = await inspect("https://shop.example/products/widget");
 * console.log(report.suggestions.map((s) => s.title));
 * const definition = report.suggestions[0]?.definition;
 * ```
 */
export async function inspect(
  target: string | InspectContent,
  options: InspectOptions = {},
): Promise<InspectReport> {
  const fetched =
    typeof target === "string" ? await fetchPage(target, options) : contentPage(target);
  const format = detectFormat(fetched.body, fetched.mediaType);
  const report: InspectReport = {
    url: fetched.url,
    finalUrl: fetched.finalUrl,
    status: fetched.status,
    contentType: fetched.contentType,
    format,
    title: null,
    botProtection:
      detectBotProtection({
        status: fetched.status,
        headers: new Headers(fetched.headers),
        body: fetched.body,
      }) ?? null,
    suggestions: [],
    embedded: [],
    jsonLd: [],
    microdata: [],
    rdfa: [],
    microformats: [],
    openGraph: {},
    feeds: [],
    rsc: null,
    lists: [],
    tables: [],
    pagination: [],
    jsonArrays: [],
    frameworks: [],
    routeData: [],
    linkedEndpoints: [],
    skipped: [],
  };

  const proposals: Proposal[] = [];
  const name = slug(hostname(fetched.url));
  const url = templateSafe(normalizeUrl(fetched.url));

  // `<link>` elements, and where linked-endpoint proposals go (after the page's own data).
  let htmlLinks: PageLink[] = [];
  let linkedAt: number | undefined;
  switch (format) {
    case "html":
      ({ links: htmlLinks, linkedAt } = analyseHtml(fetched, report, proposals, name, url));
      break;
    case "rsc": {
      const payload = safeFlight(() => normalizeFlight(decodeFlightChunks(fetched.body)));
      report.rsc = summarizeRsc(payload);
      const queries = payload && rscQueryProposal(payload, name, { url, mode: "standalone" });
      if (queries) proposals.push(queries);
      proposals.push({
        title: "React Server Components payload",
        description: "The decoded Flight payload (root model, elements, props).",
        definition: draft(
          `${name}-rsc`,
          { type: "rsc", url, mode: "standalone" },
          { from: "rsc", path: "/root" },
        ),
      });
      break;
    }
    case "json": {
      const value = JSON.parse(fetched.body.replace(/^﻿/, "")) as unknown;
      // Recognised formats first: JSON:API, ActivityStreams, Hydra, Web App Manifest.
      for (const format of jsonFormatProposals(value, fetched.contentType)) {
        proposals.push({
          title: format.title,
          description: format.description,
          definition: draft(`${name}-${format.slug}`, { type: "json", url }, format.extract),
          ...(format.pagination ? { pagination: format.pagination } : {}),
        });
      }
      // A TanStack Query dehydrated state (e.g. a Next.js data route's `pageProps.dehydratedState`).
      const state = findDehydratedState(value);
      if (state) {
        proposals.push({
          title: `TanStack Query cache (${countLabel(state.queries)})`,
          description: QUERY_CACHE_DESCRIPTION,
          definition: draft(`${name}-query-cache`, { type: "json", url }, queryCacheExtract(state)),
        });
      }
      report.jsonArrays = findJsonArrays(value);
      // A `Link: <...>; rel="next"` header (GitHub-style APIs) paginates top-level arrays.
      const linkNext = fetched.links.some((link) => link.rel.includes("next"));
      for (const array of report.jsonArrays.slice(0, 3)) {
        proposals.push({
          title: `JSON array at ${array.pointer || "/"} (${array.length} items)`,
          description: `Items with keys: ${array.keys.join(", ") || "(none)"}.`,
          definition: draft(
            `${name}-items`,
            { type: "json", url },
            array.pointer ? { path: array.pointer } : {},
          ),
          ...(linkNext && !array.pointer ? { pagination: LINK_HEADER_PAGINATION } : {}),
        });
      }
      proposals.push({
        title: "Whole JSON document",
        description: describe(value),
        definition: draft(`${name}-json`, { type: "json", url }, {}),
      });
      break;
    }
    case "feed":
      proposals.push({
        title: "Feed items",
        description: "RSS / Atom / JSON Feed entries, normalized.",
        definition: draft(`${name}-feed`, { type: "feed", url }, { path: "/items" }),
      });
      break;
    case "sitemap":
      proposals.push({
        title: "Sitemap URLs",
        description: "Every URL in the sitemap (following sitemap indexes).",
        definition: draft(
          `${name}-sitemap`,
          { type: "sitemap", url },
          { all: true, extract: { path: "/loc" } },
        ),
      });
      break;
    case "csv":
      proposals.push({
        title: "CSV rows",
        description: "Rows keyed by the header line.",
        definition: draft(`${name}-csv`, { type: "csv", url }, {}),
      });
      break;
    case "sse":
      proposals.push({
        title: "Stream events",
        description: "Server-sent events as { id?, event, data, retry? }, with JSON data parsed.",
        definition: draft(`${name}-events`, { type: "sse", url }, {}),
      });
      break;
    case "ical":
      proposals.push({
        title: "Calendar events",
        description: "iCalendar VEVENTs, normalized (ISO 8601 dates, organizer, attendees).",
        definition: draft(`${name}-calendar`, { type: "ical", url }, { path: "/events" }),
      });
      break;
    case "xml":
      proposals.push({
        title: "XML document root",
        description: "Query it with css or xpath extractors.",
        definition: draft(`${name}-xml`, { type: "xml", url }, { xpath: "/*", value: "outerHtml" }),
      });
      break;
    default:
      for (const format of textFormatProposals(fetched.body, fetched.finalUrl)) {
        proposals.push({
          title: format.title,
          description: format.description,
          definition: draft(`${name}-${format.slug}`, { type: "text", url }, format.extract),
        });
      }
      proposals.push({
        title: "Text body",
        description: "The response body as a string.",
        definition: draft(`${name}-text`, { type: "text", url }, {}),
      });
  }

  report.linkedEndpoints = discoverLinkedEndpoints(htmlLinks, fetched.links, fetched.finalUrl);
  const endpoints = options.fetchEndpoints
    ? await fetchEndpoints(report, options)
    : new Map<string, FetchedPage>();
  const linked: Proposal[] = [];
  for (const endpoint of report.linkedEndpoints) {
    const request = endpointRequest(endpoint);
    const page = request && endpoints.get(request.url);
    const proposal = page && linkedProposal(endpoint, page);
    if (!proposal) continue;
    linked.push({
      title: proposal.title,
      description: proposal.description,
      definition: draft(`${name}-${proposal.slug}`, proposal.source, proposal.extract),
      ...(proposal.pagination ? { pagination: proposal.pagination } : {}),
      endpoint: page.url,
    });
  }
  proposals.splice(linkedAt ?? proposals.length, 0, ...linked);
  const pageRequest = pageRequestOf(options);
  if (pageRequest) {
    for (const proposal of proposals) {
      if (proposal.endpoint === undefined && proposal.definition.source.url === url) {
        proposal.definition = withPageRequest(proposal.definition, pageRequest);
      }
    }
  }
  report.suggestions = await verify(proposals, fetched, endpoints, options.limit ?? 8);
  return report;
}

// ---------------------------------------------------------------------------

interface FetchedPage {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  mediaType: string;
  headers: Record<string, string>;
  /** The `Link` header's links, parsed. */
  links: WebLink[];
  body: string;
}

interface Proposal {
  title: string;
  description: string;
  definition: ScraperDefinition;
  /** Added after the example is computed (it needs further requests). */
  pagination?: SourceDefinition["pagination"];
  /** Reads this endpoint (its URL): verified against its response, and dropped when it was not fetched. */
  endpoint?: string;
}

const NOT_ERROR_STATUSES = Array.from({ length: 300 }, (_, index) => index + 300);

async function fetchPage(
  url: string,
  options: InspectOptions,
  accept?: string,
): Promise<FetchedPage> {
  const headers = options.request?.headers ?? {};
  const definition: ScraperDefinition = {
    name: "inspect",
    source: {
      type: "text",
      url: templateSafe(url),
      // Report blocks and error pages instead of failing on them.
      request: {
        ...options.request,
        ...(accept && !Object.keys(headers).some((name) => name.toLowerCase() === "accept")
          ? { headers: { ...headers, Accept: accept } }
          : {}),
        detectBotProtection: false,
        acceptStatus: NOT_ERROR_STATUSES,
      },
    },
    extract: { fields: { body: {}, response: { from: "response" } } },
    limits: { maxRequests: 1 },
    example: null,
  };
  const result = (await run(definition, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.fetchOptions ? { fetchOptions: options.fetchOptions } : {}),
  })) as {
    body: string | null;
    response: {
      url: string;
      status: number;
      headers: Record<string, string>;
      contentType: string | null;
      links: WebLink[];
    };
  };
  return {
    url,
    finalUrl: result.response.url,
    status: result.response.status,
    contentType: result.response.contentType,
    mediaType: parseMediaType(result.response.contentType),
    headers: result.response.headers,
    links: result.response.links,
    body: result.body ?? "",
  };
}

/** The most extra requests `fetchEndpoints` makes. */
export const MAX_ENDPOINT_REQUESTS = 5;

/**
 * Fetches the report's route-data and linked endpoints (concurrently, each
 * URL once, at most {@link MAX_ENDPOINT_REQUESTS}), recording each status in
 * the report. Failures are recorded as `status: null`, never thrown; the
 * endpoints left out by the cap are listed in `skipped`. Returns the
 * successful responses by requested URL.
 */
async function fetchEndpoints(
  report: InspectReport,
  options: InspectOptions,
): Promise<Map<string, FetchedPage>> {
  const requests = new Map<string, { accept: string; endpoints: { status: number | null }[] }>();
  const add = (url: string, accept: string, endpoint: { status: number | null }) => {
    const request = requests.get(url);
    if (request) request.endpoints.push(endpoint);
    else if (requests.size < MAX_ENDPOINT_REQUESTS)
      requests.set(url, { accept, endpoints: [endpoint] });
    else
      report.skipped.push(
        `endpoint ${url}: not fetched (fetchEndpoints makes at most ${MAX_ENDPOINT_REQUESTS} requests)`,
      );
  };
  for (const endpoint of report.routeData) add(endpoint.url, ROUTE_DATA_ACCEPT, endpoint);
  for (const endpoint of report.linkedEndpoints) {
    const request = endpointRequest(endpoint);
    if (request) add(request.url, request.accept, endpoint);
  }

  const pages = new Map<string, FetchedPage>();
  await Promise.all(
    [...requests].map(async ([url, { accept, endpoints }]) => {
      try {
        const page = await fetchPage(url, endpointOptions(options), accept);
        for (const endpoint of endpoints) endpoint.status = page.status;
        if (page.status < 400) pages.set(url, page);
      } catch {
        // A network error leaves the endpoint without a status or a suggestion.
      }
    }),
  );
  return pages;
}

const ROUTE_DATA_ACCEPT = "application/json, */*;q=0.8";

/** The page's method and body, when it was not a plain GET (to carry into suggestions). */
function pageRequestOf(
  options: InspectOptions,
): Pick<RequestDefinition, "method" | "body"> | undefined {
  const method = (options.request?.method ?? options.fetchOptions?.method)?.toUpperCase();
  if (!method || method === "GET") return undefined;
  let body = options.request?.body;
  const raw = options.fetchOptions?.body;
  if (!body && typeof raw === "string") {
    const contentType = new Headers(options.fetchOptions?.headers).get("content-type");
    body = { type: "text", value: raw, ...(contentType ? { contentType } : {}) };
  }
  return { method, ...(body ? { body } : {}) };
}

function withPageRequest(
  definition: ScraperDefinition,
  request: Pick<RequestDefinition, "method" | "body">,
): ScraperDefinition {
  const source = definition.source as SourceDefinition & { request?: RequestDefinition };
  return {
    ...definition,
    source: { ...source, request: { ...request, ...source.request } } as SourceDefinition,
  };
}

/** Endpoint requests are GETs: the page's method and body are not sent to them. */
function endpointOptions(options: InspectOptions): InspectOptions {
  const { method: _method, body: _body, ...request } = options.request ?? {};
  const { method: _initMethod, body: _initBody, ...fetchOptions } = options.fetchOptions ?? {};
  return {
    ...options,
    ...(options.request ? { request } : {}),
    ...(options.fetchOptions ? { fetchOptions } : {}),
  };
}

function contentPage(target: InspectContent): FetchedPage {
  const url = target.url ?? "https://example.com/";
  return {
    url,
    finalUrl: url,
    status: 200,
    contentType: target.contentType ?? null,
    mediaType: parseMediaType(target.contentType ?? null),
    headers: target.contentType ? { "content-type": target.contentType } : {},
    links: [],
    body: target.content,
  };
}

function detectFormat(body: string, mediaType: string): InspectFormat {
  const text = body.replace(/^﻿/, "").trimStart();
  if (mediaType.includes("json") || /^[[{]/.test(text)) {
    try {
      const value = JSON.parse(text) as { version?: unknown };
      if (typeof value?.version === "string" && value.version.includes("jsonfeed")) return "feed";
      return "json";
    } catch {
      // Not JSON after all.
    }
  }
  if (mediaType === "text/x-component" || (!mediaType.includes("html") && looksLikeFlight(text)))
    return "rsc";
  if (mediaType === "text/csv" || mediaType === "text/tab-separated-values") return "csv";
  if (mediaType === "text/event-stream") return "sse";
  if (mediaType === "text/calendar" || /^BEGIN:VCALENDAR\r?\n/i.test(text)) return "ical";
  if (/^<\?xml/i.test(text) || mediaType.includes("xml")) {
    const root = /<(?!\?|!)([\w:.-]+)/.exec(text)?.[1] ?? "";
    if (/^(?:rss|feed|rdf:RDF)$/i.test(root)) return "feed";
    if (/^(?:urlset|sitemapindex)$/i.test(root)) return "sitemap";
    if (root.toLowerCase() !== "html") return "xml";
  }
  if (/^<(?:!doctype\b|!--|[a-z][\w-]*[\s/>])/i.test(text) || mediaType.includes("html"))
    return "html";
  return "text";
}

function analyseHtml(
  page: FetchedPage,
  report: InspectReport,
  proposals: Proposal[],
  name: string,
  url: string,
): { links: PageLink[]; linkedAt: number } {
  const $ = loadHtml(page.body);
  const baseUrl = documentBaseUrl($, page.finalUrl);
  const metadata = extractMetadata($, page.finalUrl, baseUrl);
  report.title = metadata.title;
  report.openGraph = metadata.openGraphObjects;
  report.feeds = metadata.feeds;
  report.microdata = metadata.microdata.map((item) => ({
    types: item.type,
    properties: Object.keys(item.properties),
  }));
  report.rdfa = safe(() => extractRdfa($, baseUrl), []).map((item) => ({
    types: item.type,
    properties: Object.keys(item.properties),
  }));
  report.microformats = safe(() => extractMicroformats(page.body, baseUrl).items, []).map(
    (item) => ({
      types: item.type,
      properties: Object.keys(item.properties),
    }),
  );

  const discovery: DiscoveryResult = discoverEmbedded($);
  report.skipped = discovery.skipped.map(
    (item) => `${item.kind}${item.name ? ` "${item.name}"` : ""}: ${item.reason}`,
  );
  report.embedded = discovery.candidates.map((candidate) => ({
    kind: candidate.kind,
    ...(candidate.name ? { name: candidate.name } : {}),
    summary: describe(candidate.value),
    selector: embeddedSelector(candidate.kind, candidate.name),
  }));
  report.frameworks = detectFrameworks($, discovery.candidates, baseUrl);
  const routeData = discoverRouteData($, discovery.candidates, page.finalUrl, baseUrl);
  report.routeData = routeData.map((proposal) => proposal.endpoint);

  // 1. JSON-LD, grouped by type.
  // Short type name → the raw `@type` strings it was written as (`Product`, `https://schema.org/Product`).
  const byType = new Map<string, { count: number; raw: Set<string> }>();
  for (const candidate of discovery.candidates) {
    if (candidate.kind !== "json-ld") continue;
    const raw = rawJsonLdTypes(candidate.value);
    const types = raw.map(shortType);
    report.jsonLd.push({ types, summary: describe(candidate.value) });
    if (raw[0] === undefined) continue;
    const primary = shortType(raw[0]);
    const entry = byType.get(primary) ?? { count: 0, raw: new Set<string>() };
    entry.count++;
    entry.raw.add(raw[0]);
    byType.set(primary, entry);
  }
  const boring = new Set([
    "WebSite",
    "WebPage",
    "SearchAction",
    "ImageObject",
    "SiteNavigationElement",
    "WPHeader",
    "WPFooter",
  ]);
  const typeEntries = [...byType].sort(([a], [b]) => Number(boring.has(a)) - Number(boring.has(b)));
  for (const [type, { count, raw }] of typeEntries) {
    proposals.push({
      title: `JSON-LD ${type}${count > 1 ? ` (${count} nodes)` : ""}`,
      description: `schema.org ${type} data embedded as JSON-LD.`,
      definition: draft(
        `${name}-${slug(type)}`,
        {
          type: "embedded-json",
          url,
          kind: "json-ld",
          match: [...raw].map((name) => `${JSON.stringify(name)} in \`@type\``).join(" or "),
          ...(count > 1 ? { all: true } : {}),
        },
        {},
      ),
    });
  }

  // 2. Framework hydration data and named JSON/state.
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const candidate of discovery.candidates) {
    const key = `${candidate.kind}:${candidate.name ?? ""}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const candidate of discovery.candidates) {
    if (candidate.kind === "json-ld") continue;
    const key = `${candidate.kind}:${candidate.name ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const selector = embeddedSelector(candidate.kind, candidate.name);
    // Several components with the same name (e.g. one per list row), or several
    // calls to one function (e.g. dataLayer pushes), are selected together.
    if ((candidate.kind === "livewire" || candidate.kind === "call") && counts.get(key)! > 1)
      selector.all = true;
    if (candidate.kind === "call" && candidate.name) {
      const values = discovery.candidates
        .filter((other) => other.kind === "call" && other.name === candidate.name)
        .map((other) => other.value);
      const ecommerce = ecommerceProposal(candidate.name, values);
      if (ecommerce) {
        proposals.push({
          title: ecommerce.title,
          description: describe(ecommerce.data),
          definition: draft(
            `${name}-${slug(candidate.name)}-ecommerce`,
            { type: "embedded-json", url, callee: candidate.name, match: ecommerce.match },
            { path: ecommerce.path },
          ),
        });
      }
    }
    const label = `${KIND_LABELS[candidate.kind] ?? candidate.kind}${candidate.name ? ` (${candidate.name})` : ""}`;
    // A TanStack Query dehydrated state inside the payload (not for multi-value selections).
    const state = selector.all ? undefined : findDehydratedState(candidate.value);
    if (state) {
      proposals.push({
        title: `TanStack Query cache (${countLabel(state.queries)}, ${label})`,
        description: QUERY_CACHE_DESCRIPTION,
        definition: draft(
          `${name}-query-cache`,
          { type: "embedded-json", url, ...selector },
          queryCacheExtract(state),
        ),
      });
    }
    proposals.push({
      title: label,
      description: describe(candidate.value),
      definition: draft(
        `${name}-${slug(candidate.kind === "call" && candidate.name ? candidate.name : candidate.kind)}`,
        { type: "embedded-json", url, ...selector },
        candidate.kind === "next-data" ? { path: "/props/pageProps" } : {},
      ),
    });
  }

  // 2b. The same data from the framework's route-data endpoint (verified only when fetched).
  for (const proposal of routeData) {
    proposals.push({
      title: proposal.title,
      description: proposal.description,
      definition: draft(
        `${name}-${slug(proposal.endpoint.framework)}-route-data`,
        proposal.source,
        proposal.extract,
      ),
      endpoint: proposal.endpoint.url,
    });
  }
  // 2c. Linked endpoints (oEmbed, WordPress REST API, ActivityPub, ...) go here once fetched.
  const linkedAt = proposals.length;

  // 3. Turbo Stream actions (a `text/vnd.turbo-stream.html` response, or inline streams).
  if ($("turbo-stream").length > 0) {
    const streamResponse = page.mediaType === TURBO_STREAM_MEDIA_TYPE;
    proposals.push({
      title: `Turbo Stream actions (${$("turbo-stream").length})`,
      description:
        "Each <turbo-stream> action with its target and template HTML. Query the templates with CSS (turbo-stream > template > ...).",
      definition: draft(
        `${name}-turbo-streams`,
        {
          type: "html",
          url,
          ...(streamResponse
            ? { request: { headers: { Accept: `${TURBO_STREAM_MEDIA_TYPE}, text/html` } } }
            : {}),
        },
        {
          css: "turbo-stream",
          all: true,
          fields: {
            action: { css: ":scope", attr: "action" },
            target: { css: ":scope", attr: "target" },
            targets: { css: ":scope", attr: "targets" },
            html: { css: ":scope > template", value: "html" },
          },
        },
      ),
    });
  }

  // 4. React Server Components.
  const flight = extractNextFlight($);
  if (flight.payload) {
    const payload = safeFlight(() => normalizeFlight(decodeFlightChunks(flight.payload!)));
    report.rsc = summarizeRsc(payload);
    const queries = payload && rscQueryProposal(payload, name, { url });
    if (queries) proposals.push(queries);
    const match = payload ? richestPropsMatch(payload) : undefined;
    proposals.push({
      title: "React Server Component props",
      description: match ? `Props matching ${match}.` : "The decoded root model.",
      definition: draft(
        `${name}-rsc`,
        match ? { type: "rsc", url, select: "props", match } : { type: "rsc", url, select: "root" },
        {},
      ),
    });
  }

  // 5. Repeated lists, with pagination when a next link exists.
  report.lists = detectLists($);
  report.pagination = detectPagination($, baseUrl);
  const next = report.pagination[0];
  for (const [index, list] of report.lists.entries()) {
    proposals.push({
      title: `List of ${list.count} items (${list.selector})`,
      description: `Fields: ${Object.keys(list.fields).join(", ")}.`,
      definition: draft(
        `${name}-list${index ? `-${index + 1}` : ""}`,
        { type: "html", url },
        {
          css: list.selector,
          all: true,
          fields: list.fields,
        },
      ),
      ...(next && index === 0
        ? { pagination: { type: "next" as const, next: next.next, maxPages: 5 } }
        : {}),
    });
  }

  // 6. Tables.
  report.tables = detectTables($);
  for (const [index, table] of report.tables.entries()) {
    proposals.push({
      title: `Table with ${table.rows} rows (${table.selector})`,
      description: table.columns.length
        ? `Columns: ${table.columns.join(", ")}.`
        : "Headerless rows.",
      definition: draft(
        `${name}-table${index ? `-${index + 1}` : ""}`,
        { type: "html", url },
        {
          css: table.selector,
          value: "table",
        },
      ),
    });
  }

  // 7. Page metadata (always available).
  proposals.push({
    title: "Page metadata",
    description: "Title, description, image, canonical URL, and site name from meta tags.",
    definition: draft(
      `${name}-metadata`,
      { type: "html", url },
      {
        from: "metadata",
        fields: {
          title: { first: [{ path: "/openGraph/og:title" }, { path: "/title" }] },
          description: { path: "/description" },
          image: { path: "/openGraphObjects/image/0/url" },
          canonical: { path: "/canonical" },
          siteName: { path: "/openGraph/og:site_name" },
          lang: { path: "/lang" },
        },
      },
    ),
  });
  return { links: metadata.links, linkedAt };
}

const KIND_LABELS: Record<string, string> = {
  "next-data": "Next.js __NEXT_DATA__",
  nuxt: "Nuxt payload",
  remix: "Remix context",
  "react-router": "React Router context",
  apollo: "Apollo cache",
  inertia: "Inertia page",
  astro: "Astro island props",
  sveltekit: "SvelteKit data",
  qwik: "Qwik state",
  angular: "Angular TransferState",
  gatsby: "Gatsby page data reference",
  shopify: "Shopify data",
  assignment: "Script state",
  livewire: "Livewire component",
  json: "JSON script",
  attribute: "JSON attribute",
  call: "Script call arguments",
};

/**
 * GA4 ecommerce data handed to analytics: `dataLayer.push({ event, ecommerce })`
 * (Google Tag Manager) or `gtag("event", name, { items, ... })`. Selects the
 * first such event by name.
 */
function ecommerceProposal(
  callee: string,
  values: readonly unknown[],
): { title: string; match: string; path: string; data: unknown } | undefined {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  if (callee === "dataLayer.push") {
    const push = values.find((value) => isObject(value) && isObject(value.ecommerce)) as
      | Record<string, unknown>
      | undefined;
    if (!push) return undefined;
    const event = typeof push.event === "string" ? push.event : undefined;
    return {
      title: `Analytics ecommerce data (dataLayer.push${event ? ` ${event}` : ""})`,
      match: event ? `event = ${JSON.stringify(event)}` : "$exists(ecommerce)",
      path: "/ecommerce",
      data: push.ecommerce,
    };
  }
  if (callee === "gtag") {
    const call = values.find(
      (value) =>
        Array.isArray(value) &&
        value[0] === "event" &&
        typeof value[1] === "string" &&
        isObject(value[2]) &&
        Array.isArray(value[2].items),
    ) as [string, string, Record<string, unknown>] | undefined;
    if (!call) return undefined;
    return {
      title: `Analytics ecommerce data (gtag ${call[1]})`,
      match: `$[0] = "event" and $[1] = ${JSON.stringify(call[1])}`,
      path: "/2",
      data: call[2],
    };
  }
  return undefined;
}

const TURBO_STREAM_MEDIA_TYPE = "text/vnd.turbo-stream.html";

const QUERY_CACHE_DESCRIPTION =
  "Queries prefetched on the server (TanStack Query dehydrated state), as { key, hash, status, data, error, updatedAt }.";

function countLabel(queries: number): string {
  return `${queries} quer${queries === 1 ? "y" : "ies"}`;
}

/** Reads the dehydrated state at `pointer` with the `dehydratedQueries` transform. */
function queryCacheExtract(state: { pointer: string }): Extractor {
  return state.pointer
    ? { path: state.pointer, transform: "dehydratedQueries" }
    : { transform: "dehydratedQueries" };
}

/**
 * `<HydrationBoundary state={dehydrate(queryClient)}>` props in an RSC
 * payload → a proposal reading their queries (all boundaries, flattened,
 * when there are several).
 */
function rscQueryProposal(
  payload: FlightPayload,
  name: string,
  source: { url: string; mode?: "standalone" },
): Proposal | undefined {
  let boundaries = 0;
  let queries = 0;
  for (const props of payload.props) {
    const state = props.state as { queries?: unknown } | null | undefined;
    const items = state && typeof state === "object" ? state.queries : undefined;
    if (!Array.isArray(items) || items.length === 0 || !items.every(isDehydratedQuery)) continue;
    boundaries++;
    queries += items.length;
  }
  if (boundaries === 0) return undefined;
  return {
    title: `TanStack Query cache (${countLabel(queries)}, React Server Component props)`,
    description: QUERY_CACHE_DESCRIPTION,
    definition: draft(
      `${name}-query-cache`,
      {
        type: "rsc",
        ...source,
        select: "props",
        match: "$exists(state.queries)",
        ...(boundaries > 1 ? { all: true } : {}),
      },
      boundaries > 1
        ? { transform: ["dehydratedQueries", "flatten"] }
        : { path: "/state", transform: "dehydratedQueries" },
    ),
  };
}

function embeddedSelector(kind: string, name: string | undefined): EmbeddedSelector {
  const selector: EmbeddedSelector = { kind: kind as EmbeddedSelector["kind"] & string };
  if (kind === "assignment" && name) return { variable: name };
  if (kind === "call" && name) return { callee: name };
  if (kind === "livewire" && name) return { ...selector, match: `name = ${JSON.stringify(name)}` };
  if (kind === "json" && name && /^[A-Za-z][\w-]*$/.test(name))
    return { ...selector, selector: `script#${name}` };
  return selector;
}

function draft(name: string, source: SourceDefinition, extract: Extractor): ScraperDefinition {
  return { name, source, extract, example: null };
}

/**
 * Runs each proposal against the fetched content; keeps those that produce
 * data. Endpoint proposals run against their endpoint's response plus the
 * page, and are dropped when the endpoint was not fetched.
 */
async function verify(
  proposals: Proposal[],
  page: FetchedPage,
  endpoints: Map<string, FetchedPage>,
  limit: number,
): Promise<InspectSuggestion[]> {
  const fetch = replayFetch([page]);
  const suggestions: InspectSuggestion[] = [];
  const names = new Map<string, number>();
  for (const proposal of proposals) {
    if (suggestions.length >= limit) break;
    let output: unknown;
    let proposalFetch = fetch;
    if (proposal.endpoint !== undefined) {
      const endpoint = endpoints.get(proposal.endpoint);
      if (!endpoint) continue;
      // The endpoint first: an alternate may share the page's URL (content negotiation).
      proposalFetch = replayFetch([endpoint, page]);
    }
    try {
      output = await run(proposal.definition, { fetch: proposalFetch });
    } catch {
      continue;
    }
    if (output === null || (Array.isArray(output) && output.length === 0)) continue;
    const count = (names.get(proposal.definition.name) ?? 0) + 1;
    names.set(proposal.definition.name, count);
    const definition: ScraperDefinition = {
      // Self-describing: the format version travels with the definition.
      $schema: DEFINITION_SCHEMA_URL,
      ...proposal.definition,
      name: count > 1 ? `${proposal.definition.name}-${count}` : proposal.definition.name,
      description: proposal.description,
      source: proposal.pagination
        ? ({ ...proposal.definition.source, pagination: proposal.pagination } as SourceDefinition)
        : proposal.definition.source,
      example: trimExample(output) as JsonValue,
    };
    suggestions.push({ title: proposal.title, description: proposal.description, definition });
  }
  return suggestions;
}

/** Serves the fetched pages for their URL(s) and 404s everything else. */
function replayFetch(pages: FetchedPage[]): FetchLike {
  const byUrl = new Map<string, FetchedPage>();
  for (const page of pages) {
    const urls = new Set([page.url, page.finalUrl, templateSafe(page.url)]);
    // The engine requests the normalized URL (percent-encoded spaces, non-ASCII, ...).
    for (const url of Array.from(urls)) {
      try {
        urls.add(new URL(url).href);
      } catch {
        // Not absolute.
      }
    }
    for (const url of urls) if (!byUrl.has(url)) byUrl.set(url, page);
  }
  return async (url) => {
    const page = byUrl.get(url);
    const type = page?.mediaType || "text/html";
    const headers = new Headers({
      "content-type": page ? `${type}; charset=utf-8` : "text/plain",
    });
    if (page?.links.length) headers.set("link", serializeLinks(page.links));
    const response = new Response(page ? page.body : "not found", {
      status: page ? 200 : 404,
      headers,
    });
    Object.defineProperty(response, "url", { value: page ? page.finalUrl : url });
    return response;
  };
}

/** A `Link` header value for parsed links (for replaying them). */
function serializeLinks(links: WebLink[]): string {
  const quote = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;
  return links
    .map(
      (link) =>
        `<${link.href}>; rel=${quote(link.rel.join(" "))}${link.type ? `; type=${quote(link.type)}` : ""}`,
    )
    .join(", ");
}

function summarizeRsc(payload: FlightPayload | undefined): InspectReport["rsc"] {
  return payload
    ? {
        elements: payload.elements.length,
        props: payload.props.length,
        root: describe(payload.root),
      }
    : null;
}

/** A `match` expression selecting the props object with the most data-like keys. */
function richestPropsMatch(payload: FlightPayload): string | undefined {
  let best: { keys: string[]; size: number } | undefined;
  for (const props of payload.props) {
    if (!props || typeof props !== "object") continue;
    const keys = Object.keys(props).filter(
      (key) => !["children", "className", "style", "ref", "key"].includes(key),
    );
    if (keys.length === 0) continue;
    let size = 0;
    try {
      size = JSON.stringify(props).length;
    } catch {
      continue;
    }
    if (!best || size > best.size) best = { keys, size };
  }
  if (!best) return undefined;
  return (
    best.keys
      .filter((key) => /^[A-Za-z_]\w*$/.test(key))
      .slice(0, 2)
      .map((key) => `$exists(${key})`)
      .join(" and ") || undefined
  );
}

function rawJsonLdTypes(value: unknown): string[] {
  const type = (value as { "@type"?: unknown } | null)?.["@type"];
  const list = Array.isArray(type) ? type : type === undefined ? [] : [type];
  return list.filter((item): item is string => typeof item === "string");
}

function shortType(type: string): string {
  return type.replace(/^https?:\/\/schema\.org\//, "");
}

function safeFlight(compute: () => FlightPayload): FlightPayload | undefined {
  try {
    return compute();
  } catch {
    return undefined;
  }
}

function safe<T>(compute: () => T, fallback: T): T {
  try {
    return compute();
  } catch {
    return fallback;
  }
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "page";
  }
}

function slug(text: string): string {
  return (
    text
      .replace(/([a-z])([A-Z])/g, "$1-$2")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "page"
  );
}

/** WHATWG-normalized URL (spaces and non-ASCII percent-encoded), or the input when not absolute. */
function normalizeUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/** Escapes `{`/`}` so a literal URL is a valid URI template. */
function templateSafe(url: string): string {
  return url.replace(/[{}]/g, (char) => encodeURIComponent(char));
}
