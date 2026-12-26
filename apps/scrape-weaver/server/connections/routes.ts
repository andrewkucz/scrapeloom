/**
 * `/api/connections` (signed in): the user's site logins and OAuth accounts. The public API
 * (`/api/v1/connections`) has the same operations with the same bodies (`v1/connections.ts`).
 */
import type { Connection } from "@scrapeloom/client";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, internalError, jsonBody, queryOf } from "../api-error.ts";
import type { AppEnv } from "../context.ts";
import { oauthCredentialFor } from "../oauth/flow.ts";
import { checkSiteSession, clearSession, type SessionCheckResult } from "../sites/sessions.ts";
import { proxyRequest } from "./proxy.ts";
import {
  connectionDto,
  createSiteConnection,
  deleteConnection,
  getConnection,
  listConnections,
  ownedConnection,
  updateConnection,
} from "./store.ts";

export const connectionFilter = z.object({
  site: z.string().min(1).max(100).optional(),
  app: z.string().min(1).max(100).optional(),
  kind: z.enum(["site", "oauth"]).optional(),
});

const secret = z.string().max(4_000);

export const siteConnectionInput = z.object({
  site: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(200),
  username: z.string().max(500).optional(),
  password: secret.optional(),
  totpSecret: z.string().max(1_000).optional(),
});

export const connectionUpdate = z.object({
  label: z.string().trim().min(1).max(200).optional(),
  username: z.string().max(500).optional(),
  password: secret.optional(),
  totpSecret: z.string().max(1_000).optional(),
});

const headerName = z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/, "Not a header name");

export const proxyRequestInput = z.object({
  method: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]))
    .optional(),
  url: z.string().trim().min(1).max(8_000),
  headers: z
    .record(headerName, z.string().max(8_000))
    .refine((h) => Object.keys(h).length <= 50, "At most 50 headers")
    .optional(),
  body: z.string().max(14_000_000).optional(),
  bodyEncoding: z.enum(["utf8", "base64"]).optional(),
  redirect: z.enum(["follow", "manual"]).optional(),
});

/**
 * Checks a connection now. Site logins: their session (HTTP, or the bridge for browser
 * checks). OAuth accounts: refreshes the token if it must; a refusal leaves it `needs_reauth`.
 */
export async function checkConnection(
  ownerId: string,
  id: string,
  requestUrl?: string,
  signal?: AbortSignal,
): Promise<{ connection: Connection; check: SessionCheckResult | null }> {
  const row = await ownedConnection(ownerId, id);
  let check: SessionCheckResult | null = null;
  if (row.kind === "site") {
    check = await checkSiteSession(row, { signal });
  } else {
    try {
      await oauthCredentialFor(row);
    } catch (error) {
      // 409: the provider refused for good, and the connection now says so. Others may pass.
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
    }
  }
  return { connection: await getConnection(ownerId, id, requestUrl), check };
}

export const connectionRoutes = new Hono<AppEnv>()
  .onError((error, c) => internalError(c, error))
  .get("/", queryOf(connectionFilter), async (c) => {
    const connections = await listConnections(c.get("user").id, c.req.valid("query"), c.req.url);
    return c.json({ ok: true as const, connections });
  })
  .post("/", jsonBody(siteConnectionInput), async (c) => {
    const connection = await createSiteConnection(c.get("user").id, c.req.valid("json"), c.req.url);
    return c.json({ ok: true as const, connection }, 201);
  })
  .get("/:id", async (c) => {
    const connection = await getConnection(c.get("user").id, c.req.param("id"), c.req.url);
    return c.json({ ok: true as const, connection });
  })
  .patch("/:id", jsonBody(connectionUpdate), async (c) => {
    const connection = await updateConnection(
      c.get("user").id,
      c.req.param("id"),
      c.req.valid("json"),
      c.req.url,
    );
    return c.json({ ok: true as const, connection });
  })
  .delete("/:id", async (c) => {
    await deleteConnection(c.get("user").id, c.req.param("id"));
    return c.json({ ok: true as const });
  })
  .post("/:id/check", async (c) => {
    const result = await checkConnection(
      c.get("user").id,
      c.req.param("id"),
      c.req.url,
      c.req.raw.signal,
    );
    return c.json({ ok: true as const, ...result });
  })
  /** Signs a site login out: forgets its session (the login stays). */
  .post("/:id/sign-out", async (c) => {
    const row = await ownedConnection(c.get("user").id, c.req.param("id"));
    if (row.kind !== "site") throw new ApiError(400, "BAD_REQUEST", "Only site logins sign out");
    await clearSession(row.id);
    return c.json({ ok: true as const, connection: await connectionDto(row, c.req.url) });
  })
  .post("/:id/fetch", jsonBody(proxyRequestInput), async (c) => {
    const row = await ownedConnection(c.get("user").id, c.req.param("id"));
    const response = await proxyRequest(row, c.req.valid("json"), { signal: c.req.raw.signal });
    return c.json({ ok: true as const, response });
  });
