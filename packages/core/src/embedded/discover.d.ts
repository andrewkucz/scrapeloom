import type { CheerioAPI } from "cheerio/slim";
import type { EmbeddedKind } from "../types/definition.ts";
/** A structured-data payload found in a page. */
export interface EmbeddedCandidate {
  kind: EmbeddedKind;
  /** Element id, variable name, component name, or `data-url`, when available. */
  name?: string;
  value: unknown;
}
/** A payload that looked like data but could not be decoded. */
export interface SkippedCandidate {
  kind: EmbeddedKind;
  name?: string;
  reason: string;
}
export interface DiscoveryResult {
  candidates: EmbeddedCandidate[];
  skipped: SkippedCandidate[];
}
export interface DiscoveryOptions {
  /** Kinds to discover; all when omitted. */
  kinds?: readonly EmbeddedKind[];
  /** Restrict inspected elements to those matching this CSS selector. */
  selector?: string;
  /** Attribute to read JSON from (`attribute` kind). */
  attribute?: string;
  /** Assignment targets to read (`assignment` kind). */
  variables?: readonly string[];
}
export declare const ALL_EMBEDDED_KINDS: readonly EmbeddedKind[];
/**
 * Discovers embedded structured data in a parsed HTML document, in document
 * order. Never evaluates scripts.
 */
export declare function discoverEmbedded(
  $: CheerioAPI,
  options?: DiscoveryOptions,
): DiscoveryResult;
/** Discovers assignments in a standalone JavaScript body (e.g. a `.js` response). */
export declare function discoverEmbeddedInScript(
  script: string,
  options?: DiscoveryOptions,
): DiscoveryResult;
/**
 * Flattens JSON-LD into individual nodes: top-level arrays are split and
 * `@graph` members are lifted, inheriting the enclosing `@context`.
 */
export declare function flattenJsonLd(value: unknown): unknown[];
/** Canonicalizes `window.X` / `self.X` / `globalThis.X` / `window["X"]` to `X`. */
export declare function canonicalName(name: string): string;
