import type { StandardSchemaV1 } from "@standard-schema/spec";
import { ScraperOutputValidationError } from "../errors/index.ts";

/**
 * Validates `value` with any Standard Schema v1 validator (Zod, Valibot,
 * ArkType, Effect Schema, ...), awaiting async validators, and returns the
 * validator's output (including its transformations).
 */
export async function validateOutput<TSchema extends StandardSchemaV1>(
  schema: TSchema,
  value: unknown,
  scraper: string,
): Promise<StandardSchemaV1.InferOutput<TSchema>> {
  const standard = schema?.["~standard"];
  if (!standard || typeof standard.validate !== "function") {
    throw new TypeError(
      "options.schema must implement the Standard Schema v1 interface (`~standard.validate`)",
    );
  }

  let result = standard.validate(value);
  if (result instanceof Promise) result = await result;

  if (result.issues) {
    const summary = result.issues
      .slice(0, 5)
      .map((issue) => `${formatPath(issue.path) || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new ScraperOutputValidationError(
      `Output of "${scraper}" failed schema validation: ${summary}`,
      result.issues,
      value,
      { scraper },
    );
  }
  return result.value as StandardSchemaV1.InferOutput<TSchema>;
}

function formatPath(path: StandardSchemaV1.Issue["path"]): string {
  if (!path) return "";
  return path
    .map((segment) => (typeof segment === "object" && segment !== null ? segment.key : segment))
    .map((key) => (typeof key === "number" ? `[${key}]` : `.${String(key)}`))
    .join("")
    .replace(/^\./, "");
}
