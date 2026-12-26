/** `/api/v1/sites`: sites and their capabilities (see `@scrapeloom/client`). */
import { Hono } from "hono";
import { jsonBody } from "../api-error.ts";
import { runActiveCapability } from "../sites/capabilities.ts";
import { capabilityRunInput, siteCreateInput } from "../sites/routes.ts";
import {
  activeCapabilities,
  createSite,
  getSiteInfo,
  listSites,
  publicSite,
  resolveSite,
  toCapability,
} from "../sites/store.ts";
import type { V1Env } from "./auth.ts";

export const v1Sites = new Hono<V1Env>()
  .get("/", async (c) => {
    const sites = await listSites(c.get("user").id, c.req.url);
    return c.json({ sites: sites.map(publicSite) });
  })
  .post("/", jsonBody(siteCreateInput.omit({ signIn: true })), async (c) =>
    c.json(publicSite(await createSite(c.get("user").id, c.req.valid("json"), c.req.url)), 201),
  )
  .get("/:site", async (c) =>
    c.json(publicSite(await getSiteInfo(c.get("user").id, c.req.param("site"), c.req.url))),
  )
  .get("/:site/capabilities", async (c) => {
    const site = await resolveSite(c.get("user").id, c.req.param("site"));
    const capabilities = (await activeCapabilities(site)).map((c) => toCapability(c.row, c.def));
    return c.json({ capabilities });
  })
  .post("/:site/capabilities/:key/run", jsonBody(capabilityRunInput), async (c) =>
    c.json(
      await runActiveCapability(
        c.get("user").id,
        c.req.param("site"),
        c.req.param("key"),
        c.req.valid("json"),
        c.req.raw.signal,
      ),
    ),
  );
