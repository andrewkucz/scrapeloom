import type { Scope } from "../extract/scope.ts";
import type {
  DynamicValue,
  Extractor,
  JsonSourceDefinition,
  RequestDefinition,
  SourceDefinition,
} from "../types/definition.ts";
import { type SourceDocument } from "./document.ts";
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
export declare function sourceVariables(
  definitions: Record<string, Extractor> | undefined,
  context: unknown,
  base: Record<string, unknown>,
  scope: Scope,
): Promise<Record<string, unknown>>;
/**
 * Loads a source (all of its pages) and runs `extract` on each page's
 * document, combining page results per the pagination policy.
 */
export declare function withSourcePages(
  source: ResolvedSource,
  variables: Record<string, unknown>,
  scope: Scope,
  extract: (doc: SourceDocument, page: number) => Promise<unknown>,
): Promise<unknown>;
/** Fetches and parses one document (for sitemaps: every sitemap reachable from it). */
export declare function loadDocument(
  source: ResolvedSource,
  variables: Record<string, unknown>,
  resolvedUrl: string | undefined,
  scope: Scope,
  page: number,
  foundOn?: string,
): Promise<SourceDocument>;
/**
 * Merges the definition-wide `request` defaults with a source's own
 * `request`: headers merge per name (case-insensitively, the source wins);
 * every other field is replaced.
 */
export declare function mergeRequests(
  defaults: RequestDefinition | undefined,
  own: RequestDefinition | undefined,
): RequestDefinition;
/** `{ "jsonata": "..." }` (and nothing else) is a computed value. */
export declare function isDynamicValue(value: unknown): value is DynamicValue;
export declare function decodeJsonBody(
  text: string,
  mediaType: string,
  format: NonNullable<JsonSourceDefinition["format"]>,
): unknown;
