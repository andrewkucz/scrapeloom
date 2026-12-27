/**
 * The proxy (`POST /connections/:id/fetch`): one HTTP request sent as a connection, without
 * the caller ever holding its secrets.
 *
 * - Site logins: only to the site's domains, through `sessionFetch` (the session's cookies and
 *   headers, redirects followed only inside the site). Cookies the site rotates are saved.
 * - OAuth accounts: only to the app's `apiDomains`, with `Authorization: Bearer`; the token is
 *   refreshed first when it's about to expire, and once more after a 401.
 *
 * Private and loopback hosts are refused. A 401 from the site doesn't mark a session expired:
 * one endpoint refusing says little about the session (only checks decide that).
 */
import { isTextContentType, type ProxyRequest, type ProxyResponse } from "@scrapeloom/client";
import { type FetchLike, SessionError, sessionFetch, urlInDomains } from "@scrapeloom/sites";
import { ApiError, badRequest, toApiError } from "../api-error.ts";
import type { ConnectionRow } from "../db/schema.ts";
import { appApiDomains } from "../oauth/apps.ts";
import { oauthCredentialFor } from "../oauth/flow.ts";
import { sessionFor } from "../sites/sessions.ts";
import { db } from "../db/database.ts";
import { bearerFetch } from "./bearer.ts";
import { guardedFetch, hostRefusal } from "./fetch.ts";
import { touchConnection } from "./store.ts";

/** The largest response body the proxy returns. */
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** Request headers the proxy sets itself, or that make no sense to forward. */
const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "cookie",
  "content-length",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "proxy-authorization",
  "te",
  "trailer",
  // The method is the request's own: no overriding it past the grant's effect ceiling.
  "x-http-method-override",
  "x-http-method",
  "x-method-override",
]);
/** Response headers that don't survive the trip (fetch already decoded the body). */
const DROPPED_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "content-encoding",
  "content-length",
  "connection",
  "keep-alive",
  "transfer-encoding",
]);

export interface ProxyOptions {
  signal?: AbortSignal;
  /** The underlying fetch (tests). Default: egress, refusing private hosts. */
  fetch?: FetchLike;
}

function requestHeaders(input: Record<string, string> | undefined): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(input ?? {})) {
    if (!DROPPED_REQUEST_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  }
  return headers;
}

function requestBody(
  input: ProxyRequest,
  method: string,
): Uint8Array<ArrayBuffer> | string | undefined {
  if (input.body === undefined || input.body === "") return undefined;
  if (method === "GET" || method === "HEAD")
    throw badRequest(`A ${method} request can't have a body`);
  return input.bodyEncoding === "base64"
    ? new Uint8Array(Buffer.from(input.body, "base64"))
    : input.body;
}

async function readBody(res: Response): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const tooLarge = () =>
  new ApiError(
    502,
    "UPSTREAM_FAILED",
    `The response is larger than ${MAX_RESPONSE_BYTES / 1024 / 1024} MB, the proxy's limit`,
  );

const decoder = new TextDecoder("utf-8", { fatal: true });

async function toProxyResponse(res: Response, url: string): Promise<ProxyResponse> {
  const headers: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    if (!DROPPED_RESPONSE_HEADERS.has(name)) headers[name] = value;
  });
  const bytes = await readBody(res);
  const contentType = res.headers.get("content-type");
  let body: string | null = null;
  if (isTextContentType(contentType)) {
    try {
      body = decoder.decode(bytes);
    } catch {
      body = null;
    }
  }
  return body !== null
    ? { status: res.status, statusText: res.statusText, url, headers, body, bodyEncoding: "utf8" }
    : {
        status: res.status,
        statusText: res.statusText,
        url,
        headers,
        body: Buffer.from(bytes).toString("base64"),
        bodyEncoding: "base64",
      };
}

function upstreamFailed(error: unknown): ApiError {
  if (error instanceof ApiError || error instanceof SessionError) return toApiError(error);
  const timeout =
    error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
  return new ApiError(
    502,
    "UPSTREAM_FAILED",
    timeout
      ? `The site didn't answer within ${TIMEOUT_MS / 1000} seconds`
      : `Couldn't reach the site: ${error instanceof Error ? error.message : String(error)}`,
    { retryable: true },
  );
}

