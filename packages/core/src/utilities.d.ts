/**
 * Pure helpers for exploring pages while writing definitions. They parse
 * content you already have and never make requests.
 */
import { type DiscoveryOptions, type EmbeddedCandidate } from "./embedded/discover.ts";
import { type PageMetadata } from "./metadata/metadata.ts";
import { type FlightPayload } from "./rsc/flight.ts";
/**
 * Lists every embedded structured-data payload in an HTML document (JSON-LD,
 * JSON scripts, framework hydration state, JS assignments, ...), in document
 * order — useful for finding what an `embedded-json` source should select.
 */
export declare function discoverEmbeddedData(
  html: string,
  options?: Pick<DiscoveryOptions, "kinds" | "selector" | "attribute" | "variables">,
): EmbeddedCandidate[];
/** Extracts title, meta tags, Open Graph, Twitter, links, JSON-LD and microdata. */
export declare function extractPageMetadata(html: string, url?: string): PageMetadata;
/**
 * Decodes React Server Component data from a Next.js App Router HTML page or
 * a standalone Flight (`text/x-component`) body. Returns `undefined` when the
 * content contains no Flight data.
 */
export declare function parseFlight(content: string): FlightPayload | undefined;
