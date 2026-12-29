/**
 * The public API, `/api/v1`: what other apps use with an API token (`@scrapeloom/client`).
 * Success answers are the resource itself; errors are `{error: {code, message, ...}}`
 * (`ErrorBody`). The contract is `packages/client/src/types.ts`.
 */
import type { Me } from "@scrapeloom/client";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ApiError, v1Error } from "../api-error.ts";
import { type V1Env, v1Auth } from "./auth.ts";
import { v1ConnectSessions } from "./connect-sessions.ts";
import { v1Connections } from "./connections.ts";
import { v1Grant } from "./grant.ts";
import { openApiJson } from "./openapi.ts";
import { v1OAuthApps } from "./oauth-apps.ts";
import { v1Scrapers } from "./scrapers.ts";
import { v1Sites } from "./sites.ts";

export const v1 = new Hono<V1Env>()
  .use(
    bodyLimit({
      // The proxy's request bodies (base64) are the largest thing sent here.
      maxSize: 16 * 1024 * 1024,
      onError: (c) => v1Error(c, new ApiError(413, "BAD_REQUEST", "The body is larger than 16 MB")),
    }),
  )
  .onError((error, c) => v1Error(c, error))
  // Public, and readable from any page, so API tools can import it.
  .get("/openapi.json", (c) => {
    c.header("Access-Control-Allow-Origin", "*");
    return c.body(openApiJson(c.req.url), 200, { "content-type": "application/json" });
  })
  // Authenticates on its own: pairing needs no token, and poll tokens only read their session.
  .route("/connect-sessions", v1ConnectSessions)
  .use(v1Auth)
  .get("/me", (c) => {
    const user = c.get("user");
    const me: Me = {
      user: { id: user.id, name: user.name, email: user.email },
      token: c.get("apiToken"),
    };
    return c.json(me);
  })
  .route("/connections", v1Connections)
  .route("/grant", v1Grant)
  .route("/oauth-apps", v1OAuthApps)
  .route("/scrapers", v1Scrapers)
  .route("/sites", v1Sites);
// Unknown paths answer 404 in the v1 error shape (`server/app.ts`, after this router).