function signalFor(opts: ProxyOptions): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
}

/** Sends one request as a connection. */
export async function proxyRequest(
  row: ConnectionRow,
  input: ProxyRequest,
  opts: ProxyOptions = {},
): Promise<ProxyResponse> {
  const method = (input.method ?? "GET").toUpperCase();
  const refused = hostRefusal(input.url);
  if (refused) throw new ApiError(400, "OUTSIDE_DOMAINS", refused);
  const result =
    row.kind === "site"
      ? await proxySite(row, input, method, opts)
      : await proxyOAuth(row, input, method, opts);
  await touchConnection(row);
  return result;
}

async function proxySite(
  row: ConnectionRow,
  input: ProxyRequest,
  method: string,
  opts: ProxyOptions,
): Promise<ProxyResponse> {
  const usable = await sessionFor(row);
  if (!urlInDomains(input.url, usable.domains)) {
    throw new ApiError(
      400,
      "OUTSIDE_DOMAINS",
      `This connection is for ${usable.domains.join(", ")}; it can't send to ${new URL(input.url).hostname}`,
    );
  }
  const signal = signalFor(opts);
  const sf = sessionFetch(usable.session, { fetch: opts.fetch ?? guardedFetch({ signal }) });
  try {
    const res = await sf.fetch(input.url, {
      method,
      headers: requestHeaders(input.headers),
      body: requestBody(input, method),
      redirect: input.redirect === "manual" ? "manual" : "follow",
      signal,
    });
    return await toProxyResponse(res, sf.url ?? input.url);
  } catch (error) {
    throw upstreamFailed(error);
  } finally {
    if (sf.changed) {
      await usable.persist(sf.cookies).catch((error: unknown) => {
        console.error("[proxy] Couldn't save rotated cookies", error);
      });
    }
  }
}

async function proxyOAuth(
  row: ConnectionRow,
  input: ProxyRequest,
  method: string,
  opts: ProxyOptions,
): Promise<ProxyResponse> {
  const app = row.oauthAppId
    ? await db
        .selectFrom("oauthApp")
        .selectAll()
        .where("id", "=", row.oauthAppId)
        .executeTakeFirst()
    : undefined;
  if (!app) throw new ApiError(409, "CONFLICT", "The connection's OAuth app was deleted");
  const domains = appApiDomains(app);
  if (!domains.length) {
    throw new ApiError(
      400,
      "OUTSIDE_DOMAINS",
      `${app.name} has no API domains, so its tokens can't be sent anywhere: add them to the OAuth app`,
    );
  }
  if (!urlInDomains(input.url, domains)) {
    throw new ApiError(
      400,
      "OUTSIDE_DOMAINS",
      `${app.name}'s tokens only go to ${domains.join(", ")}, not ${new URL(input.url).hostname}`,
    );
  }
  const signal = signalFor(opts);
  const base = opts.fetch ?? guardedFetch({ signal });
  const body = requestBody(input, method);
  const send = async (accessToken: string) => {
    const bf = bearerFetch({ accessToken, domains, base, offDomain: "return" });
    const res = await bf.fetch(input.url, {
      method,
      headers: requestHeaders(input.headers),
      body,
      redirect: input.redirect === "manual" ? "manual" : "follow",
      signal,
    });
    return { res, url: bf.url ?? input.url };
  };

  try {
    let credential = await oauthCredentialFor(row);
    let { res, url } = await send(credential.accessToken);
    if (res.status === 401 && credential.refreshToken) {
      // The provider may have revoked the token early: refresh once and try again.
      await res.body?.cancel().catch(() => {});
      credential = await oauthCredentialFor(
        (await db
          .selectFrom("connection")
          .selectAll()
          .where("id", "=", row.id)
          .executeTakeFirst()) ?? row,
        { force: true },
      );
      ({ res, url } = await send(credential.accessToken));
    }
    return await toProxyResponse(res, url);
  } catch (error) {
    throw upstreamFailed(error);
  }
}
