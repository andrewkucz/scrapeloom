/**
 * JSONata (https://docs.jsonata.org) evaluation with guard rails:
 * compiled expressions are cached, every evaluation has a time limit, a
 * stack-depth limit, and a sequence-length limit, and results are converted
 * to plain JSON data (JSONata sequences become ordinary arrays).
 */
import jsonata from "jsonata";
import { ScraperDefinitionError, ScraperExtractionError } from "../errors/index.ts";
import { toPlainData } from "../formats/plain.ts";
import { collapseWhitespace, HtmlNode, materialize } from "./context.ts";
import { toIsoDate } from "./dates.ts";
import { parseNumber } from "./numbers.ts";
import type { Scope } from "./scope.ts";
import { resolveUrl } from "./urls.ts";

const MAX_STACK = 500;
const MAX_SEQUENCE = 1_000_000;

const compiled = new Map<string, jsonata.Expression>();

/** Compiles (and caches) an expression. Throws `SyntaxError`-like JSONata errors. */
export function compileJsonata(expression: string, timeout: number): jsonata.Expression {
  const key = `${timeout}\u0000${expression}`;
  let expr = compiled.get(key);
  if (!expr) {
    expr = jsonata(expression, { timeout, stack: MAX_STACK, sequence: MAX_SEQUENCE });
    if (compiled.size > 2000) compiled.clear();
    compiled.set(key, expr);
  }
  return expr;
}

/** Validates JSONata syntax, returning an error message or `undefined`. */
export function checkJsonata(expression: string): string | undefined {
  try {
    jsonata(expression);
    return undefined;
  } catch (error) {
    return formatJsonataError(error);
  }
}

/**
 * Evaluates `expression` with `input` as `$`. Bindings: `$inputs`, `$url`,
 * `$response`, `$page`, `let` names, plus helper functions.
 */
export async function evaluateJsonata(
  expression: string,
  input: unknown,
  scope: Scope,
  extra: Record<string, unknown> = {},
): Promise<unknown> {
  if (input instanceof HtmlNode) {
    throw new ScraperExtractionError(
      `JSONata cannot be evaluated against an HTML element at ${scope.path}; select a value first (e.g. "css" with "value"/"attr") or use "from"`,
      "INVALID_CONTEXT",
      { scraper: scope.state.scraper, path: scope.path, extractor: "jsonata" },
    );
  }

  let expr: jsonata.Expression;
  try {
    expr = compileJsonata(expression, scope.state.limits.expressionTimeout);
  } catch (error) {
    throw new ScraperDefinitionError(
      `Invalid JSONata expression at ${scope.path}: ${formatJsonataError(error)}`,
      [{ pointer: "", message: formatJsonataError(error) }],
      { scraper: scope.state.scraper, path: scope.path, cause: error },
    );
  }

  try {
    const result = await expr.evaluate(materialize(input), {
      ...helperFunctions(scope),
      ...materializeBindings(scope.bindings),
      inputs: scope.state.inputs,
      url: scope.doc.url,
      response: scope.doc.response,
      page: scope.page,
      ...extra,
    });
    return toPlainData(result);
  } catch (error) {
    throw new ScraperExtractionError(
      `JSONata evaluation failed at ${scope.path}: ${formatJsonataError(error)}`,
      "EXPRESSION_FAILED",
      { scraper: scope.state.scraper, path: scope.path, extractor: "jsonata", cause: error },
    );
  }
}

function materializeBindings(bindings: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(bindings)) result[name] = materialize(value);
  return result;
}

function helperFunctions(scope: Scope): Record<string, unknown> {
  return {
    resolveUrl: (value: unknown, base?: unknown) =>
      typeof value === "string"
        ? resolveUrl(value, typeof base === "string" ? base : scope.doc.baseUrl)
        : undefined,
    parseNumber: (value: unknown, decimal?: unknown) =>
      parseNumber(value, decimal === "," || decimal === "." ? decimal : undefined),
    parseDate: (value: unknown, unit?: unknown) =>
      toIsoDate(value, unit === "s" || unit === "ms" ? unit : undefined),
    collapseWhitespace: (value: unknown) =>
      typeof value === "string" ? collapseWhitespace(value) : value,
  };
}

export function formatJsonataError(error: unknown): string {
  if (error && typeof error === "object") {
    const { message, code, position, token } = error as {
      message?: string;
      code?: string;
      position?: number;
      token?: string;
    };
    const parts = [message ?? "Unknown JSONata error"];
    if (code) parts.push(`code ${code}`);
    if (position !== undefined) parts.push(`position ${position}`);
    if (token !== undefined) parts.push(`token "${token}"`);
    return parts.join(", ");
  }
  return String(error);
}
