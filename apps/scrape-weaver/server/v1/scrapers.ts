/**
 * `/api/v1/scrapers`: list saved scrapers, and run them, optionally as a connection (personal
 * tokens only).
 */
import type {
  JsonSchema,
  SavedScraper,
  ScraperPage,
  ScraperRunResult,
  WeaverErrorCode,
} from "@scrapeloom/client";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { ApiError, badRequest, jsonBody, notFound, queryOf } from "../api-error.ts";
import { ownedConnection } from "../connections/store.ts";
import { db } from "../db/database.ts";
import { queue } from "../jobs/index.ts";
import { oauthCredentialFor } from "../oauth/flow.ts";
import type { ApiRunInput } from "../scrapers/connected-run.ts";
import { listPage } from "../scrapers/store.ts";
import { sessionFor } from "../sites/sessions.ts";
import type { RunResult, SerializedError } from "../types.ts";
import { isoOf, PAGES, pageUrl } from "../urls.ts";
import type { V1Env } from "./auth.ts";
import { personalOnly } from "./scope.ts";

export const scraperListInput = z
  .object({
    scope: z.enum(["mine", "public"]).default("mine"),
    visibility: z.enum(["private", "unlisted", "public"]).optional(),
    q: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(200).optional(),
  })
  .refine((query) => query.scope === "mine" || query.visibility === undefined, {
    path: ["visibility"],
    message: 'Only with scope "mine"',
  });

/** A cursor names the last scraper of a page: base64url of `<createdAt>:<id>`. */
const cursorOf = (last: { createdAt: number; id: string }) =>
  Buffer.from(`${last.createdAt}:${last.id}`).toString("base64url");

function parseCursor(cursor: string): { createdAt: number; id: string } {
  const match = /^(\d{1,15}):([\w-]+)$/.exec(Buffer.from(cursor, "base64url").toString());
  if (!match) {
    throw badRequest("The request is invalid", [
      { path: "cursor", message: "Not a cursor from this endpoint" },
    ]);
  }
  return { createdAt: Number(match[1]), id: match[2]! };
}

type Listed = Awaited<ReturnType<typeof listPage>>["scrapers"][number];

const toSavedScraper = (row: Listed, requestUrl: string): SavedScraper => ({
  id: row.id,
  slug: row.slug,
  title: row.title,
  description: row.description,
  visibility: row.visibility,
  owner: row.owner,
  mine: row.mine,
  inputs: row.inputs as JsonSchema | null,
  urlPatterns: row.urlPatterns,
  sourceHost: row.sourceHost,
  tags: row.tags,
  revision: row.revision,
  lastCheck: row.lastCheck ? { status: row.lastCheck.status, at: isoOf(row.lastCheck.at) } : null,
  url: pageUrl(PAGES.scraper(row.id), requestUrl),
  createdAt: isoOf(row.createdAt),
  updatedAt: isoOf(row.updatedAt),
});

export const scraperRunInput = z.object({
  inputs: z.record(z.string(), z.unknown()).optional(),
  url: z.string().trim().min(1).max(8_000).optional(),
  connection: z.string().min(1).max(100).optional(),
});

/** Codes of `ApiError`s thrown inside the job, with their status. */
const WEAVER_STATUS: Partial<Record<WeaverErrorCode, ContentfulStatusCode>> = {
  SIGN_IN_REQUIRED: 409,
  OUTSIDE_DOMAINS: 400,
  UPSTREAM_FAILED: 502,
  NO_BRIDGE: 409,
  CONFLICT: 409,
  NOT_FOUND: 404,
  BAD_REQUEST: 400,
};

