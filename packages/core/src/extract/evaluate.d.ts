import type { Extractor } from "../types/definition.ts";
import { type Scope } from "./scope.ts";
/**
 * Evaluates an extractor against a context value.
 *
 * Order of operations: `from` → `let` → kind selection → `all` →
 * `fields`/`extract` → `filter` → `transform` → `default`/`missing`.
 */
export declare function evaluate(
  extractor: Extractor,
  context: unknown,
  scope: Scope,
): Promise<unknown>;
export declare function finalize(extractor: Extractor, value: unknown, scope: Scope): unknown;
/** The extractor with its `default` and `missing` policy removed (missing → `null` / `[]`). */
export declare function withoutMissingPolicy(extractor: Extractor): Extractor;
export declare function extractorKind(extractor: Extractor): string;
/** Maps with bounded concurrency, preserving order. */
export declare function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]>;
