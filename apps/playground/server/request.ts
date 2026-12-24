/**
 * The request the user describes in the Inspect options (method, body,
 * content type), turned into ScrapeLoom's declarative request settings.
 */
import type { RequestBody, RequestDefinition } from "@scrapeloom/core";
import type { RequestSpec } from "./types.ts";

/** Methods sent without a body. */
const BODYLESS = new Set(["GET", "HEAD"]);

export function methodOf(spec: RequestSpec | undefined): string {
  return (spec?.method ?? "GET").toUpperCase();
}

export function hasBody(spec: RequestSpec | undefined): spec is RequestSpec & { body: string } {
  return !BODYLESS.has(methodOf(spec)) && typeof spec?.body === "string" && spec.body !== "";
}

/**
 * A raw body as a definition body: JSON and form bodies become structured
 * (`json` / `form`), anything else a `text` body with its content type.
 */
export function toRequestBody(body: string, contentType: string | undefined): RequestBody {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "" || type.includes("json")) {
    try {
      return { type: "json", value: JSON.parse(body) };
    } catch {
      if (type.includes("json")) return { type: "text", value: body, contentType: contentType! };
    }
  }
  if (type === "application/x-www-form-urlencoded") {
    // Some clients (Algolia, ...) send JSON as a "simple" form request to skip CORS
    // preflight: keep those bytes and that content type as they are.
    if (/^\s*[[{]/.test(body)) return { type: "text", value: body, contentType: contentType! };
    const value: Record<string, string | string[]> = {};
    for (const [key, item] of new URLSearchParams(body)) {
      const existing = value[key];
      value[key] =
        existing === undefined
          ? item
          : [...(Array.isArray(existing) ? existing : [existing]), item];
    }
    return { type: "form", value };
  }
  return { type: "text", value: body, ...(contentType ? { contentType } : {}) };
}

/** The method and body as `request` settings (`undefined` for a plain GET). */
export function requestSettings(
  spec: RequestSpec | undefined,
): Pick<RequestDefinition, "method" | "body"> | undefined {
  const method = methodOf(spec);
  if (method === "GET") return undefined;
  return {
    method,
    ...(hasBody(spec) ? { body: toRequestBody(spec.body, spec.contentType) } : {}),
  };
}
