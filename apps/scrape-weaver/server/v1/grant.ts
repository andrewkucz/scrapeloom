/**
 * `/api/v1/grant`: a scoped token gives back what it was granted. `DELETE /connections/:id`
 * stops using one connection; `DELETE /` revokes the token itself. Personal tokens have no
 * grant (403).
 */
import { Hono } from "hono";
import { ApiError, notFound } from "../api-error.ts";
import { releaseFromGrant, revokeScopedToken } from "../connect/grants.ts";
import type { V1Env } from "./auth.ts";

function grantOf(grant: V1Env["Variables"]["grant"]) {
  if (!grant) {
    throw new ApiError(
      403,
      "NOT_ALLOWED",
      "Only an app's scoped token has a grant; revoke personal tokens in Settings › API tokens",
    );
  }
  return grant;
}

export const v1Grant = new Hono<V1Env>()
  .delete("/connections/:id", async (c) => {
    const grant = grantOf(c.get("grant"));
    if (!(await releaseFromGrant(grant.tokenId, c.req.param("id")))) throw notFound("Connection");
    return c.json({ ok: true as const });
  })
  .delete("/", async (c) => {
    const grant = grantOf(c.get("grant"));
    await revokeScopedToken(grant.tokenId);
    return c.json({ ok: true as const });
  });
