/**
 * Compares a run's output with a definition's `example`. Pure (no I/O), so
 * it is shared by `checkScraper()` (main entry) and `testScraper()`
 * (`@scrapeloom/core/testing`).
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

import type { FieldReport } from "../types/options.ts";

export type CompareMode = "shape" | "subset" | "exact";

/** One mismatch between the example and the output. */
export interface Difference {
  /** JSON Pointer into the output, e.g. `/items/0/price`. Empty for the root. */
  path: string;
  kind:
    | "missing"
    | "extra"
    | "type"
    | "value"
    | "empty"
    | "length"
    | "coverage"
    | "schema"
    | "error";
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

export function compareWithExample(
  example: unknown,
  actual: unknown,
  options: CompareOptions = {},
): Difference[] {
  const mode = options.mode ?? "shape";
  const ignore = (options.ignore ?? []).map(compilePattern);
  const differences: Difference[] = [];
  const add = (difference: Difference) => {
    if (!ignore.some((pattern) => pattern.test(difference.path))) differences.push(difference);
  };
  walk(example, actual, "", mode, add, ignore);
  return differences;
}

function walk(
  expected: unknown,
  actual: unknown,
  path: string,
  mode: CompareMode,
  add: (difference: Difference) => void,
  ignore: RegExp[],
): void {
  if (ignore.some((pattern) => pattern.test(path))) return;

  if (mode === "shape" && expected === null) return;
  if (isMissingValue(actual) && !isMissingValue(expected)) {
    add({
      path,
      kind: "missing",
      expected,
      actual,
      message: `${label(path)} is missing (expected ${preview(expected)})`,
    });
    return;
  }

  const expectedType = typeOf(expected);
  const actualType = typeOf(actual);
  if (expectedType !== actualType) {
    add({
      path,
      kind: "type",
      expected,
      actual,
      message: `${label(path)} is ${actualType} ${preview(actual)}, expected ${expectedType} ${preview(expected)}`,
    });
    return;
  }

  if (expectedType === "array") {
    const e = expected as unknown[];
    const a = actual as unknown[];
    if (mode === "exact" && e.length !== a.length) {
      add({
        path,
        kind: "length",
        expected: e.length,
        actual: a.length,
        message: `${label(path)} has ${a.length} items, expected ${e.length}`,
      });
    } else if (mode === "subset" && a.length < e.length) {
      add({
        path,
        kind: "length",
        expected: e.length,
        actual: a.length,
        message: `${label(path)} has ${a.length} items, expected at least ${e.length}`,
      });
    } else if (mode === "shape" && e.length > 0 && a.length === 0) {
      add({
        path,
        kind: "empty",
        expected: e.length,
        actual: 0,
        message: `${label(path)} is empty, expected items like ${preview(e[0])}`,
      });
    }
    const count = Math.min(e.length, a.length);
    for (let index = 0; index < count; index++)
      walk(e[index], a[index], `${path}/${index}`, mode, add, ignore);
    return;
  }

  if (expectedType === "object") {
    const e = expected as Record<string, unknown>;
    const a = actual as Record<string, unknown>;
    for (const key of Object.keys(e)) {
      const childPath = `${path}/${escape(key)}`;
      if (!Object.hasOwn(a, key)) {
        if (ignore.some((pattern) => pattern.test(childPath))) continue;
        add({
          path: childPath,
          kind: "missing",
          expected: e[key],
          message: `${label(childPath)} is missing from the output`,
        });
        continue;
      }
      walk(e[key], a[key], childPath, mode, add, ignore);
    }
    if (mode !== "subset") {
      for (const key of Object.keys(a)) {
        if (!Object.hasOwn(e, key)) {
          const childPath = `${path}/${escape(key)}`;
          add({
            path: childPath,
            kind: "extra",
            actual: a[key],
            message: `${label(childPath)} is in the output but not in the example`,
          });
        }
      }
    }
    return;
  }

  if (mode !== "shape" && !Object.is(expected, actual)) {
    add({
      path,
      kind: "value",
      expected,
      actual,
      message: `${label(path)} is ${preview(actual)}, expected ${preview(expected)}`,
    });
  }
}

/**
 * One `coverage` difference per field whose coverage is below `minCoverage`.
 * Fields that `missing: "omit"` removed every time are not counted.
 */
export function coverageDifferences(
  fields: readonly FieldReport[],
  minCoverage: number,
): Difference[] {
  const differences: Difference[] = [];
  for (const field of fields) {
    if (field.coverage < minCoverage && field.omitted < field.total) {
      differences.push({
        path: field.path,
        kind: "coverage",
        expected: minCoverage,
        actual: field.coverage,
        message: `Field ${field.path} was found in ${field.found}/${field.total} evaluations (coverage ${field.coverage} < ${minCoverage})`,
      });
    }
  }
  return differences;
}

/** Human-readable list of differences, one per line. */
export function formatDifferences(differences: readonly Difference[]): string {
  return differences.map((difference) => `  - ${difference.message}`).join("\n");
}

function isMissingValue(value: unknown): boolean {
  return value === undefined || value === null;
}

function typeOf(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function label(path: string): string {
  return path === "" ? "The output" : path;
}

function preview(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? "undefined";
  } catch {
    text = String(value);
  }
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

function escape(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

function compilePattern(pointer: string): RegExp {
  const source = pointer
    .split("/")
    .map((segment) => (segment === "*" ? "[^/]*" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  // A pattern also covers everything beneath it.
  return new RegExp(`^${source}(?:/.*)?$`);
}
