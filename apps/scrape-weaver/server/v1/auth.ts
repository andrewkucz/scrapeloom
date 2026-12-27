/**
 * Who a public API request acts for: `Authorization: Bearer swk_…` (an API token), or a
 * browser session cookie (so the web app and people trying things in the browser can call it).
 * Either way the user's address must still be on the access list: a token whose user left it
 * answers 401 `UNAUTHENTICATED` (it won't work again), a session cookie 403 `NOT_ALLOWED`.
 *
 * An API token is personal (everything its user can do) or scoped (an app's pairing: only its
 * grant; see `scope.ts`). Poll tokens (`swp_…`) only read their connect session
 * (`connect-sessions.ts`, which authenticates on its own).
 */
import type { TokenScope } from "@scrapeloom/client";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { isEmailAllowed } from "../allowlist.ts";
import { ApiError, v1Error } from "../api-error.ts";
import { auth, ensureSchema, NOT_ALLOWED_MESSAGE } from "../auth.ts";
import { type Grant, grantConnectionIds } from "../connect/grants.ts";
import { POLL_TOKEN_PREFIX } from "../connect/store.ts";
import type { AppEnv } from "../context.ts";
import { bearerOf, lookupToken, type TokenIdentity } from "../tokens/store.ts";

export interface V1Env {
  Variables: AppEnv["Variables"] & {
    /** The API token used; null with a session cookie. */
    apiToken: { id: string; name: string; scope: TokenScope | null } | null;
    /** A scoped token's grant; null for a personal token or a session cookie. */
    grant: Grant | null;
  };
}

const unauthenticated = (message: string) => new ApiError(401, "UNAUTHENTICATED", message);
const notAllowed = () => new ApiError(403, "NOT_ALLOWED", NOT_ALLOWED_MESSAGE);

/** An API token's identity and (scoped tokens) grant, or the reason it doesn't work. */
export async function authenticateApiToken(
  token: string,
): Promise<{ identity: TokenIdentity; grant: Grant | null }> {
  if (token.startsWith(POLL_TOKEN_PREFIX)) {
    throw unauthenticated(
      "A poll token only reads its own connect session; use the API token the pairing gave you",
    );
  }
  const found = await lookupToken(token, "api");
  if (!found.ok) {
    // A token stops working for good when its user leaves the access list: 401, like a
    // revoked one, so the app knows to pair again (403 means "this token can't do that").
    throw unauthenticated(
      found.reason === "expired"
        ? "This API token expired; make a new one in Scrape Weaver (Settings › API tokens)"
        : found.reason === "not_allowed"
          ? "The Scrape Weaver account this token acts for can't use Scrape Weaver any more"
          : "Unknown or revoked API token",
    );
  }
  const { identity } = found;
  const scope = identity.token.scope;
  const grant: Grant | null = scope
    ? {
        tokenId: identity.token.id,
        connections: new Set(await grantConnectionIds(identity.token.id)),
        maxEffect: scope.maxEffect,
      }
    : null;
  return { identity, grant };
}

/** Sets the request's user, token and grant from an API token. */
export function setTokenIdentity(
  c: Context<V1Env>,
  { identity, grant }: { identity: TokenIdentity; grant: Grant | null },
): void {
  const scope = identity.token.scope;
  c.set("user", identity.user);
  c.set("apiToken", {
    id: identity.token.id,
    name: identity.token.name,
    scope:
      scope && grant
        ? { client: scope.client, connections: [...grant.connections], maxEffect: scope.maxEffect }
        : null,
  });
  c.set("grant", grant);
}

export const v1Auth = createMiddleware<V1Env>(async (c, next) => {
  try {
    await ensureSchema();
    const header = c.req.header("authorization");
    if (header) {
      const token = bearerOf(header);
      if (!token) throw unauthenticated("Send the token as `Authorization: Bearer swk_…`");
      setTokenIdentity(c, await authenticateApiToken(token));
    } else {
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      if (!session) throw unauthenticated("Send an API token: `Authorization: Bearer swk_…`");
      if (!isEmailAllowed(session.user.email)) throw notAllowed();
      c.set("user", session.user);
      c.set("apiToken", null);
      c.set("grant", null);
    }
  } catch (error) {
    return v1Error(c, error);
  }
  await next();
});
