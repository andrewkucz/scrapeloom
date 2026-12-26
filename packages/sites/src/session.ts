/**
 * Sessions: a signed-in browser state (cookies and local storage, as Playwright captures it),
 * used from code. A session belongs to a site, which is a set of domains, and never leaves
 * them:
 *
 * - `sessionFetch()` wraps `fetch` so every request carries the cookies that match it
 *   (RFC 6265 domain, path, secure and expiry rules), the site's session headers and the user
 *   agent the session was captured with. It refuses URLs outside the site, follows redirects
 *   only inside it, and keeps the cookies the site sets or rotates along the way.
 * - `checkSession()` tells whether a session is still signed in, over plain HTTP.
 *
 * Pass a session fetch as `fetch` to `run()` from `@scrapeloom/core` and any scraper
 * definition runs as the signed-in user.
 */
import { applySetCookies, cookieHeaderFor, isExpired, isSecureTransport } from "./cookies.ts";
import { hostInDomains, urlInDomains } from "./domains.ts";
import { execInWindows, readTextCapped } from "./limits.ts";
import { type SessionCheck, type SignInDefinition, renderHeaderTemplate } from "./sign-in.ts";
import type { StorageCookie, StorageState } from "./snapshot.ts";

/** Any function with the shape of the global `fetch`. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** What a sign-in captures: the browser's storage state and the user agent it signed in with. */
export type SessionState = { storageState: StorageState; userAgent: string | null };

/** A session ready to send requests with. */
export type Session = {
  /** The site's domains (each covers its subdomains). Requests elsewhere are refused. */
  domains: string[];
  cookies: StorageCookie[];
  /** Extra headers for every request, e.g. a bearer token the site keeps in local storage. */
  headers: Record<string, string>;
  /** Sent unless a request sets its own. */
  userAgent?: string | null;
};

export type SessionErrorCode =
  /** The URL is outside the session's domains. */
  | "refused"
  /** The site redirected off its domains (often: the session expired). */
  | "redirect"
  /** A session header's value isn't in the session's state. */
  | "headers"
  /** The session has headers and the URL (or a redirect) is plain HTTP: they're not sent. */
  | "insecure";

