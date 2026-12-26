/**
 * `/api/tokens`: the signed-in user's API tokens (`kind=api`) and bridge tokens
 * (`kind=bridge`). A new token is in the response once; lists never show it.
 */
import { Hono } from "hono";
import { z } from "zod";
import { internalError, jsonBody, queryOf } from "../api-error.ts";
import { bridges } from "../bridge/registry.ts";
import type { AppEnv } from "../context.ts";
import { createToken, listTokens, revokeToken } from "./store.ts";

const kind = z.enum(["api", "bridge"]);

export const tokenRoutes = new Hono<AppEnv>()
  .onError((error, c) => internalError(c, error))
  .get("/", queryOf(z.object({ kind: kind.default("api") })), async (c) => {
    const tokens = await listTokens(c.get("user").id, c.req.valid("query").kind);
    return c.json({ ok: true as const, tokens });
  })
  .post(
    "/",
    jsonBody(
      z.object({
        kind,
        name: z.string().trim().min(1).max(100),
        /** API tokens only; omit for no expiry. */
        expiresInDays: z.number().int().min(1).max(3650).nullish(),
      }),
    ),
    async (c) => {
      const created = await createToken(c.get("user").id, c.req.valid("json"));
      return c.json({ ok: true as const, ...created }, 201);
    },
  )
  .delete("/:id", async (c) => {
    const row = await revokeToken(c.get("user").id, c.req.param("id"));
    if (row.kind === "bridge") bridges.disconnectToken(row.id);
    return c.json({ ok: true as const });
  });
