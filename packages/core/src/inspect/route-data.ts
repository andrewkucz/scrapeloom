/**
 * Route-data endpoint discovery for `inspect()`. SSR frameworks serve the
 * data behind a page as a separate response (Next.js `/_next/data/...json`,
 * Nuxt `_payload.json`, SvelteKit `__data.json`, React Router `.data`,
 * Remix `?_data=`, Gatsby `page-data.json`). The endpoint URL is derived from
 * evidence in the page only: nothing here guesses an endpoint a framework
 * may not serve.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { EmbeddedCandidate } from "../embedded/discover.ts";
import { resolveUrl } from "../extract/urls.ts";
import type { Extractor, SourceDefinition } from "../types/definition.ts";

/** A data endpoint serving the inspected page's data. */
export interface RouteDataEndpoint {
  framework: "next" | "nuxt" | "sveltekit" | "react-router" | "remix" | "gatsby";
  /** The endpoint for the inspected page. */
  url: string;
  /** How a `json` source reads it (its `format`). */
  format: "json" | "devalue" | "turbo-stream";
  /** Where the URL came from and how it maps to other pages. */
  summary: string;
  /**
   * The endpoint's HTTP status when `inspect()` fetched it (`fetchEndpoints`);
   * `null` when it was not fetched or the request failed.
   */
  status: number | null;
}

/** An endpoint with the definition parts that read it. */
export interface RouteDataProposal {
  endpoint: RouteDataEndpoint;
  title: string;
  description: string;
  /** The root source: the endpoint itself, or the page (Next.js, which needs its build id). */
  source: SourceDefinition;
  extract: Extractor;
}

