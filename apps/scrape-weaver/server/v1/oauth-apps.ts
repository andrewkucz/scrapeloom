/** `/api/v1/oauth-apps`: OAuth clients and connecting accounts with them. */
import { Hono } from "hono";
import { jsonBody } from "../api-error.ts";
import {
  createOAuthApp,
  deleteOAuthApp,
  getOAuthApp,
  listOAuthApps,
  updateOAuthApp,
} from "../oauth/apps.ts";
import { startConnect } from "../oauth/flow.ts";
import { connectInput, oauthAppInput, oauthAppPatch } from "../oauth/routes.ts";
import type { V1Env } from "./auth.ts";

export const v1OAuthApps = new Hono<V1Env>()
  .get("/", async (c) => c.json({ apps: await listOAuthApps(c.get("user").id, c.req.url) }))
  .post("/", jsonBody(oauthAppInput), async (c) => {
    const body = c.req.valid("json");
    return c.json(
      await createOAuthApp(
        c.get("user").id,
        { ...body, clientSecret: body.clientSecret ?? null },
        c.req.url,
      ),
      201,
    );
  })
  .get("/:app", async (c) =>
    c.json(await getOAuthApp(c.get("user").id, c.req.param("app"), c.req.url)),
  )
  .patch("/:app", jsonBody(oauthAppPatch), async (c) =>
    c.json(
      await updateOAuthApp(c.get("user").id, c.req.param("app"), c.req.valid("json"), c.req.url),
    ),
  )
  .delete("/:app", async (c) => {
    await deleteOAuthApp(c.get("user").id, c.req.param("app"));
    return c.json({ ok: true as const });
  })
  .post("/:app/connect", jsonBody(connectInput), async (c) =>
    c.json(
      await startConnect(c.get("user").id, c.req.param("app"), c.req.valid("json"), c.req.url),
    ),
  );
