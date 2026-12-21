import type { CheerioAPI } from "cheerio/slim";
import { discoverEmbedded, type DiscoveryResult } from "../embedded/discover.ts";
import { parseJsonValue } from "../embedded/json-repair.ts";
import { ScraperExtractionError, ScraperSourceError } from "../errors/index.ts";
import { HtmlNode } from "../extract/context.ts";
import type { Scope } from "../extract/scope.ts";
import { extractMetadata, type PageMetadata } from "../metadata/metadata.ts";
import { extractMicroformats, type MicroformatsResult } from "../metadata/microformats.ts";
import { extractRdfa, type RdfaItem } from "../metadata/rdfa.ts";
import { decodeFlightChunks, type FlightPayload, normalizeFlight } from "../rsc/flight.ts";
import { extractNextFlight } from "../rsc/next.ts";
import type { WebLink } from "../http/link-header.ts";
import type { SourceType } from "../types/definition.ts";
import { addDiagnostic, type RunState } from "./state.ts";

export interface ResponseInfo {
  url: string;
  status: number;
  headers: Record<string, string>;
  contentType: string | null;
  /** The `Link` header's links (RFC 8288), resolved against the response URL. */
  links: WebLink[];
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

export function rootNode(doc: SourceDocument): HtmlNode | undefined {
  return doc.$ ? new HtmlNode(doc.$, doc.$.root()[0]!, doc.baseUrl) : undefined;
}

function requireMarkup(doc: SourceDocument, representation: string, scope: Scope): CheerioAPI {
  if (!doc.$) {
    throw new ScraperExtractionError(
      `"from": "${representation}" requires an HTML document, but the current document is from a "${doc.sourceType}" source at ${scope.path}`,
      "INVALID_CONTEXT",
      { scraper: scope.state.scraper, path: scope.path, url: doc.safeUrl },
    );
  }
  return doc.$;
}

function cached<T>(doc: SourceDocument, key: string, compute: () => T): T {
  if (doc.cache.has(key)) return doc.cache.get(key) as T;
  const value = compute();
  doc.cache.set(key, value);
  return value;
}

/** All embedded candidates (every kind), reporting skipped payloads once per document. */
export function embeddedCandidates(doc: SourceDocument, scope: Scope): DiscoveryResult {
  const $ = requireMarkup(doc, "embedded", scope);
  return cached(doc, "embedded", () => {
    const result = discoverEmbedded($);
    reportSkipped(scope.state, doc, result);
    return result;
  });
}

export function reportSkipped(state: RunState, doc: SourceDocument, result: DiscoveryResult): void {
  for (const skipped of result.skipped) {
    addDiagnostic(state, {
      level: "warning",
      code: "CANDIDATE_SKIPPED",
      message: `Skipped malformed ${skipped.kind} payload${skipped.name ? ` "${skipped.name}"` : ""}: ${skipped.reason}`,
      url: doc.safeUrl,
    });
  }
}

export function jsonLdNodes(doc: SourceDocument, scope: Scope): unknown[] {
  return embeddedCandidates(doc, scope)
    .candidates.filter((candidate) => candidate.kind === "json-ld")
    .map((candidate) => candidate.value);
}

export function jsonScripts(doc: SourceDocument, scope: Scope): unknown[] {
  const $ = requireMarkup(doc, "jsonScripts", scope);
  return cached(doc, "jsonScripts", () => {
    const values: unknown[] = [];
    $("script").each((_, element) => {
      const type = ($(element).attr("type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
      if (!/^(?:application\/(?:[\w.+-]+\+)?json|text\/json)$/.test(type)) return;
      const content = $(element).text();
      if (!content.trim()) return;
      try {
        values.push(parseJsonValue(content));
      } catch {
        // Malformed blocks are skipped (reported via the `embedded` representation).
      }
    });
    return values;
  });
}

export function pageMetadata(doc: SourceDocument, scope: Scope): PageMetadata {
  const $ = requireMarkup(doc, "metadata", scope);
  return cached(doc, "metadata", () => extractMetadata($, doc.url, doc.baseUrl));
}

export function microformats(doc: SourceDocument, scope: Scope): MicroformatsResult {
  requireMarkup(doc, "microformats", scope);
  return cached(doc, "microformats", () => extractMicroformats(doc.text, doc.baseUrl));
}

export function rdfaItems(doc: SourceDocument, scope: Scope): RdfaItem[] {
  const $ = requireMarkup(doc, "rdfa", scope);
  return cached(doc, "rdfa", () => extractRdfa($, doc.baseUrl));
}

/**
 * Decoded RSC payload of the document: a standalone Flight body, or inline
 * Next.js `self.__next_f` data. `undefined` when the page has none.
 */
export function rscPayload(doc: SourceDocument, scope: Scope): FlightPayload | undefined {
  return cached(doc, "rsc", () => {
    let bytes: Uint8Array | string | undefined;
    if (!doc.$) {
      bytes = doc.text;
    } else {
      const extraction = extractNextFlight(doc.$);
      if (!extraction.payload) {
        if (extraction.found && extraction.diagnostics.length > 0) {
          throw new ScraperSourceError(
            `Found Next.js Flight push calls in ${doc.safeUrl}, but none could be parsed: ${extraction.diagnostics.slice(0, 5).join("; ")}`,
            "PARSE_FAILED",
            { scraper: scope.state.scraper, url: doc.safeUrl, sourceType: "rsc" },
          );
        }
        return undefined;
      }
      bytes = extraction.payload;
    }
    try {
      return normalizeFlight(decodeFlightChunks(bytes));
    } catch (cause) {
      throw new ScraperSourceError(
        `Failed to decode React Flight data from ${doc.safeUrl}: ${cause instanceof Error ? cause.message : String(cause)}`,
        "PARSE_FAILED",
        { scraper: scope.state.scraper, url: doc.safeUrl, sourceType: "rsc", cause },
      );
    }
  });
}

/** Readable article via the optional `@mozilla/readability` + `linkedom` peer dependencies. */
export async function readableArticle(doc: SourceDocument, scope: Scope): Promise<unknown> {
  requireMarkup(doc, "article", scope);
  if (doc.cache.has("article")) return doc.cache.get("article");

  let Readability: new (document: unknown, options?: unknown) => { parse(): unknown };
  let parseHTML: (html: string) => { document: unknown };
  try {
    const readabilitySpecifier = "@mozilla/readability";
    const linkedomSpecifier = "linkedom";
    const [readabilityModule, linkedomModule] = (await Promise.all([
      import(/* @vite-ignore */ readabilitySpecifier),
      import(/* @vite-ignore */ linkedomSpecifier),
    ])) as [{ Readability: typeof Readability }, { parseHTML: typeof parseHTML }];
    Readability = readabilityModule.Readability;
    parseHTML = linkedomModule.parseHTML;
  } catch (cause) {
    throw new ScraperSourceError(
      `"from": "article" requires the optional dependencies "@mozilla/readability" and "linkedom" (npm install @mozilla/readability linkedom)`,
      "OPTIONAL_DEPENDENCY_MISSING",
      { scraper: scope.state.scraper, url: doc.safeUrl, cause },
    );
  }

  const html = /<base\s/i.test(doc.text)
    ? doc.text
    : doc.text.replace(
        /<head(\s[^>]*)?>/i,
        (match) => `${match}<base href="${doc.url.replace(/"/g, "&quot;")}">`,
      );
  const { document } = parseHTML(html);
  const article = new Readability(document).parse() as Record<string, unknown> | null;
  const value = article
    ? {
        title: article.title ?? null,
        byline: article.byline ?? null,
        excerpt: article.excerpt ?? null,
        siteName: article.siteName ?? null,
        lang: article.lang ?? null,
        dir: article.dir ?? null,
        publishedTime: article.publishedTime ?? null,
        content: article.content ?? null,
        textContent: typeof article.textContent === "string" ? article.textContent.trim() : null,
        length: article.length ?? null,
      }
    : undefined;
  doc.cache.set("article", value);
  return value;
}
