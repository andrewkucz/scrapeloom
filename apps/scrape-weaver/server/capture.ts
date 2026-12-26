import type { FetchLike } from "@scrapeloom/core";
import type { CapturedResponse } from "./types.ts";

/** Bodies past this many characters are cut in the payload explorer. */
const MAX_BODY_CHARS = 2_000_000;

export interface Capture {
  fetch: FetchLike;
  /** Every response, in request order, once their bodies have been read. */
  responses(): Promise<CapturedResponse[]>;
}

/**
 * A `fetch` that records every response it returns, so Scrape Weaver can
 * show the bytes ScrapeLoom saw without making a second request.
 */
export function capturingFetch(base: FetchLike): Capture {
  const pending: Promise<CapturedResponse>[] = [];
  const fetchAndRecord: FetchLike = async (input, init) => {
    const started = performance.now();
    const response = await base(input, init);
    const method = init?.method ?? "GET";
    const url = response.url || input;
    // Read a copy alongside the engine, which consumes the original.
    pending.push(
      response
        .clone()
        .text()
        .catch(() => "")
        .then((text) => ({
          method,
          url,
          status: response.status,
          contentType: response.headers.get("content-type"),
          durationMs: Math.round(performance.now() - started),
          bytes: Buffer.byteLength(text),
          truncated: text.length > MAX_BODY_CHARS,
          body: text.length > MAX_BODY_CHARS ? text.slice(0, MAX_BODY_CHARS) : text,
        })),
    );
    return response;
  };
  return {
    fetch: fetchAndRecord,
    // A stream the engine stopped reading early (an event stream, say) may never end
    // on the copy, so don't wait for it for long.
    responses: async () => {
      const timeout = new Promise<null>((resolve) => setTimeout(resolve, 2_000, null));
      const read = await Promise.all(pending.map((p) => Promise.race([p, timeout])));
      return read.filter((r) => r !== null);
    },
  };
}
