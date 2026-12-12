export interface JsonArrayCandidate {
  /** RFC 6901 pointer to the array, e.g. `/data/items`. */
  pointer: string;
  length: number;
  /** Keys seen in the first items (objects only). */
  keys: string[];
}
/** One-line description: `object (12 keys: id, name, ...)`, `array (20 items)`, `string "…"`. */
export declare function describe(value: unknown): string;
/** Arrays of objects (two or more items) inside a JSON value, largest first. */
export declare function findJsonArrays(value: unknown, limit?: number): JsonArrayCandidate[];
/**
 * Shortens a value for use as a definition `example`: arrays keep their
 * first three items, long strings are cut at 200 characters, and nesting
 * beyond eight levels is dropped.
 */
export declare function trimExample(value: unknown, depth?: number): unknown;
