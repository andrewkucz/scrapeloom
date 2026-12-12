/**
 * Decodes a response body using (in order) a byte-order mark, the
 * `Content-Type` charset, an HTML `<meta charset>` / `http-equiv` declaration
 * in the first 1024 bytes, or an XML declaration. Defaults to UTF-8.
 */
export declare function decodeBody(
  bytes: Uint8Array,
  contentType: string | null,
  sniff: boolean,
): string;
export declare function headerCharset(contentType: string | null): string | undefined;
/** The lower-cased media type of a `Content-Type` header, without parameters. */
export declare function mediaType(contentType: string | null): string;
