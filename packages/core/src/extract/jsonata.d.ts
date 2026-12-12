/**
 * JSONata (https://docs.jsonata.org) evaluation with guard rails:
 * compiled expressions are cached, every evaluation has a time limit, a
 * stack-depth limit, and a sequence-length limit, and results are converted
 * to plain JSON data (JSONata sequences become ordinary arrays).
 */
import jsonata from "jsonata";
import type { Scope } from "./scope.ts";
/** Compiles (and caches) an expression. Throws `SyntaxError`-like JSONata errors. */
export declare function compileJsonata(expression: string, timeout: number): jsonata.Expression;
/** Validates JSONata syntax, returning an error message or `undefined`. */
export declare function checkJsonata(expression: string): string | undefined;
/**
 * Evaluates `expression` with `input` as `$`. Bindings: `$inputs`, `$url`,
 * `$response`, `$page`, `let` names, plus helper functions.
 */
export declare function evaluateJsonata(
  expression: string,
  input: unknown,
  scope: Scope,
  extra?: Record<string, unknown>,
): Promise<unknown>;
export declare function formatJsonataError(error: unknown): string;
