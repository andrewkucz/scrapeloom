import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { aiStatus } from "./ai/generate.ts";
import { isEmailAllowed } from "./allowlist.ts";
import { ApiError, internalError, v1Error } from "./api-error.ts";
import { auth, ensureSchema, NOT_ALLOWED_MESSAGE } from "./auth.ts";
import { bridgeRoutes } from "./bridge/routes.ts";
import { bridgeSweeper } from "./bridge/sweep.ts";
import { connectSessionRoutes, grantRoutes } from "./connect/routes.ts";
import { connectSweeper } from "./connect/store.ts";
import { connectionRoutes } from "./connections/routes.ts";
import type { AppEnv } from "./context.ts";
import { listCatalog, validate } from "./definitions.ts";
import { egressStatus } from "./egress.ts";
import { serializeError } from "./errors.ts";
import { queue, scheduler } from "./jobs/index.ts";
import { definitionText } from "./jobs/kinds.ts";
import { jobRoutes } from "./jobs/routes.ts";
import { oauthAppRoutes, oauthCallbackRoutes } from "./oauth/routes.ts";
import { oauthRefresher } from "./oauth/scheduler.ts";
import { publicRoutes, scraperRoutes } from "./scrapers/routes.ts";
import { startSites } from "./sites/index.ts";
import { siteRoutes } from "./sites/routes.ts";
import { tokenRoutes } from "./tokens/routes.ts";
import { noteRequestOrigin } from "./urls.ts";
import { v1 } from "./v1/index.ts";

// Scheduled health checks, OAuth token refreshes, session checks, the bridge sweep and the
// connect-session sweep start once the tables exist.
void ensureSchema().then(
  () => {
    scheduler.start();
    oauthRefresher.start();
    bridgeSweeper.start();
    connectSweeper.start();
    return startSites();
  },
  (error: unknown) => console.error("[scrape-weaver] Could not prepare the database:", error),
);

/**
 * The signed-in API for the web app. Anything that fetches another site runs as a job
 * (`/api/jobs`); what stays here is local work (validation, the catalog) and the user's
 * tokens, bridge, connections, OAuth apps, connect sessions and grants.
 */
const api = new Hono<AppEnv>()
  .use(
    bodyLimit({
      // The largest bodies are a library import (definitions of up to 1 MB each) and the
      // proxy's base64 request bodies; v1 has the same limit.
      maxSize: 16 * 1024 * 1024,
      onError: (c) =>
        internalError(c, new ApiError(413, "BAD_REQUEST", "The body is larger than 16 MB")),
    }),
  )
  .use(compress())
  .route("/jobs", jobRoutes)
  .route("/scrapers", scraperRoutes)
  .route("/tokens", tokenRoutes)
  .route("/bridge", bridgeRoutes)
  .route("/connections", connectionRoutes)
  .route("/sites", siteRoutes)
  .route("/oauth-apps", oauthAppRoutes)
  .route("/connect-sessions", connectSessionRoutes)
  .route("/grants", grantRoutes)
  .post("/validate", zValidator("json", z.object(definitionText)), (c) => {
    try {
      return c.json({ ok: true as const, ...validate(c.req.valid("json")) });
    } catch (error) {
      return c.json({ ok: false as const, error: serializeError(error) });
    }
  })
  .get("/catalog", (c) => c.json({ definitions: listCatalog() }))
  .get("/ai", async (c) => c.json({ ok: true as const, ...(await aiStatus(c.get("user").id)) }))
  .get("/status", (c) =>
    c.json({ ok: true as const, queue: queue.stats(c.get("user").id), egress: egressStatus() }),
  );

/** Every API route but `/api/auth/*` needs a signed-in user who is still on the access list. */
const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json(
      {
        ok: false as const,
        error: { name: "AuthError", code: "UNAUTHENTICATED", message: "Sign in to continue." },
      },
      401,
    );
  }
  // Checked on every request, so removing an address locks it out at once.
  if (!isEmailAllowed(session.user.email)) {
    return c.json(
      {
        ok: false as const,
        error: { name: "AuthError", code: "NOT_ALLOWED", message: NOT_ALLOWED_MESSAGE },
      },
      403,
    );
  }
  c.set("user", session.user);
  await next();
});

const app = new Hono()
  .use("/api/*", async (c, next) => {
    await ensureSchema();
    noteRequestOrigin(c.req.url);
    await next();
  })
  .on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw))
  // Shared (unlisted and public) definitions are readable without signing in.
  .route("/api/public", publicRoutes)
  // OAuth providers send the browser back here; the sealed state says whose account it is.
  .route("/api/oauth", oauthCallbackRoutes)
  // The public API authenticates with API tokens (or the session cookie) on its own.
  .route("/api/v1", v1)
  .all("/api/v1/*", (c) => v1Error(c, new ApiError(404, "NOT_FOUND", "No such endpoint")))
  .use("/api/*", requireUser)
  .route("/api", api);

export default app;
