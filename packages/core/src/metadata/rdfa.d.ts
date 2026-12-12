/**
 * RDFa Lite 1.1 (https://www.w3.org/TR/rdfa-lite/) extraction, producing
 * items in the same shape as microdata:
 *
 * `{ type: string[], id?: string, properties: { [name]: (string | RdfaItem)[] } }`
 *
 * Supports the five RDFa Lite attributes — `vocab`, `typeof`, `property`,
 * `resource`, `prefix` — plus RDFa Core's `about`, `content`, `datatype`
 * (ignored), and `href`/`src` object values. Types and property names are
 * reported as written when they use a declared or well-known prefix
 * (`og:title`, `schema:name`) and relative to `vocab` otherwise (`name`);
 * `vocabulary` records the vocabulary in effect for each item.
 *
 * Properties outside any `typeof` item describe the document itself and are
 * returned as a first item with `type: []` and `id` set to the page URL.
 */
import type { CheerioAPI } from "cheerio/slim";
export interface RdfaItem {
  type: string[];
  id?: string;
  /** The `vocab` in effect where the item was declared. */
  vocabulary?: string;
  properties: Record<string, (string | RdfaItem)[]>;
}
export declare function extractRdfa($: CheerioAPI, baseUrl: string): RdfaItem[];