export class SessionError extends Error {
  constructor(
    message: string,
    readonly code: SessionErrorCode,
    /** The URL that was refused, or the redirect's target. */
    readonly url?: string,
  ) {
    super(message);
    this.name = "SessionError";
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/** A cookie's value, if the session has one by that name for the site that hasn't expired. */
export function cookieValue(
  cookies: readonly StorageCookie[],
  name: string,
  domains: readonly string[],
  now = Date.now(),
): string | null {
  const c = cookies.find(
    (x) =>
      x.name === name && hostInDomains(x.domain.replace(/^\./, ""), domains) && !isExpired(x, now),
  );
  return c?.value ?? null;
}

/** A local storage value from one of the site's origins. */
export function localStorageValue(
  state: StorageState,
  key: string,
  domains: readonly string[],
): string | null {
  for (const o of state.origins) {
    if (!urlInDomains(o.origin, domains)) continue;
    const item = o.localStorage.find((i) => i.name === key);
    if (item) return item.value;
  }
  return null;
}

/**
 * The sign-in definition's session headers, filled from the session's cookies and local storage
 * (`{{cookie.NAME}}`, `{{localStorage.KEY}}`). Throws a `SessionError` when a value is missing:
 * the session is incomplete, or the definition names the wrong key.
 */
export function sessionHeaders(
  def: Pick<SignInDefinition, "headers"> | null,
  state: SessionState,
  domains: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of def?.headers ?? []) {
    const value = renderHeaderTemplate(h.value, {
      cookie: (name) => cookieValue(state.storageState.cookies, name, domains),
      localStorage: (key) => localStorageValue(state.storageState, key, domains),
    });
    if (value === null) {
      throw new SessionError(
        `The session has no value for the "${h.name}" header; sign in again or fix the definition`,
        "headers",
      );
    }
    out[h.name] = value;
  }
  return out;
}

/** A `Session` from a captured state and the site's sign-in definition (for its headers). */
export function sessionFromState(
  state: SessionState,
  def: Pick<SignInDefinition, "headers"> | null,
  domains: readonly string[],
): Session {
  return {
    domains: [...domains],
    cookies: state.storageState.cookies,
    headers: sessionHeaders(def, state, domains),
    userAgent: state.userAgent,
  };
}

/** Why a session can't go to `url`, or null when it can. */
export function sessionRefusal(session: Pick<Session, "domains">, url: string): string | null {
  if (urlInDomains(url, session.domains)) return null;
  return `This session is for ${session.domains.join(", ")}; it can't be sent to ${hostOf(url)}`;
}

export type SessionFetchOptions = {
  /** The underlying fetch. Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /** Redirects followed inside the site (default 5). */
  maxRedirects?: number;
  /** Called before every request, redirects included: pacing, logging. */
  beforeRequest?: (request: { method: string; url: string }) => void | Promise<void>;
};

export interface SessionFetch {
  /** `fetch` with the session. Throws a `SessionError` for URLs and redirects off the site. */
  fetch: FetchLike;
  /** The session's cookies now, with what the site set or rotated. */
  readonly cookies: StorageCookie[];
  /** True once the site changed a cookie: save `cookies` back to the session. */
  readonly changed: boolean;
  /** The URL of the last response, after redirects. */
  readonly url: string | null;
}

/**
 * A `fetch` that sends requests as the session. Caller cookies are replaced by the session's;
 * session headers win over the caller's; the user agent is the session's unless set.
 *
 * Redirects are followed by hand, so every hop gets the cookies that match it and stays on the
 * site (`redirect: "manual"` returns the redirect instead). Like browsers, a 303, and a 301 or
 * 302 after a non-GET request, continue as a GET without a body.
 */
export function sessionFetch(session: Session, opts: SessionFetchOptions = {}): SessionFetch {
  let cookies = session.cookies;
  let changed = false;
  let lastUrl: string | null = null;
  const base = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const maxRedirects = opts.maxRedirects ?? 5;

  const fetchFn: FetchLike = async (input, init = {}) => {
    let url = typeof input === "string" ? input : String(input);
    let method = (init.method ?? "GET").toUpperCase();
    let body = init.body;
    let dropBody = false;
    for (let hop = 0; ; hop++) {
      const refused = sessionRefusal(session, url);
      if (refused) {
        throw hop
          ? new SessionError(
              `The site redirected to ${hostOf(url)}, off the site: the session may have expired`,
              "redirect",
              url,
            )
          : new SessionError(refused, "refused", url);
      }
      // Session headers (a bearer token from local storage, say) are like Secure cookies: never
      // sent over plain HTTP.
      if (Object.keys(session.headers).length && !isSecureTransport(new URL(url))) {
        throw new SessionError(
          `This session's headers are only sent over HTTPS; ${hostOf(url)} was asked for over plain HTTP`,
          "insecure",
          url,
        );
      }
      const headers = new Headers(init.headers);
      headers.delete("cookie");
      if (dropBody) {
        headers.delete("content-type");
        headers.delete("content-length");
      }
      const cookie = cookieHeaderFor(cookies, url);
      if (cookie) headers.set("cookie", cookie);
      for (const [name, value] of Object.entries(session.headers)) headers.set(name, value);
      if (session.userAgent && !headers.has("user-agent")) {
        headers.set("user-agent", session.userAgent);
      }
      await opts.beforeRequest?.({ method, url });
      const res = await base(url, { ...init, method, headers, body, redirect: "manual" });
      const setCookies = res.headers.getSetCookie?.() ?? [];
      if (setCookies.length) {
        const applied = applySetCookies(cookies, url, setCookies);
        if (applied.changed) {
          cookies = applied.cookies;
          changed = true;
        }
      }
      lastUrl = url;
      const location = res.headers.get("location");
      if (init.redirect === "manual" || res.status < 300 || res.status >= 400 || !location) {
        return res;
      }
      if (init.redirect === "error") throw new TypeError(`Redirected to ${location}`);
      if (hop >= maxRedirects) throw new SessionError("Too many redirects", "redirect", url);
      await res.body?.cancel().catch(() => {});
      url = new URL(location, url).toString();
      if (
        res.status === 303 ||
        ((res.status === 301 || res.status === 302) && method !== "GET" && method !== "HEAD")
      ) {
        method = "GET";
        body = undefined;
        dropBody = true;
      }
    }
  };

  return {
    fetch: fetchFn,
    get cookies() {
      return cookies;
    },
    get changed() {
      return changed;
    },
    get url() {
      return lastUrl;
    },
  };
}

export type CheckOutcome = {
  /**
   * `expired`: a 401, a redirect off the site, or failed assertions. `inconclusive`: a 403,
   * 429, 5xx or network error, which say nothing about the session (bot walls, outages).
   */
  outcome: "authenticated" | "expired" | "inconclusive";
  detail: string;
  /** The URL the check ended on. */
  url: string;
  status: number | null;
  /** The session's cookies after any rotation the site did while answering. */
  cookies: StorageCookie[];
  cookiesChanged: boolean;
};

const MAX_CHECK_BODY = 2 * 1024 * 1024;

/**
 * Checks a session over HTTP: fetches the check URL with the session (following redirects
 * inside the site), then applies the check's assertions to the final URL, the body and the
 * cookies.
 */
export async function checkSession(input: {
  check: SessionCheck;
  session: Session;
  fetch?: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<CheckOutcome> {
  const { check, session } = input;
  const sf = sessionFetch(session, { fetch: input.fetch });
  const result = (
    outcome: CheckOutcome["outcome"],
    detail: string,
    status: number | null,
    url = sf.url ?? check.url,
  ): CheckOutcome => ({
    outcome,
    detail,
    url,
    status,
    cookies: sf.cookies,
    cookiesChanged: sf.changed,
  });

  let res: Response;
  try {
    res = await sf.fetch(check.url, {
      headers: { accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.any([
        input.signal ?? new AbortController().signal,
        AbortSignal.timeout(input.timeoutMs ?? 20_000),
      ]),
    });
  } catch (e) {
    if (e instanceof SessionError) {
      if (e.code === "redirect" && e.url && e.message !== "Too many redirects") {
        return result("expired", `Redirected off the site to ${hostOf(e.url)}`, null, e.url);
      }
      return result(
        e.code === "refused" ? "expired" : "inconclusive",
        e.message,
        null,
        e.url ?? check.url,
      );
    }
    return result("inconclusive", `Couldn't reach the site: ${(e as Error).message}`, null);
  }
  const status = res.status;
  const url = sf.url ?? check.url;
  if (status >= 300 && status < 400) return result("inconclusive", "Too many redirects", status);
  if (status === 401) return result("expired", "The site answered 401", status);
  if (status === 403 || status === 429 || status >= 500) {
    return result("inconclusive", `The site answered ${status}`, status);
  }
  if (check.status !== undefined ? status !== check.status : status < 200 || status >= 300) {
    return result("inconclusive", `Expected ${check.status ?? "2xx"}, got ${status}`, status);
  }
  // Signed-in markers are near the top of a page; a cap keeps huge pages cheap.
  const body = (await readTextCapped(res, MAX_CHECK_BODY).catch(() => ({ text: "" }))).text;
  const failures: string[] = [];
  for (const part of check.urlExcludes ?? []) {
    if (url.includes(part)) failures.push(`the URL contains "${part}"`);
  }
  if (check.urlIncludes && !url.includes(check.urlIncludes)) {
    failures.push(`the URL doesn't contain "${check.urlIncludes}"`);
  }
  if (check.pattern && !execInWindows(new RegExp(check.pattern, "i"), body)) {
    failures.push(`the page doesn't match /${check.pattern}/`);
  }
  if (check.cookie && !cookieValue(sf.cookies, check.cookie, session.domains)) {
    failures.push(`there's no "${check.cookie}" cookie`);
  }
  return failures.length
    ? result("expired", `Not signed in: ${failures.join("; ")}`, status)
    : result("authenticated", "Signed in", status);
}

/**
 * When the session's check cookie expires (epoch ms), as a hint for people: the definition's
 * `check.cookie` or `success.cookie`. Null without one, or for a session cookie.
 */
export function expiryHint(
  def: Pick<SignInDefinition, "check" | "success"> | null,
  cookies: readonly StorageCookie[],
): number | null {
  const name = def?.check.cookie ?? def?.success.cookie;
  if (!name) return null;
  const c = cookies.find((x) => x.name === name);
  return c && c.expires > 0 ? c.expires * 1000 : null;
}

/**
 * Stand-ins for a session's secret parts, for "copy as curl": the request shows where the
 * cookies and session headers go without containing them.
 */
export function placeholderSession(session: Session): Session {
  return {
    domains: session.domains,
    cookies: [],
    headers: Object.fromEntries(
      Object.keys(session.headers).map((name) => [
        name,
        `$${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`,
      ]),
    ),
    userAgent: session.userAgent ?? null,
  };
}
