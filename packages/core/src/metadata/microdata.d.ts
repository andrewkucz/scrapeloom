/**
 * WHATWG HTML Microdata extraction, producing the spec's JSON format:
 * https://html.spec.whatwg.org/multipage/microdata.html#json
 *
 * `{ type: string[], id?: string, properties: { [name]: (string | Item)[] } }`
 *
 * Implements property crawling with `itemref`, per-element value rules, URL
 * resolution for URL properties, and cycle protection.
 */
import type { CheerioAPI } from "cheerio/slim";
export interface MicrodataItem {
  type: string[];
  id?: string;
  properties: Record<string, (string | MicrodataItem)[]>;
}
export declare function extractMicrodata($: CheerioAPI, baseUrl: string): MicrodataItem[];
