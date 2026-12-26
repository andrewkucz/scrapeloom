/**
 * Who a public API request acts for: `Authorization: Bearer swk_…` (an API token), or a
 * browser session cookie (so the web app and people trying things in the browser can call it).
 * Either way the user's address must still be on the access list.
 */
import { createMiddleware } from "hono/factory";
import { isEmailAllowed } from "../allowlist.ts";
import { ApiError, v1Error } from "../api-error.ts";
import { auth, ensureSchema, NOT_ALLOWED_MESSAGE } from "../auth.ts";
import type { AppEnv } from "../context.ts";
import { bearerOf, lookupToken } from "../tokens/store.ts";

export interface V1Env {
  Variables: AppEnv["Variables"] & {
    /** The API token used; null with a session cookie. */
    apiToken: { id: string; name: string } | null;
  };
}

const unauthenticated = (message: string) => new ApiError(401, "UNAUTHENTICATED", message);
const notAllowed = () => new ApiError(403, "NOT_ALLOWED", NOT_ALLOWED_MESSAGE);

export const v1Auth = createMiddleware<V1Env>(async (c, next) => {
  try {
    await ensureSchema();
    const header = c.req.header("authorization");
    if (header) {
      const token = bearerOf(header);
      if (!token) throw unauthenticated("Send the token as `Authorization: Bearer swk_…`");
      const found = await lookupToken(token, "api");
      if (!found.ok) {
        if (found.reason === "not_allowed") throw notAllowed();
        throw unauthenticated(
          found.reason === "expired"
            ? "This API token expired; make a new one in Scrape Weaver (Settings › API tokens)"
            : "Unknown or revoked API token",
        );
      }
      c.set("user", found.identity.user);
      c.set("apiToken", { id: found.identity.token.id, name: found.identity.token.name });
    } else {
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      if (!session) throw unauthenticated("Send an API token: `Authorization: Bearer swk_…`");
      if (!isEmailAllowed(session.user.email)) throw notAllowed();
      c.set("user", session.user);
      c.set("apiToken", null);
    }
  } catch (error) {
    return v1Error(c, error);
  }
  await next();
});
