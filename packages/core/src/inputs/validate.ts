/**
 * Input validation with JSON Schema draft 2020-12 via @cfworker/json-schema
 * (an interpreter: no code generation, so it also runs under strict CSP and
 * in edge runtimes).
 *
 * Default values: before validation, `default` values from `properties` are
 * applied to missing keys of objects — recursively into nested `properties`
 * and `items` — without following `$ref` or combinators (`allOf`, `anyOf`,
 * `oneOf`, `if`/`then`). Inputs are never coerced: `"1"` is not a number.
 */
import { type InputIssue, ScraperInputError } from "../errors/index.ts";
import type { JsonSchema } from "../types/json.ts";
import {
  JSON_SCHEMA_DIALECT,
  jsonSchemaIssues,
  summarizeIssues,
} from "../validation/json-schema.ts";

export const INPUT_SCHEMA_DIALECT = JSON_SCHEMA_DIALECT;

/** Applies schema defaults (see module docs), then validates. Returns the inputs to use. */
export function validateInputs(
  schema: JsonSchema | boolean | undefined,
  inputs: Record<string, unknown> | undefined,
  scraper: string,
): Record<string, unknown> {
  const provided = inputs ?? {};
  if (typeof provided !== "object" || provided === null || Array.isArray(provided)) {
    throw new ScraperInputError(
      `Inputs for "${scraper}" must be an object`,
      [{ instancePath: "", schemaPath: "", keyword: "type", message: "Inputs must be an object" }],
      { scraper },
    );
  }
  // JSON semantics: `{ token: undefined }` (an unset environment variable) means "absent".
  const cleaned = withoutUndefined(provided) as Record<string, unknown>;
  if (schema === undefined) return cleaned;

  const withDefaults =
    typeof schema === "object"
      ? (applyDefaults(schema, structuredClone(cleaned)) as Record<string, unknown>)
      : cleaned;
  const reported: InputIssue[] = jsonSchemaIssues(schema, withDefaults);
  if (reported.length === 0) return withDefaults;
  throw new ScraperInputError(
    `Invalid inputs for "${scraper}": ${summarizeIssues(reported)}`,
    reported,
    { scraper },
  );
}

function applyDefaults(schema: JsonSchema, value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = schema.items;
    if (items && typeof items === "object") return value.map((item) => applyDefaults(items, item));
    return value;
  }
  if (!value || typeof value !== "object" || !schema.properties) return value;
  const object = value as Record<string, unknown>;
  for (const [key, property] of Object.entries(schema.properties)) {
    if (!property || typeof property !== "object") continue;
    if (object[key] === undefined && property.default !== undefined) {
      object[key] = structuredClone(property.default);
    }
    if (object[key] !== undefined) object[key] = applyDefaults(property, object[key]);
  }
  return object;
}

/** Drops `undefined` object properties and turns `undefined` array items into `null`, recursively. */
export function withoutUndefined(value: unknown, depth = 0): unknown {
  if (depth > 100 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.map((item) => (item === undefined ? null : withoutUndefined(item, depth + 1)));
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    Object.defineProperty(result, key, {
      value: withoutUndefined(item, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}
