/**
 * The Scrape Weaver API client. One instance per server and token:
 *
 *   const weaver = createWeaverClient({ url: "https://weaver.example.com", token: "swk_…" });
 *   const orders = await weaver.capabilities.run("shop", "orders.list", { connection: id });
 *
 * Every method throws a `WeaverError` for an error response, with the API's `code`.
 */
import type {
  AccessToken,
  Capability,
  CapabilityRunInput,
  CapabilityRunResult,
  ConnectSession,
  ConnectSessionCreated,
  ConnectSessionInput,
  Connection,
  ConnectionKind,
  ConnectionUpdate,
  ErrorBody,
  Me,
  OAuthApp,
  ProxyRequest,
  ProxyResponse,
  SavedScraper,
  ScraperFilter,
  ScraperListInput,
  ScraperPage,
  ScraperRunInput,
  ScraperRunResult,
  Site,
  SiteConnectionInput,
  SiteInput,
  WeaverErrorCode,
} from "./types.ts";

/** API tokens start with this. */
export const API_TOKEN_PREFIX = "swk_";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface WeaverClientOptions {
  /** The server, e.g. `https://weaver.example.com`. */
  url: string;
  /**
   * An API token (`swk_…`): a personal one from Settings › API tokens, or the scoped one an
   * app gets by pairing (`connectSessions.create` without a token). Without one, only
   * `connectSessions` work, to pair.
   */
  token?: string;
  /** Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /** Per request (default 120 s: capability runs can take a while). */
  timeoutMs?: number;
}

export class WeaverError extends Error {
  readonly status: number;
  readonly code: WeaverErrorCode;
  readonly reason?: string;
  readonly retryable: boolean;
  readonly upstreamStatus?: number;
  readonly issues?: { path: string; message: string }[];

  constructor(status: number, body: ErrorBody["error"]) {
    super(body.message);
    this.name = "WeaverError";
    this.status = status;
    this.code = body.code;
    this.reason = body.reason;
    this.retryable = body.retryable ?? (status === 429 || status >= 500);
    this.upstreamStatus = body.status;
    this.issues = body.issues;
  }
}

const enc = encodeURIComponent;

export type WeaverClient = ReturnType<typeof createWeaverClient>;

