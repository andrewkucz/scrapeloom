/**
 * Masks credentials and secret-looking parameters (in the query string and
 * in `#key=value` fragments) so the URL can appear in errors, diagnostics,
 * and request logs. Relative or unparseable URLs are redacted too.
 */
export declare function redactUrl(url: string): string;
/**
 * Header names that carry credentials: the well-known ones plus anything
 * mentioning auth, tokens, keys, secrets, sessions, cookies, or signatures.
 */
export declare function isSensitiveHeader(name: string): boolean;
/** Returns header entries with secret values masked. */
export declare function redactHeaders(headers: Headers): Record<string, string>;
