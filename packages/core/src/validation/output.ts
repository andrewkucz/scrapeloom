/**
 * Validation of the extracted result against the definition's `output`
 * JSON Schema (draft 2020-12). Pure validation: `default` is an annotation
 * here and is never applied (use an extractor's `default` instead), and
 * values are never coerced or transformed.
 */
import { type OutputIssue, ScraperOutputValidationError } from "../errors/index.ts";
import { withoutUndefined } from "../inputs/validate.ts";
import type { JsonSchema } from "../types/json.ts";
import { type JsonSchemaIssue, jsonSchemaIssues, summarizeIssues } from "./json-schema.ts";

/** Throws {@link ScraperOutputValidationError} when `value` does not satisfy `schema`. */
export function validateDefinitionOutput(
  schema: JsonSchema,
  value: unknown,
  scraper: string,
): void {
  const issues = outputIssues(schema, value);
  if (issues.length === 0) return;
  throw new ScraperOutputValidationError(
    `Output of "${scraper}" does not match the definition's "output" schema: ${summarizeIssues(issues)}`,
    issues,
    value,
    { scraper, origin: "definition" },
  );
}

/** The issues of `value` against an `output` schema (empty when valid). */
export function outputIssues(
  schema: JsonSchema,
  value: unknown,
): (OutputIssue & JsonSchemaIssue)[] {
  let issues: JsonSchemaIssue[];
  try {
    issues = jsonSchemaIssues(schema, value);
  } catch {
    // The validator only accepts JSON values: validate what JSON serialization would produce
    // (`undefined` properties dropped, `undefined` array items as null).
    issues = jsonSchemaIssues(schema, withoutUndefined(value));
  }
  return issues.map((issue) => ({ ...issue, path: pathOf(issue.instancePath, value) }));
}

/** JSON Pointer → Standard Schema path, with numbers for array indexes. */
function pathOf(pointer: string, value: unknown): PropertyKey[] {
  if (pointer === "") return [];
  const path: PropertyKey[] = [];
  let current = value;
  for (const raw of pointer.slice(1).split("/")) {
    const token = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    const key = Array.isArray(current) && /^(0|[1-9]\d*)$/.test(token) ? Number(token) : token;
    path.push(key);
    current =
      current !== null && typeof current === "object"
        ? (current as Record<PropertyKey, unknown>)[key]
        : undefined;
  }
  return path;
}
