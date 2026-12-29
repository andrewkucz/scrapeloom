/**
 * `/api/v1/connect-sessions`: hand a person to Scrape Weaver and learn the result by polling.
 * Mounted before the v1 auth middleware, because it authenticates on its own:
 *
 * - `POST /`: with an API token (personal or scoped), a session that picks, adds or repairs
 *   connections; without one, a pairing (limited per client address), answered with a poll
 *   token (`swp_…`).
 * - `GET /:id?wait=N` and `DELETE /:id`: the token that made it, or the pairing's poll token.
 *   Anyone else gets 404.
 *
 * See `connect/store.ts` for what happens on the page.
 */
import type { ConnectSessionInput } from "@scrapeloom/client";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, jsonBody, queryOf } from "../api-error.ts";
import { ensureSchema } from "../auth.ts";
import { clientIp } from "../client-ip.ts";
import {
  cancelConnectSession,
  createConnectSession,
  POLL_TOKEN_PREFIX,
  readConnectSession,
  type SessionReader,
} from "../connect/store.ts";
import { bearerOf } from "../tokens/store.ts";
import { authenticateApiToken, setTokenIdentity, type V1Env } from "./auth.ts";

const id = z.string().trim().min(1).max(100);
const effect = z.enum(["read", "write", "destructive"]);
/** A suggested URL: http(s) only, since the page links to it and prefills forms with it. */
const url = z
  .string()
  .trim()
  .min(1)
  .max(2_000)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  }, "Use an http(s) URL");

const want = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("oauth"),
    app: id.optional(),
    label: z.string().trim().min(1).max(200).optional(),
    suggest: z
      .object({
        name: z.string().trim().min(1).max(100),
        authorizationUrl: url,
        tokenUrl: url,
        scopes: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
        authParams: z.record(z.string().min(1).max(100), z.string().max(500)).optional(),
        apiDomains: z.array(z.string().trim().min(1).max(253)).max(20).optional(),
      })
      .optional(),
  }),
  z.object({
    kind: z.literal("site"),
    site: id.optional(),
    suggest: z.object({ name: z.string().trim().min(1).max(100), startUrl: url }).optional(),
  }),
  z.object({
    kind: z.literal("repair"),
    connection: id,
    mode: z.enum(["auto", "manual"]).optional(),
  }),
]);

export const connectSessionInput = z.object({
  client: z
    .object({
      name: z.string().trim().min(1).max(100),
      detail: z.string().trim().max(200).optional(),
    })
    .optional(),
  want: want.optional(),
  maxEffect: effect.optional(),
}) satisfies z.ZodType<ConnectSessionInput>;

/** `wait` is in seconds; clamped to 0–25 (`MAX_WAIT_SECONDS`). */
export const connectSessionQuery = z.object({ wait: z.coerce.number().optional() });

const unauthenticated = (message: string) => new ApiError(401, "UNAUTHENTICATED", message);

/** Who may read or cancel a session: the token that made it, or its poll token. */
async function readerOf(header: string | undefined): Promise<SessionReader> {
  if (!header) {
    throw unauthenticated(
      "Send the API token that made the session, or the pairing's poll token: `Authorization: Bearer …`",
    );
  }
  const token = bearerOf(header);
  if (!token) throw unauthenticated("Send the token as `Authorization: Bearer …`");
  if (token.startsWith(POLL_TOKEN_PREFIX)) return { kind: "poll", token };
  const { identity } = await authenticateApiToken(token);
  return { kind: "token", tokenId: identity.token.id };
}

export const v1ConnectSessions = new Hono<V1Env>()
  .use(async (_c, next) => {
    await ensureSchema();
    await next();
  })
  .post("/", jsonBody(connectSessionInput), async (c) => {
    const header = c.req.header("authorization");
    let creator = null;
    if (header) {
      const token = bearerOf(header);
      if (!token) throw unauthenticated("Send the token as `Authorization: Bearer swk_…`");
      const found = await authenticateApiToken(token);
      setTokenIdentity(c, found);
      creator = found;
    }
    const created = await createConnectSession(c.req.valid("json"), creator, {
      ip: clientIp(c),
      requestUrl: c.req.url,
    });
    c.header("Cache-Control", "no-store");
    return c.json(created, 201);
  })
  .get("/:id", queryOf(connectSessionQuery), async (c) => {
    const reader = await readerOf(c.req.header("authorization"));
    const session = await readConnectSession(c.req.param("id"), reader, {
      wait: c.req.valid("query").wait,
      signal: c.req.raw.signal,
      requestUrl: c.req.url,
    });
    c.header("Cache-Control", "no-store");
    return c.json(session);
  })
  .delete("/:id", async (c) => {
    const reader = await readerOf(c.req.header("authorization"));
    return c.json(await cancelConnectSession(c.req.param("id"), reader, c.req.url));
  });
