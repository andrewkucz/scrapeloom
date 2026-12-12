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

/** Attributes holding a `srcset`-style list. */
export const SRCSET_ATTRIBUTES = new Set(["srcset", "imagesrcset", "data-srcset"]);
