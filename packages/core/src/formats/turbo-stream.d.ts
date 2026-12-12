/** Matches a `text/x-script` Content-Type header value. */
export declare const TEXT_X_SCRIPT_CONTENT_TYPE: RegExp;
/**
 * Decodes a `text/x-script` response body (React Router 7 / Remix single
 * fetch turbo-stream) into plain, JSON-friendly data.
 *
 * The whole body must already be available, so streamed promises are replaced
 * by the value they settled with (a rejection by its reason). Promises the
 * stream never settled become `undefined`. Other rich types are flattened for
 * readability: `Map` becomes an object (or an array of `[key, value]` entries
 * when a key is not a string or number), `Set` an array, `URL` and `RegExp`
 * strings, and errors `{ name, message, stack? }`. React Router's
 * `ErrorResponse` becomes `{ status, statusText, data }`. Dates, bigints and
 * symbols are kept as is.
 *
 * @throws SyntaxError when the body is not a valid turbo-stream payload.
 */
export declare function parseTextXScriptTurboStreamBody<T = unknown>(body: string): T;
