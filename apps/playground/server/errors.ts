import {
  isScraperError,
  ScraperDefinitionError,
  ScraperFetchError,
  ScraperInputError,
} from "@scrapeloom/core";
import type { SerializedError } from "./types.ts";

/** Flattens any thrown value into JSON the client can render. */
export function serializeError(error: unknown): SerializedError {
  if (isScraperError(error)) {
    const out: SerializedError = { name: error.name, code: error.code, message: error.message };
    if (error.url !== undefined) out.url = error.url;
    if (error.path !== undefined) out.path = error.path;
    if (error instanceof ScraperDefinitionError) out.issues = [...error.issues];
    if (error instanceof ScraperInputError) {
      out.issues = error.issues.map((issue) => ({
        pointer: issue.instancePath,
        message: issue.message,
      }));
    }
    if (error instanceof ScraperFetchError) {
      if (error.status !== undefined) out.status = error.status;
      if (error.provider !== undefined) out.provider = error.provider;
      if (error.reason !== undefined) out.reason = error.reason;
    }
    return out;
  }
  if (error instanceof Error) {
    const timeout = error.name === "TimeoutError" || error.name === "AbortError";
    return {
      name: error.name,
      code: timeout ? "TIMEOUT" : "UNKNOWN",
      message: timeout ? "The playground stopped waiting after 60 seconds." : error.message,
    };
  }
  return { name: "Error", code: "UNKNOWN", message: String(error) };
}
