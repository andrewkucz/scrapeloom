/**
 * Connecting OAuth accounts with Arctic's generic OAuth 2 client (authorization code + PKCE).
 *
 * - The flow's state (user, app, label, where to return, the caller's own state, the PKCE
 *   verifier, an expiry) travels sealed in the `state` parameter: no server-side session or
 *   cookie, and it can't be read or forged on the way. The callback is public for that reason:
 *   the flow may start from another app's server (an API token), in a browser that isn't
 *   signed in to Scrape Weaver.
 * - `returnTo` may only point at Scrape Weaver itself or an origin in
 *   `SCRAPE_WEAVER_RETURN_ORIGINS`, so a connect link can't send people elsewhere.
 * - Tokens are refreshed when used (if about to expire) and by the refresh scheduler. A refresh
 *   the provider refuses (`invalid_grant`) marks the connection `needs_reauth`.
 */
import type { AccessToken, ConnectInput, ConnectStarted } from "@scrapeloom/client";
import {
  ArcticFetchError,
  CodeChallengeMethod,
  generateCodeVerifier,
  generateState,
  OAuth2Client,
  OAuth2RequestError,
  type OAuth2Tokens,
} from "arctic";
import { isEmailAllowed } from "../allowlist.ts";
import { ApiError, badRequest } from "../api-error.ts";
import { auth } from "../auth.ts";
import {
  createOAuthConnection,
  type OAuthCredential,
  ownedConnection,
  resolveOAuthApp,
  setOAuthError,
  storeOAuthCredential,
} from "../connections/store.ts";
import { db } from "../db/database.ts";
import type { ConnectionRow, OAuthAppRow } from "../db/schema.ts";
import { secrets } from "../secrets.ts";
import { appAuthParams, appClientSecret, appScopes, ENDPOINT_CHANGED } from "./apps.ts";
import { appOrigin, iso, oauthRedirectUri, PAGES, pageUrl } from "../urls.ts";

const STATE_TTL_MS = 10 * 60 * 1000;
/** Refresh when a token has less than this left. */
export const REFRESH_MARGIN_MS = 60 * 1000;

interface FlowState {
  v: 1;
  /** Owner. */
  u: string;
  /** OAuth app. */
  a: string;
  /** Label for the new connection. */
  l: string;
  /** Connecting again: the connection whose tokens the grant replaces. */
  c?: string;
  /** Where to send the browser afterwards; null for the connection's page. */
  r: string | null;
  /** The caller's state, passed back unchanged. */
  s: string | null;
  /** PKCE verifier. */
  cv: string;
  n: string;
  exp: number;
}

/** Origins `returnTo` may point at: Scrape Weaver's own, plus `SCRAPE_WEAVER_RETURN_ORIGINS`. */
export function allowedReturnOrigins(requestUrl?: string): Set<string> {
  const origins = new Set([appOrigin(requestUrl)]);
  for (const entry of (process.env.SCRAPE_WEAVER_RETURN_ORIGINS ?? "").split(/[\s,]+/)) {
    if (!entry) continue;
    try {
      origins.add(new URL(entry).origin);
    } catch {
      console.warn(`[scrape-weaver] SCRAPE_WEAVER_RETURN_ORIGINS: "${entry}" isn't a URL`);
    }
  }
  return origins;
}

/** Checks `returnTo`: an absolute URL on an allowed origin, or a path on Scrape Weaver. */
export function checkReturnTo(returnTo: string, requestUrl?: string): string {
  let url: URL;
  try {
    url = new URL(returnTo, `${appOrigin(requestUrl)}/`);
  } catch {
    throw badRequest("returnTo isn't a URL", [{ path: "returnTo", message: "Not a URL" }]);
  }
  if (!allowedReturnOrigins(requestUrl).has(url.origin)) {
    throw badRequest(
      `returnTo can't go to ${url.origin}: add it to SCRAPE_WEAVER_RETURN_ORIGINS on the server`,
      [{ path: "returnTo", message: "Origin not allowed" }],
    );
  }
  return url.toString();
}

function clientFor(app: OAuthAppRow, redirectUri: string | null): OAuth2Client {
  return new OAuth2Client(app.clientId, appClientSecret(app), redirectUri);
}

