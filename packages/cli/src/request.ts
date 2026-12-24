/**
 * Request options shared by every command that fetches: headers, an overall
 * timeout, and replaying or recording fixtures.
 */
import type { FetchLike } from "@scrapeloom/core";
import {
  type Fixture,
  loadFixtures,
  recordFetch,
  replayFetch,
  saveFixtures,
} from "@scrapeloom/core/testing";
import { resolve } from "node:path";
import { integer, list, type Options, text, UsageError, type Values } from "./args.ts";
import type { Io } from "./io.ts";

export const REQUEST_OPTIONS: Options = {
  header: {
    type: "string",
    short: "H",
    multiple: true,
    value: "name: value",
    help: "A request header for every request, merged over the definition's (e.g. -H 'Authorization: Bearer $TOKEN').",
  },
  timeout: {
    type: "string",
    value: "ms",
    help: "Give up after this many milliseconds (the whole command, not per request).",
  },
  fixtures: {
    type: "string",
    value: "file",
    help: "Replay recorded responses from a fixture file instead of the network (offline, deterministic).",
  },
  record: {
    type: "string",
    value: "file",
    help: "Record every response to a fixture file (secrets redacted), for --fixtures and tests.",
  },
};

export function parseHeaders(values: Values): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const header of list(values, "header")) {
    const colon = header.indexOf(":");
    const name = colon === -1 ? "" : header.slice(0, colon).trim();
    if (!name || !/^[!#$%&'*+.^_`|~\w-]+$/.test(name)) {
      throw new UsageError(`--header "${header}" must be "Name: value"`);
    }
    headers[name] = header.slice(colon + 1).trim();
  }
  return headers;
}

export interface Network {
  fetch: FetchLike;
  headers: Record<string, string>;
  /** `RequestInit` for every request: the headers and the deadline. */
  fetchOptions: RequestInit;
  signal: AbortSignal | undefined;
  timeout: number | undefined;
  /** Writes recorded fixtures, when `--record` was given. */
  finish(): Promise<void>;
  /** Runs `work`; a failure caused by the --timeout deadline becomes a `TimeoutError`. */
  guard<T>(work: () => Promise<T>): Promise<T>;
}

/** Builds the fetch, headers, and deadline from the request options. */
export async function network(io: Io, values: Values): Promise<Network> {
  const headers = parseHeaders(values);
  const timeout = integer(values, "timeout", { min: 1 });
  const signal = timeout === undefined ? undefined : AbortSignal.timeout(timeout);
  const fixturesPath = text(values, "fixtures");
  const recordPath = text(values, "record");
  if (fixturesPath && recordPath)
    throw new UsageError("--fixtures and --record exclude each other");

  let fetch = io.fetch;
  if (fixturesPath) {
    let fixtures: Fixture[];
    try {
      fixtures = await loadFixtures(resolve(io.cwd, fixturesPath));
    } catch (error) {
      throw new UsageError(`Could not read fixtures ${fixturesPath}: ${(error as Error).message}`);
    }
    fetch = replayFetch(fixtures);
  }
  const recorder = recordPath ? recordFetch(fetch) : undefined;
  if (recorder) fetch = recorder.fetch;

  return {
    fetch,
    headers,
    fetchOptions: {
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(signal ? { signal } : {}),
    },
    signal,
    timeout,
    finish: async () => {
      if (!recorder || !recordPath) return;
      await saveFixtures(resolve(io.cwd, recordPath), recorder.fixtures());
    },
    guard: async (work) => {
      try {
        return await work();
      } catch (error) {
        if (signal?.aborted) {
          const timeoutError = new Error(`Gave up after ${timeout} ms (--timeout)`);
          timeoutError.name = "TimeoutError";
          throw timeoutError;
        }
        throw error;
      }
    },
  };
}