export function createWeaverClient(options: WeaverClientOptions) {
  const base = `${options.url.replace(/\/+$/, "")}/api/v1`;
  const fetchFn: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { bearer?: string | null; timeoutMs?: number } = {},
  ): Promise<T> {
    const bearer = opts.bearer === undefined ? options.token : opts.bearer;
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers: {
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? options.timeoutMs ?? 120_000),
      });
    } catch (e) {
      throw new WeaverError(0, {
        code: "UPSTREAM_FAILED",
        message: `Couldn't reach Scrape Weaver: ${(e as Error).message}`,
        retryable: true,
      });
    }
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON (a proxy's error page): reported below.
    }
    if (!res.ok) {
      const error = (parsed as Partial<ErrorBody> | null)?.error;
      throw new WeaverError(
        res.status,
        error?.code
          ? error
          : {
              code: res.status === 401 ? "UNAUTHENTICATED" : "INTERNAL",
              message: `Scrape Weaver answered ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`,
            },
      );
    }
    return parsed as T;
  }

  const query = (params: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
    const s = q.toString();
    return s ? `?${s}` : "";
  };

  const listScrapers = ({ limit, ...input }: ScraperListInput = {}) =>
    call<ScraperPage>(
      "GET",
      `/scrapers${query({ ...input, limit: limit === undefined ? undefined : String(limit) })}`,
    );

  return {
    /** Who the token acts for. */
    me: () => call<Me>("GET", "/me"),

    sites: {
      list: () => call<{ sites: Site[] }>("GET", "/sites").then((r) => r.sites),
      /** By id or slug. */
      get: (site: string) => call<Site>("GET", `/sites/${enc(site)}`),
      create: (input: SiteInput) => call<Site>("POST", "/sites", input),
    },

    capabilities: {
      /** A site's active capabilities. */
      list: (site: string) =>
        call<{ capabilities: Capability[] }>("GET", `/sites/${enc(site)}/capabilities`).then(
          (r) => r.capabilities,
        ),
      /**
       * Runs a capability as a connection. Fails with `CAPABILITY_FAILED` (see `reason`),
       * `SIGN_IN_REQUIRED` when the session expired, or `NO_BRIDGE` for browser capabilities
       * without a connected bridge.
       */
      run: (site: string, key: string, input: CapabilityRunInput) =>
        call<CapabilityRunResult>(
          "POST",
          `/sites/${enc(site)}/capabilities/${enc(key)}/run`,
          input,
        ),
    },

    connections: {
      list: (filter: { site?: string; app?: string; kind?: ConnectionKind } = {}) =>
        call<{ connections: Connection[] }>("GET", `/connections${query(filter)}`).then(
          (r) => r.connections,
        ),
      get: (id: string) => call<Connection>("GET", `/connections/${enc(id)}`),
      /**
       * Adds a site login (personal tokens only; apps use a `site` connect session, so the
       * password is typed into Scrape Weaver). Sign it in with a `repair` connect session.
       */
      create: (input: SiteConnectionInput) => call<Connection>("POST", "/connections", input),
      update: (id: string, input: ConnectionUpdate) =>
        call<Connection>("PATCH", `/connections/${enc(id)}`, input),
      delete: (id: string) => call<{ ok: true }>("DELETE", `/connections/${enc(id)}`),
      /** Checks a site session now (an OAuth connection refreshes its token if it must). */
      check: (id: string) => call<Connection>("POST", `/connections/${enc(id)}/check`),
      /**
       * Sends a request as the connection: a site login's session (only to the site's domains)
       * or an OAuth token (only to the app's API domains). Cookies the site rotates are kept.
       */
      fetch: (id: string, request: ProxyRequest) =>
        call<ProxyResponse>("POST", `/connections/${enc(id)}/fetch`, request),
      /** A fresh OAuth access token (refreshed when it's about to expire). OAuth only. */
      token: (id: string) => call<AccessToken>("POST", `/connections/${enc(id)}/token`),
    },

    /** OAuth apps are managed in Scrape Weaver's UI; personal tokens can read them. */
    oauthApps: {
      list: () => call<{ apps: OAuthApp[] }>("GET", "/oauth-apps").then((r) => r.apps),
      get: (app: string) => call<OAuthApp>("GET", `/oauth-apps/${enc(app)}`),
    },

    /**
     * Hand the person to Scrape Weaver: send them to the session's `url`, then poll `get` until
     * it settles. Without a token, `create` pairs this app with the account that approves it and
     * the completed session carries a scoped `token` (once); keep the `pollToken` until then.
     */
    connectSessions: {
      create: (input: ConnectSessionInput) =>
        call<ConnectSessionCreated>("POST", "/connect-sessions", input),
      /**
       * The session now, or (with `wait`, in seconds, up to 25) when it next changes. Pass the
       * `pollToken` for a pairing session.
       */
      get: (id: string, opts: { wait?: number; pollToken?: string } = {}) =>
        call<ConnectSession>(
          "GET",
          `/connect-sessions/${enc(id)}${query({ wait: opts.wait ? String(opts.wait) : undefined })}`,
          undefined,
          {
            ...(opts.pollToken ? { bearer: opts.pollToken } : {}),
            timeoutMs: ((opts.wait ?? 0) + 30) * 1000,
          },
        ),
      cancel: (id: string, opts: { pollToken?: string } = {}) =>
        call<ConnectSession>(
          "DELETE",
          `/connect-sessions/${enc(id)}`,
          undefined,
          opts.pollToken ? { bearer: opts.pollToken } : {},
        ),
    },

    /** A scoped token's grant: give back one connection, or the whole grant (the token stops working). */
    grant: {
      release: (connectionId: string) =>
        call<{ ok: true }>("DELETE", `/grant/connections/${enc(connectionId)}`),
      revoke: () => call<{ ok: true }>("DELETE", "/grant"),
    },

    scrapers: {
      /** One page of your scrapers, or of everyone's public ones (`scope: "public"`). */
      list: listScrapers,
      /** Every scraper the filter matches, fetching pages as they're needed. */
      async *listAll(filter: ScraperFilter = {}): AsyncGenerator<SavedScraper, void, undefined> {
        let cursor: string | undefined;
        do {
          const page = await listScrapers({ ...filter, limit: 100, cursor });
          yield* page.scrapers;
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
      },
      /** Runs a saved scraper, optionally as a site connection. */
      run: (id: string, input: ScraperRunInput = {}) =>
        call<ScraperRunResult>("POST", `/scrapers/${enc(id)}/run`, input),
    },
  };
}

const TEXT =
  /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded)|[^;]*\+(json|xml))/i;

function encodeBody(
  body: BodyInit | null | undefined,
):
  | Promise<Pick<ProxyRequest, "body" | "bodyEncoding">>
  | Pick<ProxyRequest, "body" | "bodyEncoding"> {
  if (body === null || body === undefined) return {};
  if (typeof body === "string") return { body };
  if (body instanceof URLSearchParams) return { body: body.toString() };
  return new Response(body).arrayBuffer().then((buf) => ({
    body: bytesToBase64(new Uint8Array(buf)),
    bodyEncoding: "base64" as const,
  }));
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * A `fetch` that sends every request through a connection (`connections.fetch`), for code that
 * takes a fetch function: an HTTP client, or `run()` from `@scrapeloom/core`. Requests outside
 * the connection's domains reject with a `WeaverError` (`OUTSIDE_DOMAINS`).
 */
export function connectionFetch(client: WeaverClient, connectionId: string): FetchLike {
  return async (input, init = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => (headers[name] = value));
    const res = await client.connections.fetch(connectionId, {
      method: init.method ?? "GET",
      url: typeof input === "string" ? input : String(input),
      headers,
      ...(await encodeBody(init.body)),
      redirect: init.redirect === "manual" ? "manual" : "follow",
    });
    const body =
      [101, 204, 205, 304].includes(res.status) || res.body === ""
        ? null
        : res.bodyEncoding === "base64"
          ? base64ToBytes(res.body)
          : res.body;
    const response = new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
    // `Response.url` is read-only; report the final URL like a real fetch does.
    Object.defineProperty(response, "url", { value: res.url });
    return response;
  };
}

/** True for content types the proxy returns as text. */
export function isTextContentType(contentType: string | null | undefined): boolean {
  return !contentType || TEXT.test(contentType);
}
