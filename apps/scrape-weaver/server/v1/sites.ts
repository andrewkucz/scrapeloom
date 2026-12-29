/**
 * `/api/v1/sites`: sites and their capabilities (see `@scrapeloom/client`). A scoped token sees
 * only the sites its granted logins belong to (with counts of those logins only), can't add
 * sites, and runs capabilities only as granted logins and up to its effect ceiling.
 */
import type { Connection, Site } from "@scrapeloom/client";
import type { Context } from "hono";
import { Hono } from "hono";
import { jsonBody } from "../api-error.ts";
import { connectionsByIds } from "../connections/store.ts";
import { runActiveCapability } from "../sites/capabilities.ts";
import { capabilityRunInput, siteCreateInput } from "../sites/routes.ts";
import {
  activeCapabilities,
  createSite,
  getSiteInfo,
  listSites,
  publicSite,
  toCapability,
} from "../sites/store.ts";
import type { V1Env } from "./auth.ts";
import { grantedConnection, personalOnly, visibleSite } from "./scope.ts";

/** A site as a scoped token sees it: counts of its granted logins only. */
async function scopedSites(c: Context<V1Env>, sites: Site[]): Promise<Site[]> {
  const grant = c.get("grant");
  if (!grant) return sites;
  const granted: Connection[] = await connectionsByIds(
    c.get("user").id,
    [...grant.connections],
    c.req.url,
  );
  return sites.flatMap((site) => {
    const logins = granted.filter((g) => g.site?.id === site.id);
    if (!logins.length) return [];
    const count = (status: string) => logins.filter((l) => l.status === status).length;
    return [
      {
        ...site,
        connections: { total: logins.length, ready: count("ready"), expired: count("expired") },
      },
    ];
  });
}

export const siteInput = siteCreateInput.omit({ signIn: true });

export const v1Sites = new Hono<V1Env>()
  .get("/", async (c) => {
    const sites = await listSites(c.get("user").id, c.req.url);
    return c.json({ sites: await scopedSites(c, sites.map(publicSite)) });
  })
  .post("/", personalOnly, jsonBody(siteInput), async (c) =>
    c.json(publicSite(await createSite(c.get("user").id, c.req.valid("json"), c.req.url)), 201),
  )
  .get("/:site", async (c) => {
    const site = await visibleSite(c, c.req.param("site"));
    const info = publicSite(await getSiteInfo(c.get("user").id, site.id, c.req.url));
    return c.json((await scopedSites(c, [info]))[0] ?? info);
  })
  .get("/:site/capabilities", async (c) => {
    const site = await visibleSite(c, c.req.param("site"));
    const capabilities = (await activeCapabilities(site)).map((c) => toCapability(c.row, c.def));
    return c.json({ capabilities });
  })
  .post("/:site/capabilities/:key/run", jsonBody(capabilityRunInput), async (c) => {
    const site = await visibleSite(c, c.req.param("site"));
    const input = c.req.valid("json");
    await grantedConnection(c, input.connection);
    const grant = c.get("grant");
    return c.json(
      await runActiveCapability(
        c.get("user").id,
        site.id,
        c.req.param("key"),
        input,
        c.req.raw.signal,
        grant ? { maxEffect: grant.maxEffect } : {},
      ),
    );
  });
