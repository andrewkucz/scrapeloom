/**
 * Pure helpers for exploring pages while writing definitions. They parse
 * content you already have and never make requests.
 */
import {
  discoverEmbedded,
  type DiscoveryOptions,
  type EmbeddedCandidate,
} from "./embedded/discover.ts";
import { documentBaseUrl } from "./extract/urls.ts";
import { loadHtml } from "./html/load.ts";
import { extractMetadata, type PageMetadata } from "./metadata/metadata.ts";
import {
  decodeFlightChunks,
  type FlightPayload,
  looksLikeFlight,
  normalizeFlight,
} from "./rsc/flight.ts";
import { extractNextFlight } from "./rsc/next.ts";

/**
 * Lists every embedded structured-data payload in an HTML document (JSON-LD,
 * JSON scripts, framework hydration state, JS assignments, ...), in document
 * order (`call` candidates last) — useful for finding what an `embedded-json`
 * source should select.
 */
export function discoverEmbeddedData(
  html: string,
  options: Pick<
    DiscoveryOptions,
    "kinds" | "selector" | "attribute" | "variables" | "callees"
  > = {},
): EmbeddedCandidate[] {
  return discoverEmbedded(loadHtml(html), options).candidates;
}

/** Extracts title, meta tags, Open Graph, Twitter, links, JSON-LD and microdata. */
export function extractPageMetadata(html: string, url = "about:blank"): PageMetadata {
  const $ = loadHtml(html);
  return extractMetadata($, url, documentBaseUrl($, url));
}

/**
 * Decodes React Server Component data from a Next.js App Router HTML page or
 * a standalone Flight (`text/x-component`) body. Returns `undefined` when the
 * content contains no Flight data.
 */
export function parseFlight(content: string): FlightPayload | undefined {
  if (looksLikeFlight(content)) return normalizeFlight(decodeFlightChunks(content));
  const extraction = extractNextFlight(loadHtml(content));
  return extraction.payload ? normalizeFlight(decodeFlightChunks(extraction.payload)) : undefined;
}