/** A failed run's error, in the public API's terms. */
export function runError(error: SerializedError): ApiError {
  const code = error.code;
  const status = WEAVER_STATUS[code as WeaverErrorCode];
  if (status) return new ApiError(status, code as WeaverErrorCode, error.message);
  switch (code) {
    case "INVALID_INPUT":
      return new ApiError(400, "BAD_REQUEST", error.message, {
        reason: code,
        ...(error.issues
          ? { issues: error.issues.map((i) => ({ path: i.pointer ?? "", message: i.message })) }
          : {}),
      });
    case "INVALID_URL":
    case "UNSUPPORTED_PROTOCOL":
      return new ApiError(400, "BAD_REQUEST", error.message, { reason: code });
    case "INVALID_DEFINITION":
    case "INVALID_TEMPLATE":
      return new ApiError(409, "CONFLICT", `The saved definition is invalid: ${error.message}`, {
        reason: code,
      });
    case "CANCELLED":
      return new ApiError(503, "INTERNAL", error.message, { retryable: true });
    default:
      return new ApiError(502, "UPSTREAM_FAILED", error.message, {
        reason: code,
        retryable: ["TIMEOUT", "NETWORK_ERROR", "BOT_PROTECTION", "HTTP_ERROR"].includes(code),
        ...(error.status !== undefined ? { status: error.status } : {}),
      });
  }
}

/** Personal tokens only: a scraper's definition decides where requests go, outside any grant. */
export const v1Scrapers = new Hono<V1Env>()
  .use(personalOnly)
  .get("/", queryOf(scraperListInput), async (c) => {
    const { cursor, ...query } = c.req.valid("query");
    const { scrapers, more } = await listPage(c.get("user").id, {
      ...query,
      ...(cursor ? { after: parseCursor(cursor) } : {}),
    });
    const page: ScraperPage = {
      scrapers: scrapers.map((row) => toSavedScraper(row, c.req.url)),
      nextCursor: more ? cursorOf(scrapers.at(-1)!) : null,
    };
    return c.json(page);
  })
  .post("/:id/run", jsonBody(scraperRunInput), async (c) => {
    const user = c.get("user");
    const id = c.req.param("id");
    const body = c.req.valid("json");
    // Your own scrapers by id or slug; others' by id when they're shared.
    const scraper = await db
      .selectFrom("scraper")
      .select(["id", "ownerId", "title", "text", "format", "visibility"])
      .where((eb) =>
        eb.or([
          eb.and([
            eb("id", "=", id),
            eb.or([eb("ownerId", "=", user.id), eb("visibility", "!=", "private")]),
          ]),
          eb.and([eb("ownerId", "=", user.id), eb("slug", "=", id)]),
        ]),
      )
      .orderBy((eb) => eb.case().when("ownerId", "=", user.id).then(0).else(1).end())
      .executeTakeFirst();
    if (!scraper) throw notFound("Scraper");

    if (body.connection) {
      // A shared definition decides which requests go out with your session: only run your own.
      if (scraper.ownerId !== user.id) {
        throw new ApiError(
          409,
          "CONFLICT",
          "Only your own scrapers can run as a connection: fork this one first",
        );
      }
      // Fail before queueing when the connection can't be used.
      const row = await ownedConnection(user.id, body.connection);
      if (row.kind === "site") await sessionFor(row);
      else await oauthCredentialFor(row);
    }

    const input: ApiRunInput = {
      scraperId: scraper.id,
      text: scraper.text,
      format: scraper.format,
      ...(body.inputs ? { inputs: body.inputs } : {}),
      ...(body.url ? { url: body.url } : {}),
      ...(body.connection ? { connectionId: body.connection } : {}),
    };
    const job = queue.submit("api-run", input, { userId: user.id, label: scraper.title });
    const onAbort = () => queue.cancel(job.id, user.id, "The caller stopped waiting.");
    c.req.raw.signal.addEventListener("abort", onAbort, { once: true });
    const outcome = await queue
      .wait(job.id)
      .finally(() => c.req.raw.signal.removeEventListener("abort", onAbort));
    if (!outcome.ok) throw runError(outcome.error);
    const { report } = outcome as unknown as RunResult;
    const result: ScraperRunResult = {
      data: report.data,
      diagnostics: report.diagnostics.map((d) => ({
        level: d.level,
        code: d.code,
        message: d.message,
        ...(d.path !== undefined ? { path: d.path } : {}),
        ...(d.url !== undefined ? { url: d.url } : {}),
      })),
      requests: report.requests.map((r) => ({
        method: r.method,
        url: r.url,
        ...(r.status !== undefined ? { status: r.status } : {}),
        durationMs: r.durationMs,
        ...(r.error !== undefined ? { error: r.error } : {}),
      })),
      durationMs: report.durationMs,
    };
    return c.json(result);
  });
