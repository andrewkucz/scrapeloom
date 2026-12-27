/**
 * `/api/v1/connections`: site logins and OAuth accounts (see `@scrapeloom/client`). A scoped
 * token sees and uses only its granted connections, and can't add, change or delete any.
 * Signing a login in again, or connecting an account again, is a `repair` connect session.
 */
import { Hono } from "hono";
import { ApiError, jsonBody, notFound, queryOf } from "../api-error.ts";
import { proxyRequest } from "../connections/proxy.ts";
import {
  checkConnection,
  connectionFilter,
  connectionUpdate,
  proxyRequestInput,
  siteConnectionInput,
} from "../connections/routes.ts";
import {
  connectionDto,
  createSiteConnection,
  deleteConnection,
  listConnections,
  resolveOAuthApp,
  touchConnection,
  updateConnection,
} from "../connections/store.ts";
import { db } from "../db/database.ts";
import { oauthCredentialFor, toAccessToken } from "../oauth/flow.ts";
import type { V1Env } from "./auth.ts";
import {
  checkProxyMethod,
  grantedConnection,
  personalOnly,
  visibleSite,
  withinGrant,
} from "./scope.ts";

export const v1Connections = new Hono<V1Env>()
  .get("/", queryOf(connectionFilter), async (c) => {
    const filter = c.req.valid("query");
    const grant = c.get("grant");
    if (grant) {
      // Filters name only what the grant can see; anything else is "not found".
      if (filter.site) filter.site = (await visibleSite(c, filter.site)).id;
      if (filter.app) {
        const app = await resolveOAuthApp(c.get("user").id, filter.app);
        const ids = [...grant.connections];
        const seen =
          ids.length > 0 &&
          (await db
            .selectFrom("connection")
            .select("id")
            .where("oauthAppId", "=", app.id)
            .where("id", "in", ids)
            .executeTakeFirst()) !== undefined;
        if (!seen) throw notFound("OAuth app");
        filter.app = app.id;
      }
    }
    const connections = await listConnections(c.get("user").id, filter, c.req.url);
    return c.json({ connections: withinGrant(c, connections) });
  })
  .post("/", personalOnly, jsonBody(siteConnectionInput), async (c) => {
    return c.json(
      await createSiteConnection(c.get("user").id, c.req.valid("json"), c.req.url),
      201,
    );
  })
  .get("/:id", async (c) =>
    c.json(await connectionDto(await grantedConnection(c, c.req.param("id")), c.req.url)),
  )
  .patch("/:id", personalOnly, jsonBody(connectionUpdate), async (c) =>
    c.json(
      await updateConnection(c.get("user").id, c.req.param("id"), c.req.valid("json"), c.req.url),
    ),
  )
  .delete("/:id", personalOnly, async (c) => {
    await deleteConnection(c.get("user").id, c.req.param("id"));
    return c.json({ ok: true as const });
  })
  .post("/:id/check", async (c) => {
    const row = await grantedConnection(c, c.req.param("id"));
    const { connection } = await checkConnection(
      c.get("user").id,
      row.id,
      c.req.url,
      c.req.raw.signal,
    );
    return c.json(connection);
  })
  .post("/:id/fetch", jsonBody(proxyRequestInput), async (c) => {
    const row = await grantedConnection(c, c.req.param("id"));
    const input = c.req.valid("json");
    checkProxyMethod(c, input.method);
    return c.json(await proxyRequest(row, input, { signal: c.req.raw.signal }));
  })
  /** A fresh access token: the one secret that may leave Scrape Weaver, and only for OAuth. */
  .post("/:id/token", async (c) => {
    const row = await grantedConnection(c, c.req.param("id"));
    if (row.kind !== "oauth") {
      throw new ApiError(
        400,
        "BAD_REQUEST",
        "Only OAuth accounts have access tokens; send requests as a site login with /fetch",
      );
    }
    const credential = await oauthCredentialFor(row);
    await touchConnection(row);
    c.header("Cache-Control", "no-store");
    return c.json(toAccessToken(credential));
  });
