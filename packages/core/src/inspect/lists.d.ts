/**
 * Heuristics that find repeated structures (product grids, result lists,
 * article cards), tables, and pagination links in an HTML document, and
 * propose extractors for them.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { Extractor } from "../types/definition.ts";
export interface ListCandidate {
  /** Selector matching every item. */
  selector: string;
  count: number;
  /** Proposed per-item fields. */
  fields: Record<string, Extractor>;
  /** Heuristic quality score (higher is better). */
  score: number;
}
export interface TableCandidate {
  selector: string;
  rows: number;
  /** Column names (empty for headerless tables). */
  columns: string[];
}
export interface PaginationCandidate {
  /** Extractor for the next page's URL. */
  next: Extractor;
  /** The URL it currently resolves to. */
  url: string;
}
/** Finds groups of three or more similar sibling elements, best first. */
export declare function detectLists($: CheerioAPI, limit?: number): ListCandidate[];
/** Tables with at least two rows. */
export declare function detectTables($: CheerioAPI, limit?: number): TableCandidate[];
/** Finds "next page" links: `rel=next`, then links labelled "Next" (or ›, », →) or classed `next`. */
export declare function detectPagination($: CheerioAPI, baseUrl: string): PaginationCandidate[];