/** Starts connecting an account: the URL to send the person's browser to. */
export async function startConnect(
  ownerId: string,
  appIdOrSlug: string,
  input: ConnectInput,
  requestUrl?: string,
): Promise<ConnectStarted> {
  const app = await resolveOAuthApp(ownerId, appIdOrSlug);
  const existing = input.connection ? await ownedConnection(ownerId, input.connection) : null;
  if (existing && (existing.kind !== "oauth" || existing.oauthAppId !== app.id)) {
    throw badRequest("connection isn't an account of this OAuth app", [
      { path: "connection", message: "Not an account of this app" },
    ]);
  }
  const label = (input.label ?? existing?.label ?? "").trim().slice(0, 200);
  if (!label)
    throw badRequest("Give the connection a label", [{ path: "label", message: "Required" }]);
  if (input.state && input.state.length > 500) {
    throw badRequest("state is limited to 500 characters", [
      { path: "state", message: "Too long" },
    ]);
  }
  const exp = Date.now() + STATE_TTL_MS;
  const verifier = generateCodeVerifier();
  const state: FlowState = {
    v: 1,
    u: ownerId,
    a: app.id,
    l: label,
    ...(existing ? { c: existing.id } : {}),
    r: input.returnTo ? checkReturnTo(input.returnTo, requestUrl) : null,
    s: input.state ?? null,
    cv: verifier,
    n: generateState(),
    exp,
  };
  const url = clientFor(app, oauthRedirectUri(requestUrl)).createAuthorizationURLWithPKCE(
    app.authorizationUrl,
    secrets().seal(state),
    CodeChallengeMethod.S256,
    verifier,
    appScopes(app),
  );
  for (const [key, value] of Object.entries(appAuthParams(app))) url.searchParams.set(key, value);
  return { url: url.toString(), expiresAt: new Date(exp).toISOString() };
}

export function credentialFrom(
  tokens: OAuth2Tokens,
  tokenUrl: string,
  fallback: { refreshToken?: string; scopes: string[] },
): OAuthCredential {
  let expiresAt: number | undefined;
  try {
    expiresAt = tokens.accessTokenExpiresAt().getTime();
  } catch {
    expiresAt = undefined;
  }
  const refreshToken = tokens.hasRefreshToken() ? tokens.refreshToken() : fallback.refreshToken;
  return {
    type: "oauth2",
    accessToken: tokens.accessToken(),
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    scopes: tokens.hasScopes() ? tokens.scopes() : fallback.scopes,
    tokenUrl,
  };
}

