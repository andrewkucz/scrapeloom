/**
 * Scrape Weaver's own address, for links in API responses (a connection's page) and the
 * OAuth callback. `BETTER_AUTH_URL` when set (it must be in production); otherwise the
 * origin the request came in on, which is right for `vp dev`.
 */

let requestOrigin: string | null = null;

/** Remembers the origin of a request, for links made outside one (schedulers). */
export function noteRequestOrigin(url: string): void {
  if (process.env.BETTER_AUTH_URL) return;
  try {
    requestOrigin = new URL(url).origin;
  } catch {
    // Not a URL; keep the last one.
  }
}

/** The origin links point to, without a trailing slash. */
export function appOrigin(requestUrl?: string): string {
  const configured = process.env.BETTER_AUTH_URL?.trim();
  if (configured) return new URL(configured).origin;
  if (requestUrl) {
    try {
      return new URL(requestUrl).origin;
    } catch {
      // Fall through.
    }
  }
  return requestOrigin ?? `http://localhost:${process.env.PORT ?? 3000}`;
}

/** A page of the web app, e.g. `pageUrl("/app/connections/abc")`. */
export function pageUrl(path: string, requestUrl?: string): string {
  return `${appOrigin(requestUrl)}${path}`;
}

/** The web app's pages that API answers link to. */
export const PAGES = {
  connections: "/app/connections",
  connection: (id: string) => `/app/connections/${encodeURIComponent(id)}`,
  site: (id: string) => `/app/sites/${encodeURIComponent(id)}`,
  scraper: (id: string) => `/app/scrapers/${encodeURIComponent(id)}`,
  bridge: "/app/settings/bridge",
  tokens: "/app/settings/tokens",
  connectedApps: "/app/settings/connected-apps",
  /** A connect session's page: where an app sends the person. */
  connect: (id: string) => `/connect/${encodeURIComponent(id)}`,
} as const;

/** The OAuth callback every OAuth app registers with its provider. */
export function oauthRedirectUri(requestUrl?: string): string {
  return pageUrl("/api/oauth/callback", requestUrl);
}

/** ISO 8601 from epoch ms, keeping null. */
export function iso(ms: number | null | undefined): string | null {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}

/** Epoch ms to ISO 8601. */
export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}
