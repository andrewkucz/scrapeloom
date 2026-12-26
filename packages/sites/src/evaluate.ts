/**
 * The two evaluators capabilities use: JSON Schema (draft 2020-12, via @cfworker/json-schema,
 * an interpreter that runs anywhere) for inputs and outputs, and JSONata for mappings.
 */
import { type OutputUnit, Validator } from "@cfworker/json-schema";
import jsonata from "jsonata";

/** One problem, at a dotted path into the value (`items.0.price`; empty for the root). */
export type Issue = { path: string; message: string };

const validators = new WeakMap<object, Validator>();

/** Keywords that only collect the failures of their subschemas. */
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

const dotted = (location: string) =>
  location
    .replace(/^#/, "")
    .split("/")
    .filter(Boolean)
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");

/** Validates `value` against a JSON Schema; returns its issues (empty when valid). */
export function schemaIssues(schema: Record<string, unknown>, value: unknown): Issue[] {
  let validator = validators.get(schema);
  if (!validator) {
    validator = new Validator(schema as never, "2020-12", false);
    validators.set(schema, validator);
  }
  const result = validator.validate(value);
  if (result.valid) return [];
  const leaves = result.errors.filter((e: OutputUnit) => !AGGREGATE.has(e.keyword));
  return (leaves.length ? leaves : result.errors).map((e: OutputUnit) => ({
    path: dotted(e.instanceLocation),
    message: e.error,
  }));
}

/** `"path message; path message"` for the first few issues. */
export function describeIssues(issues: readonly Issue[], root = "value", max = 5): string {
  return issues
    .slice(0, max)
    .map((i) => `${i.path || root} ${i.message}`)
    .join("; ");
}

export class MappingError extends Error {
  constructor(
    message: string,
    /** The character position in the expression, for parse errors. */
    readonly position?: number,
  ) {
    super(message);
    this.name = "MappingError";
  }
}

type JsonataError = { message?: string; position?: number; code?: string };

/** Limits every mapping runs under (see `evaluateMapping`). */
export const MAPPING_LIMITS = {
  /** Wall-clock time, checked at every step of the evaluation. */
  timeoutMs: 2_000,
  /** Nesting depth of evaluation steps (deep recursion). */
  depth: 2_000,
  /** The longest sequence (array) a mapping may build. */
  sequence: 1_000_000,
} as const;

const LIMIT_MESSAGES: Record<string, (value: unknown) => string> = {
  D1011: () => "The mapping nests too deeply (runaway recursion?)",
  D1012: (ms) => `The mapping took too long (over ${String(ms)} ms)`,
  D2014: () => "The mapping builds a range that is too large",
  D2015: () => "The mapping builds a sequence that is too long",
};

const toMappingError = (e: unknown) => {
  if (e instanceof MappingError) return e;
  const err = e as JsonataError & { value?: unknown };
  const limit = err.code ? LIMIT_MESSAGES[err.code] : undefined;
  if (limit) return new MappingError(limit(err.value));
  if (e instanceof RangeError) return new MappingError("The mapping nests too deeply");
  return new MappingError(err.message ?? String(e), err.position);
};

/** Compiles a JSONata expression; throws a `MappingError` when it doesn't parse. */
export function compileMapping(expr: string): jsonata.Expression {
  try {
    return jsonata(expr);
  } catch (e) {
    throw toMappingError(e);
  }
}

/**
 * Evaluates a JSONata expression against `input`. The result is plain JSON: JSONata sequences
 * become arrays and `undefined` becomes `null`.
 *
 * JSONata evaluates in microtasks, so a timer can't interrupt it. Instead its own guardrails
 * check the clock and the depth at every evaluation step and throw: a mapping that runs longer
 * than `timeoutMs` (2 s), nests deeper than `MAPPING_LIMITS.depth` or builds a sequence longer
 * than `MAPPING_LIMITS.sequence` fails with a `MappingError`. (A single built-in call, such as
 * sorting a huge array, runs to its end; inputs are size-capped for that reason.)
 */
export async function evaluateMapping(
  expr: string,
  input: unknown,
  opts: { timeoutMs?: number } = {},
): Promise<unknown> {
  let compiled: jsonata.Expression;
  try {
    compiled = jsonata(expr, {
      timeout: Math.max(1, opts.timeoutMs ?? MAPPING_LIMITS.timeoutMs),
      stack: MAPPING_LIMITS.depth,
      sequence: MAPPING_LIMITS.sequence,
    });
  } catch (e) {
    throw toMappingError(e);
  }
  try {
    const result = await compiled.evaluate(input);
    return result === undefined ? null : (JSON.parse(JSON.stringify(result)) as unknown);
  } catch (e) {
    throw toMappingError(e);
  }
}