function withParams(base: string, params: Record<string, string | null>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

function describeOAuthError(error: unknown): string {
  if (error instanceof OAuth2RequestError) {
    return `The provider refused: ${error.description ?? error.code}`;
  }
  if (error instanceof ArcticFetchError) return "Couldn't reach the provider's token endpoint";
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Couldn't connect the account";
}

/**
 * Handles the provider's redirect (`GET /api/oauth/callback`): opens the sealed state,
 * exchanges the code, stores the account, and says where to send the browser.
 */
export async function finishConnect(
  query: { state?: string; code?: string; error?: string; error_description?: string },
  requestUrl?: string,
): Promise<{ location: string; connectionId: string | null }> {
  const fallbackError = (message: string) => ({
    location: withParams(pageUrl(PAGES.connections, requestUrl), { error: message }),
    connectionId: null,
  });
  const state = query.state ? secrets().tryOpen<FlowState>(query.state) : null;
  if (!state || state.v !== 1) return fallbackError("This connect link is invalid; start again");
  const back = (params: Record<string, string | null>, connectionId: string | null = null) => ({
    location: withParams(
      state.r ??
        (connectionId
          ? pageUrl(PAGES.connection(connectionId), requestUrl)
          : pageUrl(PAGES.connections, requestUrl)),
      { ...params, state: state.s },
    ),
    connectionId,
  });
  if (state.exp < Date.now()) return back({ error: "Connecting took too long; start again" });
  if (query.error || !query.code) {
    return back({
      error: query.error_description || query.error || "The provider didn't send a code",
    });
  }
  const app = await db
    .selectFrom("oauthApp")
    .selectAll()
    .where("id", "=", state.a)
    .where("ownerId", "=", state.u)
    .executeTakeFirst();
  if (!app) return back({ error: "The OAuth app was deleted" });
  const owner = await (await auth.$context).internalAdapter.findUserById(state.u);
  if (!owner || !isEmailAllowed(owner.email)) {
    return back({ error: "The account that started this can't use Scrape Weaver any more" });
  }
  try {
    const tokens = await clientFor(app, oauthRedirectUri(requestUrl)).validateAuthorizationCode(
      app.tokenUrl,
      query.code,
      state.cv,
    );
    const credential = credentialFrom(tokens, app.tokenUrl, { scopes: appScopes(app) });
    if (state.c) {
      const existing = await db
        .selectFrom("connection")
        .select(["id", "oauthAppId"])
        .where("id", "=", state.c)
        .where("ownerId", "=", state.u)
        .executeTakeFirst();
      if (!existing || existing.oauthAppId !== app.id) {
        return back({ error: "The connection was deleted while connecting; start again" });
      }
      await storeOAuthCredential(existing.id, credential);
      return back({ connection: existing.id }, existing.id);
    }
    const row = await createOAuthConnection({
      ownerId: state.u,
      app,
      label: state.l,
      credential,
    });
    return back({ connection: row.id }, row.id);
  } catch (error) {
    if (!(error instanceof OAuth2RequestError) && !(error instanceof ApiError)) {
      console.error("[oauth] Code exchange failed", error);
    }
    return back({ error: describeOAuthError(error) });
  }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** Refreshes in flight, per connection: refresh tokens often rotate, so never refresh twice. */
const refreshing = new Map<string, Promise<OAuthCredential>>();

async function refresh(row: ConnectionRow, credential: OAuthCredential): Promise<OAuthCredential> {
  const app = row.oauthAppId
    ? await db
        .selectFrom("oauthApp")
        .selectAll()
        .where("id", "=", row.oauthAppId)
        .executeTakeFirst()
    : undefined;
  if (!app) throw new ApiError(409, "CONFLICT", "The connection's OAuth app was deleted");
  if (!credential.refreshToken) {
    throw new ApiError(
      409,
      "UPSTREAM_FAILED",
      "The access token expired and there's no refresh token; connect the account again",
    );
  }
  // Refresh tokens only go back to the endpoint that issued them. (Changing an app's token URL
  // marks its accounts for connecting again; this is the second line.)
  const tokenUrl = credential.tokenUrl;
  if (tokenUrl !== app.tokenUrl) {
    await setOAuthError(row.id, ENDPOINT_CHANGED);
    throw new ApiError(409, "UPSTREAM_FAILED", ENDPOINT_CHANGED);
  }
  try {
    const tokens = await clientFor(app, null).refreshAccessToken(
      tokenUrl,
      credential.refreshToken,
      [],
    );
    const next = credentialFrom(tokens, tokenUrl, {
      refreshToken: credential.refreshToken,
      scopes: credential.scopes,
    });
    await storeOAuthCredential(row.id, next);
    return next;
  } catch (error) {
    if (error instanceof OAuth2RequestError) {
      // The grant is gone (revoked, expired): only connecting again helps.
      const message = `The provider refused to refresh the token (${error.description ?? error.code}); connect again`;
      await setOAuthError(row.id, message);
      throw new ApiError(409, "UPSTREAM_FAILED", message);
    }
    throw new ApiError(502, "UPSTREAM_FAILED", describeOAuthError(error), { retryable: true });
  }
}

/**
 * The connection's tokens, refreshed first when the access token expires within a minute
 * (or `force`). Throws `UPSTREAM_FAILED` when it can't be refreshed.
 */
export async function oauthCredentialFor(
  row: ConnectionRow,
  opts: { force?: boolean } = {},
): Promise<OAuthCredential> {
  if (row.kind !== "oauth") throw badRequest("This connection isn't an OAuth account");
  if (row.oauthError) throw new ApiError(409, "UPSTREAM_FAILED", row.oauthError);
  const credential = secrets().open<OAuthCredential>(row.credentials);
  const expiring =
    credential.expiresAt !== undefined && credential.expiresAt - Date.now() < REFRESH_MARGIN_MS;
  if (!opts.force && !expiring) return credential;
  const inflight = refreshing.get(row.id);
  if (inflight) return inflight;
  const run = refresh(row, credential).finally(() => refreshing.delete(row.id));
  refreshing.set(row.id, run);
  return run;
}

export function toAccessToken(credential: OAuthCredential): AccessToken {
  return {
    accessToken: credential.accessToken,
    tokenType: "bearer",
    expiresAt: iso(credential.expiresAt ?? null),
    scopes: credential.scopes,
  };
}
