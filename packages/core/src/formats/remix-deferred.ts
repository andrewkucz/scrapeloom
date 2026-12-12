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
export const TEXT_REMIX_DEFERRED_CONTENT_TYPE: RegExp = /\btext\/remix-deferred\b/i;

const PLACEHOLDER = "__deferred_promise:";

/** Decodes a complete Remix deferred body. Rejected values become `{ name, message }`. */
export function parseRemixDeferredBody(body: string): unknown {
  const sections = body.split(/\n\n/).filter((section) => section.trim() !== "");
  if (sections.length === 0) throw new SyntaxError("Empty remix-deferred body");

  const critical: unknown = JSON.parse(sections[0]!);
  if (!critical || typeof critical !== "object" || Array.isArray(critical)) {
    throw new SyntaxError("remix-deferred critical data must be an object");
  }
  const data = critical as Record<string, unknown>;

  for (const section of sections.slice(1)) {
    const colon = section.indexOf(":");
    const event = section.slice(0, colon).trim();
    if (colon === -1 || (event !== "data" && event !== "error")) {
      throw new SyntaxError(`Invalid remix-deferred section: ${section.slice(0, 40)}`);
    }
    const payload = JSON.parse(section.slice(colon + 1)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(payload)) {
      if (data[key] !== `${PLACEHOLDER}${key}`) continue;
      data[key] =
        event === "data"
          ? value
          : {
              name: "Error",
              message: (value as { message?: string } | null)?.message ?? String(value),
            };
    }
  }

  // Never-settled placeholders become undefined.
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "string" && value === `${PLACEHOLDER}${key}`) data[key] = undefined;
  }
  return data;
}
