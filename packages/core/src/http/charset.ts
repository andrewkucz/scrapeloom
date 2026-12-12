/**
 * Decodes a response body using (in order) a byte-order mark, the
 * `Content-Type` charset, an HTML `<meta charset>` / `http-equiv` declaration
 * in the first 1024 bytes, or an XML declaration. Defaults to UTF-8.
 */
export function decodeBody(bytes: Uint8Array, contentType: string | null, sniff: boolean): string {
  const label =
    bomCharset(bytes) ?? headerCharset(contentType) ?? (sniff ? sniffCharset(bytes) : undefined);
  return decode(bytes, label ?? "utf-8");
}

function decode(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function bomCharset(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  return undefined;
}

export function headerCharset(contentType: string | null): string | undefined {
  if (!contentType) return undefined;
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  return match?.[1]?.toLowerCase();
}

function sniffCharset(bytes: Uint8Array): string | undefined {
  // ASCII-compatible prescan of the first 1024 bytes (HTML spec §13.2.3.2, simplified).
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const meta =
    /<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9_\-:.]+)/i.exec(head) ??
    /<\?xml[^>]+encoding\s*=\s*["']([A-Za-z0-9_\-.]+)["']/i.exec(head);
  return meta?.[1]?.toLowerCase();
}

/** The lower-cased media type of a `Content-Type` header, without parameters. */
export function mediaType(contentType: string | null): string {
  return (contentType ?? "").split(";", 1)[0]!.trim().toLowerCase();
}
