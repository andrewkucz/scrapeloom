/**
 * Decoder for `text/remix-deferred` bodies (Remix v1/v2 `defer()` loaders).
 *
 * The body is a JSON object of critical data whose deferred keys hold
 * `"__deferred_promise:<key>"` placeholders, followed by blank-line separated
 * `data:{"<key>": value}` and `error:{"<key>": {message, stack}}` sections.
 *
 * This is a compact, synchronous reimplementation of the format handled by
 * Remix's `parseDeferredReadableStream` (scrape-ts vendored Remix's streaming
 * implementation; a complete body only needs this).
 */
/** Matches a `text/remix-deferred` Content-Type header value. */
export declare const TEXT_REMIX_DEFERRED_CONTENT_TYPE: RegExp;
/** Decodes a complete Remix deferred body. Rejected values become `{ name, message }`. */
export declare function parseRemixDeferredBody(body: string): unknown;
