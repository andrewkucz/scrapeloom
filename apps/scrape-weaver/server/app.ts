import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { isEmailAllowed } from "./allowlist.ts";
import { auth, ensureAuthSchema, NOT_ALLOWED_MESSAGE } from "./auth.ts";
import { checkDefinition, listCatalog, runDefinition, validate } from "./definitions.ts";
import { serializeError } from "./errors.ts";
import { inspectPage, normalizeUrl } from "./inspect.ts";
import { captureNetwork } from "./network.ts";

/** Every scrape stops after this long, or when the browser cancels the request. */
const TIMEOUT_MS = 60_000;

function deadline(request: Request): AbortSignal {
  return AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]);
}

const headers = z.record(z.string().min(1), z.string()).default({});
const pageRequest = z
  .object({
    method: z
      .string()
      .trim()
      .regex(/^[A-Za-z]+$/)
      .transform((method) => method.toUpperCase())
      .default("GET"),
    body: z.string().max(1_000_000).optional(),
    contentType: z.string().trim().max(200).optional(),
  })
  .optional();
const target = {
  url: z.string().trim().min(1),
  headers,
  request: pageRequest,
  fetchEndpoints: z.boolean().default(false),
  limit: z.number().int().min(1).max(30).default(12),
};
const definitionText = {
  text: z.string().max(1_000_000),
  format: z.enum(["json", "yaml"]).default("json"),
};

const api = new Hono()
  .use(compress())
  // Scrape outcomes (including failures) are 200s with `ok`; only malformed requests are 4xx.
  .post("/inspect", zValidator("json", z.object(target)), async (c) => {
    try {
      const result = await inspectPage(c.req.valid("json"), deadline(c.req.raw));
      return c.json({ ok: true as const, ...result });
    } catch (error) {
      return c.json({ ok: false as const, error: serializeError(error) });
    }
  })
  .post(
    "/network",
    zValidator(
      "json",
      z.object({
        ...target,
        scroll: z.boolean().default(true),
        blockTrackers: z.boolean().default(true),
      }),
    ),
    async (c) => {
      const request = c.req.valid("json");
      try {
        const result = await captureNetwork(
          { ...request, url: normalizeUrl(request.url) },
          deadline(c.req.raw),
        );
        return c.json({ ok: true as const, ...result });
      } catch (error) {
        return c.json({ ok: false as const, error: serializeError(error) });
      }
    },
  )
  .post("/validate", zValidator("json", z.object(definitionText)), (c) => {
    try {
      return c.json({ ok: true as const, ...validate(c.req.valid("json")) });
    } catch (error) {
      return c.json({ ok: false as const, error: serializeError(error) });
    }
  })
  .post(
    "/run",
    zValidator(
      "json",
      z.object({
        ...definitionText,
        inputs: z.record(z.string(), z.unknown()).optional(),
        url: z.string().trim().min(1).optional(),
        headers,
        trace: z.boolean().default(true),
      }),
    ),
    async (c) => {
      try {
        const result = await runDefinition(c.req.valid("json"), deadline(c.req.raw));
        return c.json({ ok: true as const, ...result });
      } catch (error) {
        return c.json({ ok: false as const, error: serializeError(error) });
      }
    },
  )
  .post(
    "/check",
    zValidator(
      "json",
      z.object({
        ...definitionText,
        mode: z.enum(["shape", "subset", "exact"]).default("shape"),
        minCoverage: z.number().min(0).max(1).optional(),
        headers,
      }),
    ),
    async (c) => {
      try {
        const result = await checkDefinition(c.req.valid("json"), deadline(c.req.raw));
        return c.json({ ok: true as const, ...result });
      } catch (error) {
        return c.json({ ok: false as const, error: serializeError(error) });
      }
    },
  )
  .get("/catalog", (c) => c.json({ definitions: listCatalog() }));

/** Every API route but `/api/auth/*` needs a signed-in user who is still on the access list. */
const requireUser = createMiddleware(async (c, next) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json(
      {
        ok: false as const,
        error: { name: "AuthError", code: "UNAUTHENTICATED", message: "Sign in to continue." },
      },
      401,
    );
  }
  // Checked on every request, so removing an address locks it out at once.
  if (!isEmailAllowed(session.user.email)) {
    return c.json(
      {
        ok: false as const,
        error: { name: "AuthError", code: "NOT_ALLOWED", message: NOT_ALLOWED_MESSAGE },
      },
      403,
    );
  }
  await next();
});

const app = new Hono()
  .use("/api/*", async (_c, next) => {
    await ensureAuthSchema();
    await next();
  })
  .on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw))
  .use("/api/*", requireUser)
  .route("/api", api);

export default app;
