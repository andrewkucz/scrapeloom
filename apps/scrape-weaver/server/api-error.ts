/**
 * Errors with an HTTP status and a stable code, thrown by the sites, connections, OAuth and
 * token modules. The internal API renders them as `{ok: false, error}`, the public API
 * (`/api/v1`) as `{error}` (see `ErrorBody` in `@scrapeloom/client`).
 */
import { zValidator } from "@hono/zod-validator";
import type { ErrorBody, WeaverErrorCode } from "@scrapeloom/client";
import { SessionError } from "@scrapeloom/sites";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { type z, ZodError } from "zod";
import { QueueError } from "./jobs/queue.ts";

export type ApiErrorExtra = Omit<ErrorBody["error"], "code" | "message">;

export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: WeaverErrorCode;
  readonly extra: ApiErrorExtra;

  constructor(
    status: ContentfulStatusCode,
    code: WeaverErrorCode,
    message: string,
    extra: ApiErrorExtra = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
    this.name = "ApiError";
  }
}

export const notFound = (what: string) => new ApiError(404, "NOT_FOUND", `${what} not found`);
export const badRequest = (message: string, issues?: { path: string; message: string }[]) =>
  new ApiError(400, "BAD_REQUEST", message, issues ? { issues } : {});
export const conflict = (message: string) => new ApiError(409, "CONFLICT", message);

const QUEUE_CODES: Record<QueueError["code"], WeaverErrorCode> = {
  QUEUE_FULL: "RATE_LIMITED",
  LIMIT_REACHED: "RATE_LIMITED",
  BUSY: "RATE_LIMITED",
  NOT_CONFIGURED: "NOT_CONFIGURED",
  NOT_FOUND: "NOT_FOUND",
  UNKNOWN_JOB_KIND: "BAD_REQUEST",
};

/**
 * Any thrown value as an `ApiError`: zod issues become `BAD_REQUEST`, queue refusals
 * `RATE_LIMITED`, session refusals `OUTSIDE_DOMAINS` or `SIGN_IN_REQUIRED`, the rest `INTERNAL`.
 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof ZodError) {
    return badRequest(
      "The request is invalid",
      error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  if (error instanceof SyntaxError) return badRequest("The body isn't valid JSON");
  if (error instanceof HTTPException && error.status < 500) {
    return new ApiError(error.status as ContentfulStatusCode, "BAD_REQUEST", error.message);
  }
  if (error instanceof QueueError) {
    return new ApiError(error.status, QUEUE_CODES[error.code], error.message, {
      retryable: error.code !== "NOT_CONFIGURED" && error.code !== "NOT_FOUND",
    });
  }
  if (error instanceof SessionError) {
    return error.code === "refused" || error.code === "insecure"
      ? new ApiError(400, "OUTSIDE_DOMAINS", error.message)
      : new ApiError(409, "SIGN_IN_REQUIRED", error.message);
  }
  console.error("[scrape-weaver]", error);
  return new ApiError(500, "INTERNAL", "Something went wrong on the server");
}

/** The public API's error response. */
export function v1Error(c: Context, error: unknown) {
  const e = toApiError(error);
  return c.json(
    { error: { code: e.code, message: e.message, ...e.extra } } satisfies ErrorBody,
    e.status,
  );
}

/** The internal API's error response (`{ok: false, error}`, like the rest of `/api`). */
export function internalError(c: Context, error: unknown) {
  const e = toApiError(error);
  return c.json(
    {
      ok: false as const,
      error: { name: "ApiError", code: e.code, message: e.message, ...e.extra },
    },
    e.status,
  );
}

/** Validates a JSON body; failures become `BAD_REQUEST` with issues, through `onError`. */
export const jsonBody = <T extends z.ZodType>(schema: T) =>
  zValidator("json", schema, (result) => {
    if (!result.success) throw toApiError(result.error);
  });

/** Validates the query string, like `jsonBody`. */
export const queryOf = <T extends z.ZodType>(schema: T) =>
  zValidator("query", schema, (result) => {
    if (!result.success) throw toApiError(result.error);
  });
