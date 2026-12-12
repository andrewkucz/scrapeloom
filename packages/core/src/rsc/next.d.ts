/**
 * Extraction of inline Next.js App Router Flight data from HTML:
 * `<script>self.__next_f.push([1, "…"])</script>` calls.
 *
 * Adapted from scrape-ts (MIT, Andrew Kuczynski). Push call arguments are
 * located with a quote-aware scanner and parsed as JSON (never evaluated).
 * Row types: `0` bootstrap, `1` Flight text, `2` form state, `3` base64
 * binary Flight data (Next.js ≥14). Types 1 and 3 are concatenated in order.
 */
import type { CheerioAPI } from "cheerio/slim";
export interface NextFlightExtraction {
  /** Concatenated Flight bytes, or `undefined` when no payload rows exist. */
  payload?: Uint8Array;
  /** Whether any push call was seen at all. */
  found: boolean;
  /** Push calls that could not be parsed. */
  diagnostics: string[];
}
export declare function extractNextFlight($: CheerioAPI): NextFlightExtraction;
