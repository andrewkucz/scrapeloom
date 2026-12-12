import type { FetchLike } from "../src/index.ts";

export interface FixtureResponse {
  body?: string | Uint8Array;
  status?: number;
  headers?: Record<string, string>;
  /** Final URL after redirects (defaults to the requested URL). */
  url?: string;
}

export type Route =
  | FixtureResponse
  | ((
      url: string,
      init: RequestInit | undefined,
    ) => FixtureResponse | Response | Promise<FixtureResponse | Response>);

export interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
  headers: Headers;
  body: string | undefined;
}

/**
 * Fixture-based fetch: maps URLs (exact, or `*` suffix for prefixes) to
 * responses, records every call, and 404s on unknown URLs.
 */
export function fixtureFetch(routes: Record<string, Route>): {
  fetch: FetchLike;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    init?.signal?.throwIfAborted();
    calls.push({
      url,
      init,
      headers: new Headers(init?.headers),
      body:
        typeof init?.body === "string" || init?.body instanceof URLSearchParams
          ? init.body.toString()
          : undefined,
    });
    const route =
      routes[url] ??
      Object.entries(routes).find(
        ([pattern]) => pattern.endsWith("*") && url.startsWith(pattern.slice(0, -1)),
      )?.[1];
    if (!route) return toResponse({ status: 404, body: "not found" }, url);
    const result = typeof route === "function" ? await route(url, init) : route;
    return result instanceof Response ? result : toResponse(result, url);
  };
  return { fetch, calls };
}

function toResponse(fixture: FixtureResponse, url: string): Response {
  const response = new Response((fixture.body ?? "") as BodyInit, {
    status: fixture.status ?? 200,
    headers: fixture.headers ?? {},
  });
  Object.defineProperty(response, "url", { value: fixture.url ?? url });
  return response;
}

export const html = (body: string, extra: Omit<FixtureResponse, "body"> = {}): FixtureResponse => ({
  ...extra,
  body,
  headers: { "content-type": "text/html; charset=utf-8", ...extra.headers },
});

export const json = (
  value: unknown,
  extra: Omit<FixtureResponse, "body"> = {},
): FixtureResponse => ({
  ...extra,
  body: JSON.stringify(value),
  headers: { "content-type": "application/json", ...extra.headers },
});

export const text = (
  body: string,
  contentType: string,
  extra: Omit<FixtureResponse, "body"> = {},
): FixtureResponse => ({
  ...extra,
  body,
  headers: { "content-type": contentType, ...extra.headers },
});

/** Wraps a Flight payload the way Next.js App Router inlines it. */
export function nextFlightHtml(...payloads: string[]): string {
  return `<!doctype html><html><head><title>RSC</title></head><body><main>Hydrating</main>
<script>(self.__next_f=self.__next_f||[]).push([0])</script>
${payloads.map((payload) => `<script>self.__next_f.push(${JSON.stringify([1, payload])})</script>`).join("\n")}
</body></html>`;
}

/** Resolves with the rejection reason (typed loosely for assertions); fails if the promise resolves. */
// oxlint-disable-next-line no-explicit-any
export function failure(promise: Promise<unknown>): Promise<any> {
  return promise.then(
    (value) => {
      throw new Error(
        `Expected a rejection, but the promise resolved with ${JSON.stringify(value)}`,
      );
    },
    (error: unknown) => error,
  );
}
