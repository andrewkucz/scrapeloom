/**
 * `/api/v1/oauth-apps`: reading the user's OAuth apps (personal tokens only). Apps are added and
 * changed in Scrape Weaver's own pages, so client secrets are only ever typed there; another app
 * connects accounts with an `oauth` connect session.
 */
import { Hono } from "hono";
import { getOAuthApp, listOAuthApps } from "../oauth/apps.ts";
import type { V1Env } from "./auth.ts";
import { personalOnly } from "./scope.ts";

export const v1OAuthApps = new Hono<V1Env>()
  .use(personalOnly)
  .get("/", async (c) => c.json({ apps: await listOAuthApps(c.get("user").id, c.req.url) }))
  .get("/:app", async (c) =>
    c.json(await getOAuthApp(c.get("user").id, c.req.param("app"), c.req.url)),
  );
