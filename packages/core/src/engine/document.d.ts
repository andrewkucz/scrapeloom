import type { CheerioAPI } from "cheerio/slim";
import { type DiscoveryResult } from "../embedded/discover.ts";
import { HtmlNode } from "../extract/context.ts";
import type { Scope } from "../extract/scope.ts";
import { type PageMetadata } from "../metadata/metadata.ts";
import { type MicroformatsResult } from "../metadata/microformats.ts";
import { type RdfaItem } from "../metadata/rdfa.ts";
import { type FlightPayload } from "../rsc/flight.ts";
import type { SourceType } from "../types/definition.ts";
import { type RunState } from "./state.ts";
export interface ResponseInfo {
  url: string;
  status: number;
  headers: Record<string, string>;
  contentType: string | null;
}
/** A fetched and parsed source document. */
export interface SourceDocument {
  sourceType: SourceType;
  /** Final URL (after redirects). */
  url: string;
  /** Redacted URL for messages. */
  safeUrl: string;
  /** Base URL for resolving relative URLs (`<base href>` aware). */
  baseUrl: string;
  response: ResponseInfo;
  /** Decoded body. */
  text: string;
  /** Parsed markup, for HTML/XML-based sources. */
  $?: CheerioAPI;
  /** Root extraction context. */
  root: unknown;
  /** Lazily computed representations. */
  cache: Map<string, unknown>;
}
export declare function rootNode(doc: SourceDocument): HtmlNode | undefined;
/** All embedded candidates (every kind), reporting skipped payloads once per document. */
export declare function embeddedCandidates(doc: SourceDocument, scope: Scope): DiscoveryResult;
export declare function reportSkipped(
  state: RunState,
  doc: SourceDocument,
  result: DiscoveryResult,
): void;
export declare function jsonLdNodes(doc: SourceDocument, scope: Scope): unknown[];
export declare function jsonScripts(doc: SourceDocument, scope: Scope): unknown[];
export declare function pageMetadata(doc: SourceDocument, scope: Scope): PageMetadata;
export declare function microformats(doc: SourceDocument, scope: Scope): MicroformatsResult;
export declare function rdfaItems(doc: SourceDocument, scope: Scope): RdfaItem[];
/**
 * Decoded RSC payload of the document: a standalone Flight body, or inline
 * Next.js `self.__next_f` data. `undefined` when the page has none.
 */
export declare function rscPayload(doc: SourceDocument, scope: Scope): FlightPayload | undefined;
/** Readable article via the optional `@mozilla/readability` + `linkedom` peer dependencies. */
export declare function readableArticle(doc: SourceDocument, scope: Scope): Promise<unknown>;
