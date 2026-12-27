/** `/api/v1/scrapers`: run saved scrapers, optionally as a connection (personal tokens only). */
import type { ScraperRunResult, WeaverErrorCode } from "@scrapeloom/client";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { ApiError, jsonBody, notFound } from "../api-error.ts";
import { ownedConnection } from "../connections/store.ts";
import { db } from "../db/database.ts";
import { queue } from "../jobs/index.ts";
import { oauthCredentialFor } from "../oauth/flow.ts";
import type { ApiRunInput } from "../scrapers/connected-run.ts";
import { sessionFor } from "../sites/sessions.ts";
import type { RunResult, SerializedError } from "../types.ts";
import type { V1Env } from "./auth.ts";
import { personalOnly } from "./scope.ts";

const runInput = z.object({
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
  .post("/:id/run", jsonBody(runInput), async (c) => {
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
