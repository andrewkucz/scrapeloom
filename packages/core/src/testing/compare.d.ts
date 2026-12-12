/**
 * Compares a run's output with a definition's `example`.
 *
 * - `shape` (default): the output has the example's structure — every
 *   example key is present (and not missing when the example has a value),
 *   no extra keys, scalar types match, and arrays the example shows as
 *   non-empty are non-empty. Values may differ. Array items are compared
 *   index by index up to the shorter length. `null` in the example accepts
 *   anything.
 * - `subset`: every value in the example is present and equal in the output;
 *   the output may have extra keys and longer arrays.
 * - `exact`: deep equality.
 */
export type CompareMode = "shape" | "subset" | "exact";
/** One mismatch between the example and the output. */
export interface Difference {
  /** JSON Pointer into the output, e.g. `/items/0/price`. Empty for the root. */
  path: string;
  kind: "missing" | "extra" | "type" | "value" | "empty" | "length" | "coverage" | "error";
  expected?: unknown;
  actual?: unknown;
  message: string;
}
export interface CompareOptions {
  mode?: CompareMode;
  /**
   * JSON Pointers to skip, with `*` matching any key or index:
   * `["/updatedAt", "/items/*\/price"]`.
   */
  ignore?: readonly string[];
}
export declare function compareWithExample(
  example: unknown,
  actual: unknown,
  options?: CompareOptions,
): Difference[];
/** Human-readable list of differences, one per line. */
export declare function formatDifferences(differences: readonly Difference[]): string;
