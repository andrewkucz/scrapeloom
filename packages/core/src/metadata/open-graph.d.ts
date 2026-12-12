/**
 * Open Graph grouped into objects, following the protocol's structured
 * property rules (https://ogp.me/#structured, https://ogp.me/#array):
 *
 * - `og:image`, `og:video`, and `og:audio` start a new object; following
 *   `og:image:width`, `og:image:alt`, ... describe the most recent one.
 * - Vertical namespaces (`article:*`, `book:*`, `profile:*`, `product:*`,
 *   `music:*`, `video:*`, ...) are grouped under their namespace.
 * - Repeated properties become arrays; numeric properties become numbers.
 *
 * ```json
 * { "title": "…", "type": "article",
 *   "image": [{ "url": "https://…/a.jpg", "width": 1200, "height": 630, "alt": "…" }],
 *   "article": { "published_time": "2024-01-01", "tag": ["a", "b"] } }
 * ```
 */
import type { CheerioAPI } from "cheerio/slim";
export type OpenGraphObjects = Record<string, unknown>;
export declare function extractOpenGraphObjects($: CheerioAPI, baseUrl: string): OpenGraphObjects;
