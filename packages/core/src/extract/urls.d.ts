import type { CheerioAPI } from "cheerio/slim";
/** Resolves `value` against `base` (WHATWG URL). Returns `undefined` when unresolvable. */
export declare function resolveUrl(value: string, base: string | undefined): string | undefined;
/** Only http(s) URLs are ever fetched. */
export declare function isHttpUrl(url: string): boolean;
/** Resolves every URL candidate in a `srcset` / `imagesrcset` attribute, preserving descriptors. */
export declare function resolveSrcset(value: string, base: string | undefined): string;
/** The document base URL: the first `<base href>` resolved against the response URL. */
export declare function documentBaseUrl($: CheerioAPI | undefined, responseUrl: string): string;
/** Attributes holding a single URL, resolved automatically by CSS extractors. */
export declare const URL_ATTRIBUTES: Set<string>;
/** Attributes holding a `srcset`-style list. */
export declare const SRCSET_ATTRIBUTES: Set<string>;