export function discoverRouteData(
  $: CheerioAPI,
  candidates: readonly EmbeddedCandidate[],
  pageUrl: string,
  baseUrl: string,
): RouteDataProposal[] {
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return [];
  }
  if (page.protocol !== "http:" && page.protocol !== "https:") return [];
  const proposals: RouteDataProposal[] = [];
  const first = (kind: string, name?: string) =>
    candidates.find(
      (candidate) => candidate.kind === kind && (name === undefined || candidate.name === name),
    )?.value;

  const next = nextData(first("next-data"), page);
  if (next) proposals.push(next);
  proposals.push(...nuxtPayloads($, page, baseUrl));
  const svelteKit = svelteKitData(first("sveltekit", "kit.start"), page);
  if (svelteKit) proposals.push(svelteKit);
  const reactRouter = reactRouterData(first("react-router"), page);
  if (reactRouter) proposals.push(reactRouter);
  const remix = remixData(first("remix"), page);
  if (remix) proposals.push(remix);
  const gatsby = gatsbyData(first("gatsby"), baseUrl);
  if (gatsby) proposals.push(gatsby);

  const seen = new Set<string>();
  return proposals.filter(({ endpoint }) => {
    if (seen.has(endpoint.url)) return false;
    seen.add(endpoint.url);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Next.js Pages Router

interface NextData {
  buildId?: unknown;
  page?: unknown;
  query?: unknown;
  gssp?: unknown;
  gsp?: unknown;
  autoExport?: unknown;
  isFallback?: unknown;
  err?: unknown;
  locale?: unknown;
}

/**
 * `/_next/data/<buildId>[/<locale>]<route>.json`, as the Next.js router's
 * `getDataHref()` builds it: the route is the page pattern with the query's
 * route params filled in, `/` becomes `/index`, the locale (when i18n is on)
 * always prefixes it, and `basePath` goes in front of `/_next/data`. Only
 * pages with `getServerSideProps` (`gssp`) or `getStaticProps` (`gsp`) have
 * a data route.
 */
function nextData(value: unknown, page: URL): RouteDataProposal | undefined {
  if (!isObject(value)) return undefined;
  const data = value as NextData;
  if (typeof data.buildId !== "string" || !data.buildId || typeof data.page !== "string")
    return undefined;
  if (data.gssp !== true && data.gsp !== true) return undefined;
  if (data.autoExport === true || data.isFallback === true || data.err) return undefined;
  if (/^\/(?:_error|404|500)$/.test(data.page)) return undefined;

  // The route's segments with params filled in (decoded), to find it at the end of the URL.
  const query = isObject(data.query) ? (data.query as Record<string, unknown>) : {};
  const route: string[] = [];
  for (const segment of data.page.split("/").slice(1)) {
    if (!segment) continue;
    const optionalCatchAll = /^\[\[\.\.\.(.+)\]\]$/.exec(segment);
    const catchAll = /^\[\.\.\.(.+)\]$/.exec(segment);
    const param = /^\[(.+)\]$/.exec(segment);
    if (optionalCatchAll || catchAll) {
      const values = query[(optionalCatchAll ?? catchAll)![1]!];
      const list = Array.isArray(values) ? values : typeof values === "string" ? [values] : [];
      if (!list.every((item) => typeof item === "string")) return undefined;
      if (catchAll && list.length === 0) return undefined;
      route.push(...(list as string[]));
    } else if (param) {
      const value = query[param[1]!];
      if (typeof value !== "string") return undefined;
      route.push(value);
    } else {
      route.push(segment);
    }
  }

  const raw = page.pathname.replace(/\/$/, "").split("/").slice(1);
  if (raw.length === 1 && raw[0] === "") raw.length = 0;
  const decoded = raw.map(safeDecode);
  if (route.length > raw.length) return undefined;
  const offset = raw.length - route.length;
  // A rewritten URL (the route is not at the end of the path) is skipped: its data route is unknown.
  if (route.some((segment, index) => segment !== decoded[offset + index])) return undefined;
  const prefix = raw.slice(0, offset);
  const locale = typeof data.locale === "string" && data.locale ? data.locale : undefined;
  if (locale && prefix.at(-1)?.toLowerCase() === locale.toLowerCase()) prefix.pop();
  const basePath = prefix.length ? `/${prefix.join("/")}` : "";

  let path = `/${raw.slice(offset).join("/")}`;
  if (locale) path = path === "/" ? `/${locale}` : `/${locale}${path}`;
  const dataRoute = `${path === "/" ? "/index" : /^\/index(?:\/|$)/.test(path) ? `/index${path}` : path}.json`;
  const before = `${page.origin}${basePath}/_next/data/`;
  const after = `${dataRoute}${page.search}`;
  const url = `${before}${data.buildId}${after}`;
  const kind = data.gssp === true ? "getServerSideProps" : "getStaticProps";
  return {
    endpoint: {
      framework: "next",
      url,
      format: "json",
      summary: `Next.js data route (${kind}): /_next/data/<buildId>${dataRoute}. The build id changes on every deploy; read it from __NEXT_DATA__.`,
      status: null,
    },
    title: "Next.js data route (pageProps)",
    description: `The page's ${kind} props from its Next.js data route (${basePath}/_next/data/<buildId>${dataRoute}). The build id changes on every deploy, so the definition reads it from the page's __NEXT_DATA__ and follows the data URL. For sibling pages keep the page fetch (any page of the site works) and change the path after the build id; it mirrors the page path, with ${locale ? `the locale prefix and ` : ""}"/index" for the root.`,
    source: { type: "html", url: templateUrl(page.href) },
    extract: {
      follow: {
        type: "json",
        url: `${templateUrl(before)}{buildId}${templateUrl(after)}`,
        variables: { buildId: { from: "nextData", path: "/buildId" } },
      },
      extract: { path: "/pageProps" },
    },
  };
}

// ---------------------------------------------------------------------------
// Nuxt 3+

/**
 * With payload extraction (prerendered routes), Nuxt writes the payload to
 * `<route>/_payload.json` and points at it from `__NUXT_DATA__`'s `data-src`,
 * usually with a `<link rel="preload">` too. Nothing is guessed: routes that
 * are not prerendered have no payload file.
 */
function nuxtPayloads($: CheerioAPI, page: URL, baseUrl: string): RouteDataProposal[] {
  const urls: string[] = [];
  $("script[data-src]").each((_, element) => {
    const $el = $(element);
    if ($el.attr("id") !== "__NUXT_DATA__" && $el.attr("data-nuxt-data") === undefined) return;
    const url = resolveUrl($el.attr("data-src") ?? "", baseUrl);
    if (url && /^https?:/.test(url)) urls.push(url);
  });
  // Nuxt also preloads (or prefetches) other routes' payloads: only this page's counts.
  const own = `${page.pathname.replace(/\/$/, "")}/_payload.json`;
  $("link[href]").each((_, element) => {
    const rel = (element.attribs.rel ?? "").toLowerCase().split(/\s+/);
    if (!rel.some((value) => ["preload", "prefetch", "modulepreload"].includes(value))) return;
    const url = resolveUrl(element.attribs.href!, baseUrl);
    if (!url) return;
    try {
      if (new URL(url).pathname === own) urls.push(url);
    } catch {
      // Not a URL.
    }
  });
  return [...new Set(urls)].map((url) => ({
    endpoint: {
      framework: "nuxt",
      url,
      format: "devalue",
      summary:
        "Nuxt payload (payload extraction): <route>/_payload.json, devalue-encoded. Only prerendered routes have one; the query is a build hash.",
      status: null,
    },
    title: "Nuxt payload (_payload.json)",
    description:
      'The page\'s Nuxt payload, decoded like the "nuxt" embedded kind. Prerendered routes serve it at <route>/_payload.json (the query string is a build hash, and may be dropped); routes that are not prerendered have no payload file.',
    source: { type: "json", url: templateUrl(url), format: "devalue" },
    extract: {},
  }));
}

// ---------------------------------------------------------------------------
// SvelteKit

/**
 * SvelteKit serves server `load` data at `add_data_suffix(pathname)`: a
 * trailing slash is removed and `/__data.json` appended (`/__data.json` for
 * the root, `.html__data.json` for `.html` paths). The query is kept. It
 * exists when some layout or page has a server `load`, which is when the
 * start script carries node data.
 */
function svelteKitData(value: unknown, page: URL): RouteDataProposal | undefined {
  const nodes = isObject(value) ? (value as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes) || !nodes.some((node) => node !== null && node !== undefined))
    return undefined;
  const url = new URL(page.href);
  url.hash = "";
  url.pathname = url.pathname.endsWith(".html")
    ? url.pathname.replace(/\.html$/, ".html__data.json")
    : `${url.pathname.replace(/\/$/, "")}/__data.json`;
  return {
    endpoint: {
      framework: "sveltekit",
      url: url.href,
      format: "devalue",
      summary:
        "SvelteKit server load data: <path>/__data.json (the root is /__data.json), devalue-encoded.",
      status: null,
    },
    title: "SvelteKit data endpoint (__data.json)",
    description:
      'The page\'s server load data from its SvelteKit data endpoint, decoded like the "sveltekit" embedded kind to { nodes, data }. Any route\'s data is at its path (without a trailing slash) + "/__data.json", with the same query string.',
    source: { type: "json", url: templateUrl(url.href), format: "devalue" },
    extract: {},
  };
}

// ---------------------------------------------------------------------------
// React Router 7 / Remix

/**
 * React Router 7 framework mode (and Remix with single fetch) loads route data
 * from `<path>.data` (`/_root.data` for the root, under the basename), as a
 * turbo-stream. SPA mode has no server to answer it.
 */
function reactRouterData(value: unknown, page: URL): RouteDataProposal | undefined {
  if (!isObject(value)) return undefined;
  const context = value as { isSpaMode?: unknown; basename?: unknown; future?: unknown };
  if (context.isSpaMode === true) return undefined;
  return singleFetch("react-router", page, context.basename, context.future);
}

/**
 * Remix v2: with the `v3_singleFetch` future flag, like React Router 7;
 * otherwise each route loader answers `?_data=<route id>`. The deepest route
 * with loader data is the last key of `state.loaderData`.
 */
function remixData(value: unknown, page: URL): RouteDataProposal | undefined {
  if (!isObject(value)) return undefined;
  const context = value as {
    isSpaMode?: unknown;
    basename?: unknown;
    future?: unknown;
    state?: { loaderData?: unknown };
  };
  if (context.isSpaMode === true) return undefined;
  if (isObject(context.future) && (context.future as Record<string, unknown>).v3_singleFetch)
    return singleFetch("remix", page, context.basename, context.future);
  const loaderData = context.state?.loaderData;
  if (!isObject(loaderData)) return undefined;
  const routeId = Object.keys(loaderData).at(-1);
  if (!routeId) return undefined;
  const url = new URL(page.href);
  url.hash = "";
  url.searchParams.set("_data", routeId);
  return {
    endpoint: {
      framework: "remix",
      url: url.href,
      format: "json",
      summary: `Remix loader data: ?_data=${routeId} (the route id selects the loader).`,
      status: null,
    },
    title: `Remix loader data (${routeId})`,
    description: `The "${routeId}" route loader's data, requested with ?_data=<route id>. Other URLs matching the same route answer with the same route id; deferred data (text/remix-deferred) is decoded by the json source.`,
    source: { type: "json", url: templateUrl(url.href) },
    extract: {},
  };
}

function singleFetch(
  framework: "react-router" | "remix",
  page: URL,
  basename: unknown,
  future: unknown,
): RouteDataProposal {
  const url = new URL(page.href);
  url.hash = "";
  const base = typeof basename === "string" ? basename.replace(/\/$/, "") : "";
  const trailingSlashAware =
    isObject(future) &&
    Object.entries(future as Record<string, unknown>).some(
      ([key, value]) => /trailingSlashAware/i.test(key) && value === true,
    );
  if (trailingSlashAware) {
    url.pathname = url.pathname.endsWith("/") ? `${url.pathname}_.data` : `${url.pathname}.data`;
  } else if (url.pathname === "/" || (base && url.pathname.replace(/\/$/, "") === base)) {
    url.pathname = `${base}/_root.data`;
  } else {
    url.pathname = `${url.pathname.replace(/\/$/, "")}.data`;
  }
  const label = framework === "remix" ? "Remix single fetch" : "React Router";
  return {
    endpoint: {
      framework,
      url: url.href,
      format: "turbo-stream",
      summary: `${label} route data: <path>.data (the root is /_root.data), turbo-stream encoded.`,
      status: null,
    },
    title: `${label} data (.data)`,
    description: `Loader data for every route matching the page, from its ${label} data request. Any URL's data is at its path + ".data" (/_root.data for the root), with the same query string.`,
    source: { type: "json", url: templateUrl(url.href), format: "turbo-stream" },
    extract: {},
  };
}

// ---------------------------------------------------------------------------
// Gatsby

function gatsbyData(value: unknown, baseUrl: string): RouteDataProposal | undefined {
  const pageDataUrl = isObject(value)
    ? (value as { pageDataUrl?: unknown }).pageDataUrl
    : undefined;
  if (typeof pageDataUrl !== "string") return undefined;
  const url = resolveUrl(pageDataUrl, baseUrl);
  if (!url || !/^https?:/.test(url)) return undefined;
  return {
    endpoint: {
      framework: "gatsby",
      url,
      format: "json",
      summary:
        "Gatsby page data: /page-data/<path>/page-data.json (the root is /page-data/index/).",
      status: null,
    },
    title: "Gatsby page data (page-data.json)",
    description:
      "The page's query results and page context from Gatsby's page-data.json. Any page's data is at /page-data/<path without slashes at either end>/page-data.json (index for the root).",
    source: { type: "json", url: templateUrl(url) },
    extract: { path: "/result" },
  };
}

// ---------------------------------------------------------------------------

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Escapes `{`/`}` so a literal URL is a valid URI template. */
function templateUrl(url: string): string {
  return url.replace(/[{}]/g, (char) => encodeURIComponent(char));
}
