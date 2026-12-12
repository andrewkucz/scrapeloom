/**
 * Shared JSON Schema (draft 2020-12) support for the definition's `inputs`
 * and `output` schemas, on top of @cfworker/json-schema (an interpreter: no
 * code generation, so it also runs under strict CSP and in edge runtimes).
 */
import { type OutputUnit, Validator } from "@cfworker/json-schema";
import type { JsonSchema } from "../types/json.ts";

/** The only JSON Schema dialect used inside definitions. */
export const JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

/** One JSON Schema failure, located with JSON Pointers. */
export interface JsonSchemaIssue {
  /** JSON Pointer into the validated value. Empty for the root. */
  instancePath: string;
  /** JSON Pointer into the schema that produced the failure. */
  schemaPath: string;
  /** The JSON Schema keyword that failed (`type`, `required`, `minimum`, ...). */
  keyword: string;
  message: string;
}

const validators = new WeakMap<object, Validator>();

/** A validator for `schema`, cached per schema object. */
export function validatorFor(schema: JsonSchema | boolean): Validator {
  if (typeof schema === "boolean") return new Validator(schema, "2020-12", false);
  let validator = validators.get(schema);
  if (!validator) {
    validator = new Validator(schema as never, "2020-12", false);
    validators.set(schema, validator);
  }
  return validator;
}

/** Keywords that only aggregate the failures of their subschemas. */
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

/**
 * Validates `value` against `schema` and returns its issues (empty when valid),
 * preferring leaf issues over the aggregate ones (`properties`, `items`, ...).
 */
export function jsonSchemaIssues(schema: JsonSchema | boolean, value: unknown): JsonSchemaIssue[] {
  const result = validatorFor(schema).validate(value);
  if (result.valid) return [];
  const issues = result.errors.map(toIssue);
  const leaves = issues.filter((issue) => !AGGREGATE.has(issue.keyword));
  return leaves.length > 0 ? leaves : issues;
}

/** `"/a: message; /b: message"` for the first five issues. */
export function summarizeIssues(issues: readonly JsonSchemaIssue[]): string {
  return issues
    .slice(0, 5)
    .map((issue) => `${issue.instancePath || "/"}: ${issue.message}`)
    .join("; ");
}

function toIssue(error: OutputUnit): JsonSchemaIssue {
  return {
    instancePath: pointerFromLocation(error.instanceLocation),
    schemaPath: pointerFromLocation(error.keywordLocation),
    keyword: error.keyword,
    message: error.error,
  };
}

function pointerFromLocation(location: string): string {
  return location.startsWith("#") ? location.slice(1) : location;
}

// ---------------------------------------------------------------------------
// Structural checks
// ---------------------------------------------------------------------------

const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const SCHEMA_KEYWORDS = [
  "items",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
];
const SCHEMA_ARRAY_KEYWORDS = ["prefixItems", "allOf", "anyOf", "oneOf"];
const SCHEMA_MAP_KEYWORDS = ["properties", "patternProperties", "$defs", "dependentSchemas"];
const COUNT_KEYWORDS = [
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
  "minContains",
  "maxContains",
];
const NUMBER_KEYWORDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"];
const STRING_KEYWORDS = ["$id", "$anchor", "$comment", "title", "description", "format"];
const BOOLEAN_KEYWORDS = ["uniqueItems", "readOnly", "writeOnly", "deprecated"];

/**
 * Checks that `schema` is a structurally valid draft 2020-12 schema that the
 * validator can run: keyword values of the right types, known `type` names,
 * compilable regular expressions, and `$ref`s that resolve within the schema
 * (remote references are never fetched). Unknown keywords are annotations and
 * are allowed. Reports each problem with a JSON Pointer relative to `pointer`.
 */
