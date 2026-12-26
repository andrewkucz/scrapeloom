/**
 * `/api/oauth-apps` (signed in): the user's OAuth apps and connecting accounts with them.
 * `/api/oauth/callback` (public): where providers send the browser back.
 */
import { Hono } from "hono";
import { z } from "zod";
import { internalError, jsonBody } from "../api-error.ts";
import type { AppEnv } from "../context.ts";
import { PAGES, pageUrl } from "../urls.ts";
import {
  createOAuthApp,
  deleteOAuthApp,
  getOAuthApp,
  listOAuthApps,
  updateOAuthApp,
} from "./apps.ts";
import { finishConnect, startConnect } from "./flow.ts";

const url = z.string().trim().min(1).max(2_000);

export const oauthAppInput = z.object({
  name: z.string().trim().min(1).max(100),
  slug: z.string().trim().min(1).max(60).optional(),
  clientId: z.string().trim().min(1).max(500),
  clientSecret: z.string().max(2_000).nullish(),
  authorizationUrl: url,
  tokenUrl: url,
  scopes: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  authParams: z.record(z.string().min(1).max(100), z.string().max(500)).optional(),
  apiDomains: z.array(z.string().trim().min(1).max(253)).max(20).optional(),
});

export const oauthAppPatch = oauthAppInput.partial();

export const connectInput = z.object({
  label: z.string().trim().min(1).max(200).optional(),
  connection: z.string().trim().min(1).max(100).optional(),
  returnTo: z.string().trim().min(1).max(2_000).optional(),
  state: z.string().max(500).optional(),
});

export const oauthAppRoutes = new Hono<AppEnv>()
  .onError((error, c) => internalError(c, error))
  .get("/", async (c) => {
    const apps = await listOAuthApps(c.get("user").id, c.req.url);
    return c.json({ ok: true as const, apps });
  })
  .post("/", jsonBody(oauthAppInput), async (c) => {
    const body = c.req.valid("json");
    const app = await createOAuthApp(
      c.get("user").id,
      { ...body, clientSecret: body.clientSecret ?? null },
      c.req.url,
    );
    return c.json({ ok: true as const, app }, 201);
  })
  .get("/:app", async (c) => {
    const app = await getOAuthApp(c.get("user").id, c.req.param("app"), c.req.url);
    return c.json({ ok: true as const, app });
  })
  .patch("/:app", jsonBody(oauthAppPatch), async (c) => {
    const app = await updateOAuthApp(
      c.get("user").id,
      c.req.param("app"),
      c.req.valid("json"),
      c.req.url,
    );
    return c.json({ ok: true as const, app });
  })
  .delete("/:app", async (c) => {
    await deleteOAuthApp(c.get("user").id, c.req.param("app"));
    return c.json({ ok: true as const });
  })
  .post("/:app/connect", jsonBody(connectInput), async (c) => {
    const started = await startConnect(
      c.get("user").id,
      c.req.param("app"),
      c.req.valid("json"),
      c.req.url,
    );
    return c.json({ ok: true as const, ...started });
  });

/** The provider's redirect. Public: the flow's sealed state says whose account it is. */
export const oauthCallbackRoutes = new Hono().get("/callback", async (c) => {
  let location: string;
  try {
    ({ location } = await finishConnect(c.req.query(), c.req.url));
  } catch (error) {
    console.error("[oauth] Callback failed", error);
    location = `${pageUrl(PAGES.connections, c.req.url)}?error=${encodeURIComponent("Couldn't connect the account")}`;
  }
  // The callback URL holds the code: keep it out of the next page's Referer and any cache.
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  return c.redirect(location, 302);
});
