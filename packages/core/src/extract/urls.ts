import type { CheerioAPI } from "cheerio/slim";

/** Resolves `value` against `base` (WHATWG URL). Returns `undefined` when unresolvable. */
export function resolveUrl(value: string, base: string | undefined): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return new URL(trimmed, base).href;
  } catch {
    return undefined;
  }
}

/** Only http(s) URLs are ever fetched. */
export function isHttpUrl(url: string): boolean {
  return /^https?:/i.test(url);
}

/**
 * The URL a link value points to: a string, or a link object as hypermedia
 * formats write them: `{ "href" }` (JSON:API 1.1 link objects, HAL,
 * ActivityStreams `Link`), `{ "@id" }` (JSON-LD node references, Hydra), or an
 * embedded ActivityStreams object's `{ "id" }` when that is an absolute
 * http(s) URL. Anything else gives `undefined`.
 */
export function linkTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const link = value as Record<string, unknown>;
  if (typeof link.href === "string") return link.href;
  if (typeof link["@id"] === "string") return link["@id"];
  // A bare `id` is often a database key ("42"), never resolved as a relative URL.
  if (typeof link.id === "string" && /^https?:\/\//i.test(link.id)) return link.id;
  return undefined;
}

/** Resolves every URL candidate in a `srcset` / `imagesrcset` attribute, preserving descriptors. */
export function resolveSrcset(value: string, base: string | undefined): string {
  return value
    .split(/,(?=\s*\S)/)
    .map((candidate) => {
      const [url, ...descriptors] = candidate.trim().split(/\s+/);
      if (!url) return candidate.trim();
      return [resolveUrl(url, base) ?? url, ...descriptors].join(" ");
    })
    .join(", ");
}

/** The document base URL: the first `<base href>` resolved against the response URL. */
export function documentBaseUrl($: CheerioAPI | undefined, responseUrl: string): string {
  const href = $?.("base[href]").first().attr("href");
  if (!href) return responseUrl;
  return resolveUrl(href, responseUrl) ?? responseUrl;
}

/** Attributes holding a single URL, resolved automatically by CSS extractors. */
export const URL_ATTRIBUTES = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "cite",
  "data",
  "background",
  "longdesc",
  "manifest",
  "codebase",
  "itemid",
  "data-src",
  "data-href",
  "data-url",
  "data-original",
  "data-lazy-src",
]);

/**
 * Whether an attribute of an element holds a URL to resolve. `action` is a
 * URL only on `<form>` (HTML); elsewhere it is ordinary data, such as a Turbo
 * Stream's `<turbo-stream action="append">`.
 */
export function isUrlAttribute(name: string, tagName: string | undefined): boolean {
  if (!URL_ATTRIBUTES.has(name)) return false;
  return name !== "action" || tagName === undefined || tagName.toLowerCase() === "form";
}

/** Attributes holding a `srcset`-style list. */
export const SRCSET_ATTRIBUTES = new Set(["srcset", "imagesrcset", "data-srcset"]);