export function checkJsonSchema(
  schema: unknown,
  pointer: string,
  issue: (pointer: string, message: string) => void,
): void {
  let count = 0;
  const report = (at: string, text: string) => {
    count++;
    issue(at, text);
  };
  if (isObject(schema) && schema.$schema !== undefined && schema.$schema !== JSON_SCHEMA_DIALECT) {
    report(
      `${pointer}/$schema`,
      `Only JSON Schema draft 2020-12 is supported ("$schema": "${JSON_SCHEMA_DIALECT}")`,
    );
  }
  walk(schema, pointer, report, 0);
  if (count > 0) return;

  // Structure is sound: build the validator, then make sure every $ref resolves.
  let validator: Validator;
  try {
    validator = validatorFor(schema as JsonSchema | boolean);
  } catch (error) {
    report(
      pointer,
      `Invalid JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  // The validator's URI → subschema table (private in its typings).
  const lookup = (validator as unknown as { lookup: Record<string, unknown> }).lookup;
  for (const { ref, at } of collectRefs(schema, pointer)) {
    if (ref.uri === undefined || lookup[ref.uri] === undefined) {
      report(
        `${at}/$ref`,
        `Unresolved "$ref" ${JSON.stringify(ref.value)}: references must point inside the schema (remote schemas are not fetched)`,
      );
    }
  }
}

function walk(
  schema: unknown,
  pointer: string,
  issue: (pointer: string, message: string) => void,
  depth: number,
): void {
  if (typeof schema === "boolean") return;
  if (!isObject(schema)) {
    issue(pointer, "A JSON Schema must be an object or a boolean");
    return;
  }
  if (depth > 200) {
    issue(pointer, "The JSON Schema is nested too deeply");
    return;
  }
  const at = (key: string) => `${pointer}/${escape(key)}`;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (
      types.length === 0 ||
      types.some((type) => typeof type !== "string" || !TYPES.has(type)) ||
      new Set(types).size !== types.length
    ) {
      issue(at("type"), `"type" must be one of ${[...TYPES].join(", ")}, or an array of them`);
    }
  }
  for (const key of SCHEMA_KEYWORDS) {
    if (schema[key] === undefined) continue;
    if (key === "items" && Array.isArray(schema.items)) {
      issue(at(key), '"items" must be a schema; use "prefixItems" for tuples (draft 2020-12)');
    } else walk(schema[key], at(key), issue, depth + 1);
  }
  for (const key of SCHEMA_ARRAY_KEYWORDS) {
    const value = schema[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length === 0) {
      issue(at(key), `"${key}" must be a non-empty array of schemas`);
      continue;
    }
    value.forEach((item, index) => walk(item, `${at(key)}/${index}`, issue, depth + 1));
  }
  for (const key of SCHEMA_MAP_KEYWORDS) {
    const value = schema[key];
    if (value === undefined) continue;
    if (!isObject(value)) {
      issue(at(key), `"${key}" must be an object of schemas`);
      continue;
    }
    for (const [name, item] of Object.entries(value)) {
      if (key === "patternProperties") checkRegExp(name, `${at(key)}/${escape(name)}`, issue);
      walk(item, `${at(key)}/${escape(name)}`, issue, depth + 1);
    }
  }
  if (schema.definitions !== undefined)
    issue(at("definitions"), 'Use "$defs" instead of "definitions" (draft 2020-12)');
  for (const key of COUNT_KEYWORDS) {
    const value = schema[key];
    if (value !== undefined && (!Number.isInteger(value) || (value as number) < 0))
      issue(at(key), `"${key}" must be a non-negative integer`);
  }
  for (const key of NUMBER_KEYWORDS) {
    const value = schema[key];
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value)))
      issue(at(key), `"${key}" must be a number`);
  }
  if (
    schema.multipleOf !== undefined &&
    (typeof schema.multipleOf !== "number" ||
      !Number.isFinite(schema.multipleOf) ||
      schema.multipleOf <= 0)
  )
    issue(at("multipleOf"), '"multipleOf" must be a number greater than 0');
  for (const key of STRING_KEYWORDS) {
    if (schema[key] !== undefined && typeof schema[key] !== "string")
      issue(at(key), `"${key}" must be a string`);
  }
  for (const key of BOOLEAN_KEYWORDS) {
    if (schema[key] !== undefined && typeof schema[key] !== "boolean")
      issue(at(key), `"${key}" must be a boolean`);
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string") issue(at("pattern"), '"pattern" must be a string');
    else checkRegExp(schema.pattern, at("pattern"), issue);
  }
  if (schema.required !== undefined && !isUniqueStrings(schema.required))
    issue(at("required"), '"required" must be an array of unique property names');
  if (schema.enum !== undefined && !Array.isArray(schema.enum))
    issue(at("enum"), '"enum" must be an array');
  if (schema.examples !== undefined && !Array.isArray(schema.examples))
    issue(at("examples"), '"examples" must be an array');
  if (schema.dependentRequired !== undefined) {
    if (!isObject(schema.dependentRequired))
      issue(at("dependentRequired"), '"dependentRequired" must be an object of property lists');
    else
      for (const [name, list] of Object.entries(schema.dependentRequired)) {
        if (!isUniqueStrings(list))
          issue(
            `${at("dependentRequired")}/${escape(name)}`,
            "Must be an array of unique property names",
          );
      }
  }
  if (schema.$ref !== undefined && typeof schema.$ref !== "string")
    issue(at("$ref"), '"$ref" must be a URI reference string');
}

/** Every `$ref` in the schema with its resolved absolute URI (set by the validator). */
function collectRefs(
  schema: unknown,
  pointer: string,
  found: { ref: { value: string; uri: string | undefined }; at: string }[] = [],
  depth = 0,
): { ref: { value: string; uri: string | undefined }; at: string }[] {
  if (depth > 200 || !isObject(schema)) return found;
  if (typeof schema.$ref === "string") {
    const uri = (schema as { __absolute_ref__?: string }).__absolute_ref__;
    found.push({ ref: { value: schema.$ref, uri }, at: pointer });
  }
  for (const [key, value] of Object.entries(schema)) {
    if (key === "enum" || key === "const" || key === "default" || key === "examples") continue;
    if (Array.isArray(value))
      value.forEach((item, index) =>
        collectRefs(item, `${pointer}/${escape(key)}/${index}`, found, depth + 1),
      );
    else if (isObject(value)) collectRefs(value, `${pointer}/${escape(key)}`, found, depth + 1);
  }
  return found;
}

function checkRegExp(
  source: string,
  pointer: string,
  issue: (pointer: string, message: string) => void,
): void {
  try {
    new RegExp(source, "u");
  } catch (error) {
    issue(
      pointer,
      `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isUniqueStrings(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string") &&
    new Set(value).size === value.length
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escape(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}
