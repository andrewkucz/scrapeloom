import { type BotProtectionDetection } from "../http/bot-protection.ts";
import { type PageLink } from "../metadata/metadata.ts";
import type {
  EmbeddedSelector,
  RequestDefinition,
  ScraperDefinition,
} from "../types/definition.ts";
import type { FetchLike } from "../types/options.ts";
import { type ListCandidate, type PaginationCandidate, type TableCandidate } from "./lists.ts";
import { type JsonArrayCandidate } from "./summarize.ts";
export type { JsonArrayCandidate, ListCandidate, PaginationCandidate, TableCandidate };
export interface InspectOptions {
  /** Fetch implementation (proxies, test fixtures). Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /** `RequestInit` merged into the request, as with `run()`. */
  fetchOptions?: RequestInit;
  /** Declarative request settings (headers, timeout, retry) for fetching the page. */
  request?: RequestDefinition;
  /** Maximum number of suggestions. Default `8`. */
  limit?: number;
}
/** Content to analyse without fetching. */
export interface InspectContent {
  content: string;
  /** The content's URL, used to resolve links and in suggested definitions. Default `https://example.com/`. */
  url?: string;
  contentType?: string;
}
export type InspectFormat = "html" | "json" | "xml" | "feed" | "sitemap" | "rsc" | "csv" | "text";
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
  jsonLd: {
    types: string[];
    summary: string;
  }[];
  microdata: {
    types: string[];
    properties: string[];
  }[];
  rdfa: {
    types: string[];
    properties: string[];
  }[];
  microformats: {
    types: string[];
    properties: string[];
  }[];
  openGraph: Record<string, unknown>;
  feeds: PageLink[];
  rsc: {
    elements: number;
    props: number;
    root: string;
  } | null;
  lists: ListCandidate[];
  tables: TableCandidate[];
  pagination: PaginationCandidate[];
  jsonArrays: JsonArrayCandidate[];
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
export declare function inspect(
  target: string | InspectContent,
  options?: InspectOptions,
): Promise<InspectReport>;
