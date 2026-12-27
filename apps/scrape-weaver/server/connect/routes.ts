/**
 * The web app's side of connect sessions and grants (signed in; the internal envelope):
 *
 * - `/api/connect-sessions/:id`: the `/connect/:id` page. Read it, approve or decline it,
 *   connect an OAuth account from it, or start a repair's sign-in again.
 * - `/api/grants`: Settings › Connected apps (scoped tokens): list, change, revoke.
 *
 * Writes refuse cross-site requests (`Origin` / `Sec-Fetch-Site`), on top of the session
 * cookie's `SameSite=Lax` and the JSON bodies.
 */
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { ApiError, internalError, jsonBody, queryOf } from "../api-error.ts";
import type { AppEnv } from "../context.ts";
import { appOrigin } from "../urls.ts";
import { deleteGrant, getGrant, listGrants, updateGrant } from "./grants.ts";
import {
  approveConnectSession,
  declineConnectSession,
  getConnectPage,
  startSessionOAuth,
  startSessionSignIn,
} from "./store.ts";

const id = z.string().trim().min(1).max(100);
const effect = z.enum(["read", "write", "destructive"]);

/** Refuses writes from another site: approving a pairing must be the person's own click. */
export const sameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    if (c.req.header("sec-fetch-site") === "cross-site") {
      throw new ApiError(403, "NOT_ALLOWED", "Cross-site requests aren't allowed here");
    }
    const origin = c.req.header("origin");
    if (origin && origin !== "null") {
      const allowed = new Set([new URL(c.req.url).origin, appOrigin(c.req.url)]);
      if (!allowed.has(origin)) {
        throw new ApiError(403, "NOT_ALLOWED", "Cross-site requests aren't allowed here");
      }
    } else if (origin === "null") {
      throw new ApiError(403, "NOT_ALLOWED", "Cross-site requests aren't allowed here");
    }
  }
  await next();
});

export const connectSessionRoutes = new Hono<AppEnv>()
  .onError((error, c) => internalError(c, error))
  .use(sameOrigin)
  .get("/:id", async (c) => {
    const session = await getConnectPage(c.req.param("id"), c.get("user"), c.req.url);
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true as const, session });
  })
  .post(
    "/:id/approve",
    jsonBody(z.object({ connections: z.array(id).max(100), maxEffect: effect.optional() })),
    async (c) => {
      const session = await approveConnectSession(
        c.req.param("id"),
        c.get("user"),
        c.req.valid("json"),
        c.req.url,
      );
      return c.json({ ok: true as const, session });
    },
  )
  .post("/:id/decline", async (c) => {
    const session = await declineConnectSession(c.req.param("id"), c.get("user"), c.req.url);
    return c.json({ ok: true as const, session });
  })
  .post(
    "/:id/oauth",
    jsonBody(
      z.union([
        z.object({ app: id, label: z.string().trim().min(1).max(200).optional() }),
        z.object({ connection: id }),
      ]),
    ),
    async (c) => {
      const started = await startSessionOAuth(
        c.req.param("id"),
        c.get("user"),
        c.req.valid("json"),
        c.req.url,
      );
      return c.json({ ok: true as const, ...started });
    },
  )
  .post(
    "/:id/sign-in",
    jsonBody(z.object({ mode: z.enum(["auto", "manual"]).optional() }).default({})),
    async (c) => {
      const session = await startSessionSignIn(
        c.req.param("id"),
        c.get("user"),
        c.req.valid("json"),
        c.req.url,
      );
      return c.json({ ok: true as const, session });
    },
  );

export const grantRoutes = new Hono<AppEnv>()
  .onError((error, c) => internalError(c, error))
  .use(sameOrigin)
  .get("/", queryOf(z.object({ connection: id.optional() })), async (c) => {
    const grants = await listGrants(c.get("user").id, c.req.valid("query"), c.req.url);
    return c.json({ ok: true as const, grants });
  })
  .get("/:id", async (c) => {
    const grant = await getGrant(c.get("user").id, c.req.param("id"), c.req.url);
    return c.json({ ok: true as const, grant });
  })
  .patch(
    "/:id",
    jsonBody(
      z.object({ connections: z.array(id).max(500).optional(), maxEffect: effect.optional() }),
    ),
    async (c) => {
      const grant = await updateGrant(
        c.get("user").id,
        c.req.param("id"),
        c.req.valid("json"),
        c.req.url,
      );
      return c.json({ ok: true as const, grant });
    },
  )
  .delete("/:id", async (c) => {
    await deleteGrant(c.get("user").id, c.req.param("id"));
    return c.json({ ok: true as const });
  });
