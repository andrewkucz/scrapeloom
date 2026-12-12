import type { FetchLike } from "../types/options.ts";
/** One recorded request/response pair. JSON-serializable. */
export interface Fixture {
  request: {
    method: string;
    /** Redacted request URL. */
    url: string;
    /** SHA-256 (hex) of the request body, for requests that have one. */
    bodySha256?: string;
  };
  response: {
    status: number;
    /** Redacted final URL, when it differs from the request URL (redirects). */
    url?: string;
    headers: Record<string, string>;
    /** UTF-8 body. */
    body?: string;
    /** Base64 body, for binary responses. */
    bodyBase64?: string;
  };
}
/** The JSON document written by `saveFixtures()`. */
export interface FixtureFile {
  version: 1;
  fixtures: Fixture[];
}
export interface Recorder {
  /** A fetch that performs real requests and records them. */
  fetch: FetchLike;
  /** Recorded fixtures, in request order. */
  fixtures(): Fixture[];
  clear(): void;
}
/**
 * Wraps a fetch implementation (default `globalThis.fetch`) so every response
 * is recorded as a {@link Fixture}.
 *
 * @example
 * ```ts
 * const recorder = recordFetch();
 * await run(definition, { inputs, fetch: recorder.fetch });
 * await saveFixtures("tests/fixtures/product.json", recorder.fixtures());
 * ```
 */
export declare function recordFetch(fetch?: FetchLike): Recorder;
export interface ReplayOptions {
  /**
   * What to do with a request that has no fixture: `error` (default) rejects
   * with a descriptive error, `404` answers with an empty 404 response.
   */
  unmatched?: "error" | "404";
}
/**
 * A fetch that answers from fixtures, matching on method, redacted URL, and
 * request body hash. Several fixtures for the same request are served in
 * order (the last one repeats).
 */
export declare function replayFetch(
  fixtures: readonly Fixture[],
  options?: ReplayOptions,
): FetchLike;
/** Writes fixtures to a JSON file (Node.js, Bun, Deno). */
export declare function saveFixtures(path: string, fixtures: readonly Fixture[]): Promise<void>;
/** Reads fixtures written by {@link saveFixtures} (Node.js, Bun, Deno). */
export declare function loadFixtures(path: string): Promise<Fixture[]>;
