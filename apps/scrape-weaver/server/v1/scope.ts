/**
 * What a scoped token (an app paired with a connect session) may reach in `/api/v1`. Personal
 * tokens and session cookies have no grant and pass every check.
 *
 * - Endpoints that create, change or delete anything (and scrapers, OAuth apps) answer 403
 *   `NOT_ALLOWED` (`personalOnly`).
 * - Connections outside the grant answer 404, as if they didn't exist (`grantedConnection`);
 *   sites are visible only through a granted login (`visibleSite`).
 * - Capabilities run up to the grant's `maxEffect` (`runActiveCapability`), and so do proxied
 *   requests: GET and HEAD read, DELETE destroys, every other method writes (`checkProxyMethod`).
 */
import type { CapabilityEffect, Connection } from "@scrapeloom/client";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { ApiError, notFound } from "../api-error.ts";
import { effectAllowed, type Grant } from "../connect/grants.ts";
import { ownedConnection } from "../connections/store.ts";
import { db } from "../db/database.ts";
import type { ConnectionRow, SiteRow } from "../db/schema.ts";
import { resolveSite } from "../sites/store.ts";
import type { V1Env } from "./auth.ts";

export const scopedRefusal = () =>
  new ApiError(
    403,
    "NOT_ALLOWED",
    "This app's token is scoped to the connections it was granted: it can't do this",
  );

/** Refuses scoped tokens. */
export const personalOnly = createMiddleware<V1Env>(async (c, next) => {
  if (c.get("grant")) throw scopedRefusal();
  await next();
});

/** One of the user's connections that the request may use (404 outside a grant). */
export async function grantedConnection(c: Context<V1Env>, id: string): Promise<ConnectionRow> {
  const grant = c.get("grant");
  if (grant && !grant.connections.has(id)) throw notFound("Connection");
  return ownedConnection(c.get("user").id, id);
}

/** Whether a grant has a login of the site. */
export async function grantSeesSite(grant: Grant, siteId: string): Promise<boolean> {
  const ids = [...grant.connections];
  if (!ids.length) return false;
  const row = await db
    .selectFrom("connection")
    .select("id")
    .where("siteId", "=", siteId)
    .where("id", "in", ids)
    .executeTakeFirst();
  return row !== undefined;
}

/** One of the user's sites that the request may see (404 when a grant has no login of it). */
export async function visibleSite(c: Context<V1Env>, idOrSlug: string): Promise<SiteRow> {
  const site = await resolveSite(c.get("user").id, idOrSlug);
  const grant = c.get("grant");
  if (grant && !(await grantSeesSite(grant, site.id))) throw notFound("Site");
  return site;
}

/** Only what a grant covers, in the same order. */
export function withinGrant(c: Context<V1Env>, connections: Connection[]): Connection[] {
  const grant = c.get("grant");
  return grant ? connections.filter((x) => grant.connections.has(x.id)) : connections;
}

/** What a proxied request may do, judged as capabilities are: GET and HEAD read, DELETE destroys, the rest write. */
export function methodEffect(method: string | undefined): CapabilityEffect {
  const m = (method ?? "GET").toUpperCase();
  if (m === "GET" || m === "HEAD") return "read";
  if (m === "DELETE") return "destructive";
  return "write";
}

/** The proxy sends only methods within the grant's ceiling (`methodEffect`). */
export function checkProxyMethod(c: Context<V1Env>, method: string | undefined): void {
  const grant = c.get("grant");
  const effect = methodEffect(method);
  if (grant && !effectAllowed(effect, grant.maxEffect)) {
    const m = (method ?? "GET").toUpperCase();
    throw new ApiError(
      403,
      "NOT_ALLOWED",
      grant.maxEffect === "read"
        ? `This app may only read: it can send GET and HEAD requests, not ${m}`
        : `${m} is ${effect}, and this app may only make ${grant.maxEffect} requests`,
    );
  }
}
