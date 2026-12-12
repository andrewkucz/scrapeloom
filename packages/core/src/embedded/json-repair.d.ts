/**
 * Tolerant JSON parsing for data embedded in pages.
 *
 * Tries, in order:
 * 1. `JSON.parse`.
 * 2. Escaping raw control characters inside string literals (hand-written
 *    JSON-LD often contains literal newlines) — from scrape-ts.
 * 3. Stripping HTML comment / CDATA wrappers and decoding HTML-escaped quotes.
 * 4. Relaxed JavaScript literal syntax (comments, trailing commas, single
 *    quotes, unquoted keys) via the safe literal converter.
 *
 * Throws the original `JSON.parse` error when every strategy fails.
 */
export declare function parseJsonValue(text: string): unknown;
