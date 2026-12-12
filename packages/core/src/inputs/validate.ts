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
import { Validator } from "@cfworker/json-schema";
import { type InputIssue, ScraperInputError } from "../errors/index.ts";
import type { JsonSchema } from "../types/json.ts";

export const INPUT_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

const validators = new WeakMap<object, Validator>();

function validatorFor(schema: JsonSchema | boolean): Validator {
  if (typeof schema === "boolean") return new Validator(schema, "2020-12", false);
  let validator = validators.get(schema);
  if (!validator) {
    validator = new Validator(schema as never, "2020-12", false);
    validators.set(schema, validator);
  }
  return validator;
}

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
  const result = validatorFor(schema).validate(withDefaults);
  if (result.valid) return withDefaults;

  const issues: InputIssue[] = result.errors.map((error) => ({
    instancePath: pointerFromLocation(error.instanceLocation),
    schemaPath: pointerFromLocation(error.keywordLocation),
    keyword: error.keyword,
    message: error.error,
  }));
  // Prefer leaf issues: drop container issues ("properties", "items", ...) that only aggregate others.
  const AGGREGATE = new Set([
    "properties",
    "items",
    "prefixItems",
    "allOf",
    "$ref",
    "additionalProperties",
    "unevaluatedProperties",
    "dependentSchemas",
  ]);
  const leaves = issues.filter((issue) => !AGGREGATE.has(issue.keyword));
  const reported = leaves.length > 0 ? leaves : issues;
  const summary = reported
    .slice(0, 5)
    .map((issue) => `${issue.instancePath || "/"}: ${issue.message}`)
    .join("; ");

  throw new ScraperInputError(`Invalid inputs for "${scraper}": ${summary}`, reported, { scraper });
}

function pointerFromLocation(location: string): string {
  return location.startsWith("#") ? location.slice(1) : location;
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
function withoutUndefined(value: unknown, depth = 0): unknown {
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
