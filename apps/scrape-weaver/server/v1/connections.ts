/** `/api/v1/connections`: site logins and OAuth accounts (see `@scrapeloom/client`). */
import type { SignInStarted } from "@scrapeloom/client";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, jsonBody, queryOf } from "../api-error.ts";
import { proxyRequest } from "../connections/proxy.ts";
import {
  checkConnection,
  connectionFilter,
  connectionUpdate,
  proxyRequestInput,
  siteConnectionInput,
} from "../connections/routes.ts";
import {
  createSiteConnection,
  deleteConnection,
  getConnection,
  listConnections,
  ownedConnection,
  touchConnection,
  updateConnection,
} from "../connections/store.ts";
import { oauthCredentialFor, toAccessToken } from "../oauth/flow.ts";
import { startSiteRun } from "../sites/runner.ts";
import { PAGES, pageUrl } from "../urls.ts";
import type { V1Env } from "./auth.ts";

export const v1Connections = new Hono<V1Env>()
  .get("/", queryOf(connectionFilter), async (c) => {
    const connections = await listConnections(c.get("user").id, c.req.valid("query"), c.req.url);
    return c.json({ connections });
  })
  .post("/", jsonBody(siteConnectionInput), async (c) => {
    return c.json(
      await createSiteConnection(c.get("user").id, c.req.valid("json"), c.req.url),
      201,
    );
  })
  .get("/:id", async (c) =>
    c.json(await getConnection(c.get("user").id, c.req.param("id"), c.req.url)),
  )
  .patch("/:id", jsonBody(connectionUpdate), async (c) =>
    c.json(
      await updateConnection(c.get("user").id, c.req.param("id"), c.req.valid("json"), c.req.url),
    ),
  )
  .delete("/:id", async (c) => {
    await deleteConnection(c.get("user").id, c.req.param("id"));
    return c.json({ ok: true as const });
  })
  .post("/:id/check", async (c) => {
    const { connection } = await checkConnection(
      c.get("user").id,
      c.req.param("id"),
      c.req.url,
      c.req.raw.signal,
    );
    return c.json(connection);
  })
  .post("/:id/fetch", jsonBody(proxyRequestInput), async (c) => {
    const row = await ownedConnection(c.get("user").id, c.req.param("id"));
    return c.json(await proxyRequest(row, c.req.valid("json"), { signal: c.req.raw.signal }));
  })
  /**
   * Signs a site login in through the owner's bridge. The person watches it on the returned
   * page, and steps in there for CAPTCHAs and codes.
   */
  .post(
    "/:id/sign-in",
    jsonBody(z.object({ mode: z.enum(["auto", "manual"]).optional() }).default({})),
    async (c) => {
      const row = await ownedConnection(c.get("user").id, c.req.param("id"));
      if (row.kind !== "site" || !row.siteId) {
        throw new ApiError(
          400,
          "BAD_REQUEST",
          "Only site logins sign in; connect OAuth accounts again instead",
        );
      }
      const run = await startSiteRun(c.get("user").id, row.siteId, {
        kind: "sign-in",
        connection: row.id,
        mode: c.req.valid("json").mode,
      });
      const started: SignInStarted = {
        run: { id: run.id, status: run.status, waitingFor: run.waitingFor },
        url: `${pageUrl(PAGES.site(row.siteId), c.req.url)}?run=${encodeURIComponent(run.id)}`,
      };
      return c.json(started, 201);
    },
  )
  /** A fresh access token: the one secret that may leave Scrape Weaver, and only for OAuth. */
  .post("/:id/token", async (c) => {
    const row = await ownedConnection(c.get("user").id, c.req.param("id"));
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
