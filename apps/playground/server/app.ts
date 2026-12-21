import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { z } from "zod";
import { checkDefinition, listCatalog, runDefinition, validate } from "./definitions.ts";
import { serializeError } from "./errors.ts";
import { inspectPage } from "./inspect.ts";

/** Every scrape stops after this long, or when the browser cancels the request. */
const TIMEOUT_MS = 60_000;

function deadline(request: Request): AbortSignal {
  return AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]);
}

const headers = z.record(z.string().min(1), z.string()).default({});
const definitionText = {
  text: z.string().max(1_000_000),
  format: z.enum(["json", "yaml"]).default("json"),
};

const api = new Hono()
  .use(compress())
  // Scrape outcomes (including failures) are 200s with `ok`; only malformed requests are 4xx.
  .post(
    "/inspect",
    zValidator(
      "json",
      z.object({
        url: z.string().trim().min(1),
        headers,
        fetchEndpoints: z.boolean().default(false),
        limit: z.number().int().min(1).max(30).default(12),
      }),
    ),
    async (c) => {
      try {
        const result = await inspectPage(c.req.valid("json"), deadline(c.req.raw));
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

const app = new Hono().route("/api", api);

export default app;
