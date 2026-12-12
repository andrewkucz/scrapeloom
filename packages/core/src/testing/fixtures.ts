/**
 * Recording and replaying HTTP responses as JSON fixtures.
 *
 * Fixtures never contain credentials: request URLs are redacted with the
 * same rules as errors and logs (secret-looking query parameters, user info),
 * request headers are not stored, request bodies are stored only as a
 * SHA-256 hash (enough to tell GraphQL/POST requests apart), and secret
 * response headers (`set-cookie`, ...) are masked. Response bodies are stored
 * as received — review recorded fixtures before committing them if a site
 * echoes personal data.
 */
import { redactHeaders, redactUrl } from "../http/redact.ts";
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
export function recordFetch(fetch: FetchLike = globalThis.fetch): Recorder {
  // Slots are reserved when a request starts, so fixtures stay in request order
  // even when concurrent requests finish out of order.
  const recorded: (Fixture | undefined)[] = [];
  const recordingFetch: FetchLike = async (url, init) => {
    const slot = recorded.length;
    recorded.push(undefined);
    const response = await fetch(url, init);
    const bodySha256 = await hashBody(init?.body);
    const finalUrl = response.url || url;
    const headers = redactHeaders(response.headers);
    // The recorded body is already decoded.
    delete headers["content-encoding"];
    delete headers["content-length"];
    const record = (bytes: Uint8Array) => {
      const text = decodeUtf8(bytes);
      recorded[slot] = {
        request: {
          method: (init?.method ?? "GET").toUpperCase(),
          url: redactUrl(url),
          ...(bodySha256 ? { bodySha256 } : {}),
        },
        response: {
          status: response.status,
          ...(finalUrl !== url ? { url: redactUrl(finalUrl) } : {}),
          headers,
          ...(text === undefined ? { bodyBase64: toBase64(bytes) } : { body: text }),
        },
      };
    };
    // A stream that may never end (event streams) is recorded as it is read,
    // up to the point where the reader stopped.
    if (response.body && STREAMING_TYPES.test(response.headers.get("content-type") ?? "")) {
      return recordStream(response, record);
    }
    record(new Uint8Array(await response.clone().arrayBuffer()));
    return response;
  };
  return {
    fetch: recordingFetch,
    fixtures: () =>
      structuredClone(recorded.filter((fixture): fixture is Fixture => fixture !== undefined)),
    clear: () => {
      recorded.length = 0;
    },
  };
}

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
export function replayFetch(fixtures: readonly Fixture[], options: ReplayOptions = {}): FetchLike {
  const queues = new Map<string, Fixture[]>();
  for (const fixture of fixtures) {
    const key = fixtureKey(fixture.request.method, fixture.request.url, fixture.request.bodySha256);
    const queue = queues.get(key);
    if (queue) queue.push(fixture);
    else queues.set(key, [fixture]);
  }
  return async (url, init) => {
    init?.signal?.throwIfAborted();
    const method = (init?.method ?? "GET").toUpperCase();
    const key = fixtureKey(method, redactUrl(url), await hashBody(init?.body));
    const queue = queues.get(key);
    const fixture = queue && (queue.length > 1 ? queue.shift()! : queue[0]!);
    if (!fixture) {
      if (options.unmatched === "404") return withUrl(new Response("", { status: 404 }), url);
      throw new Error(
        `No fixture for ${method} ${redactUrl(url)} (${fixtures.length} fixture(s) loaded). Re-record the fixtures if the definition changed.`,
      );
    }
    const body =
      fixture.response.bodyBase64 !== undefined
        ? fromBase64(fixture.response.bodyBase64)
        : (fixture.response.body ?? "");
    // Statuses (and HEAD responses) that cannot carry a body.
    const bodiless = method === "HEAD" || [204, 205, 304].includes(fixture.response.status);
    const response = new Response(bodiless ? null : (body as BodyInit), {
      status: fixture.response.status,
      headers: fixture.response.headers,
    });
    return withUrl(response, fixture.response.url ?? url);
  };
}

function fixtureKey(method: string, url: string, bodySha256: string | undefined): string {
  return `${method} ${url}${bodySha256 ? ` ${bodySha256}` : ""}`;
}

function withUrl(response: Response, url: string): Response {
  Object.defineProperty(response, "url", { value: url });
  return response;
}

async function hashBody(body: RequestInit["body"] | undefined): Promise<string | undefined> {
  if (body === undefined || body === null) return undefined;
  let bytes: Uint8Array;
  if (typeof body === "string") bytes = new TextEncoder().encode(body);
  else if (body instanceof URLSearchParams) bytes = new TextEncoder().encode(body.toString());
  else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
  else if (ArrayBuffer.isView(body))
    bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  else if (typeof Blob !== "undefined" && body instanceof Blob)
    bytes = new Uint8Array(await body.arrayBuffer());
  else if (typeof FormData !== "undefined" && body instanceof FormData) {
    // Multipart encoding uses a random boundary, so hash the entries instead.
    const entries: unknown[] = [];
    for (const [name, value] of body) {
      entries.push([
        name,
        typeof value === "string"
          ? value
          : {
              name: value.name,
              type: value.type,
              sha256: await sha256(new Uint8Array(await value.arrayBuffer())),
            },
      ]);
    }
    bytes = new TextEncoder().encode(JSON.stringify(entries));
  }
  // Streams cannot be read without consuming them; such requests match on method and URL only.
  else return undefined;
  return sha256(bytes);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const STREAMING_TYPES =
  /^\s*(?:text\/event-stream|application\/(?:x-)?(?:ndjson|jsonl|jsonlines|json-seq))\s*(?:;|$)/i;

/** Passes a streamed body through, recording the bytes read when it ends or is cancelled. */
function recordStream(response: Response, record: (bytes: Uint8Array) => void): Response {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    record(bytes);
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          controller.close();
        } else {
          chunks.push(value);
          controller.enqueue(value);
        }
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
  const copy = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperty(copy, "url", { value: response.url });
  return copy;
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Writes fixtures to a JSON file (Node.js, Bun, Deno). */
export async function saveFixtures(path: string, fixtures: readonly Fixture[]): Promise<void> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(path), { recursive: true });
  const file: FixtureFile = { version: 1, fixtures: [...fixtures] };
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
}

/** Reads fixtures written by {@link saveFixtures} (Node.js, Bun, Deno). */
export async function loadFixtures(path: string): Promise<Fixture[]> {
  const { readFile } = await import("node:fs/promises");
  const file = JSON.parse(await readFile(path, "utf8")) as FixtureFile | Fixture[];
  return Array.isArray(file) ? file : file.fixtures;
}
