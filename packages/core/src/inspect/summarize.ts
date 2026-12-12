/** Compact descriptions of JSON values and example trimming for `inspect()`. */
import { setOwn } from "../formats/safe.ts";

export interface JsonArrayCandidate {
  /** RFC 6901 pointer to the array, e.g. `/data/items`. */
  pointer: string;
  length: number;
  /** Keys seen in the first items (objects only). */
  keys: string[];
}

/** One-line description: `object (12 keys: id, name, ...)`, `array (20 items)`, `string "…"`. */
export function describe(value: unknown): string {
  if (Array.isArray(value)) return `array (${value.length} item${value.length === 1 ? "" : "s"})`;
  if (value === null) return "null";
  if (typeof value === "object") {
    const keys = Object.keys(value);
    const shown = keys.slice(0, 8).join(", ");
    return `object (${keys.length} key${keys.length === 1 ? "" : "s"}${keys.length ? `: ${shown}${keys.length > 8 ? ", …" : ""}` : ""})`;
  }
  if (typeof value === "string")
    return `string ${JSON.stringify(value.length > 60 ? `${value.slice(0, 59)}…` : value)}`;
  return `${typeof value} ${JSON.stringify(value) ?? String(value as undefined)}`;
}

/** Arrays of objects (two or more items) inside a JSON value, largest first. */
export function findJsonArrays(value: unknown, limit = 10): JsonArrayCandidate[] {
  const found: JsonArrayCandidate[] = [];
  const visit = (node: unknown, pointer: string, depth: number) => {
    if (depth > 8 || found.length > 200) return;
    if (Array.isArray(node)) {
      const objects = node.filter(
        (item) => item && typeof item === "object" && !Array.isArray(item),
      );
      if (node.length >= 2 && objects.length >= node.length / 2) {
        const keys = new Set<string>();
        for (const item of objects.slice(0, 5))
          for (const key of Object.keys(item as object)) keys.add(key);
        found.push({ pointer, length: node.length, keys: [...keys].slice(0, 15) });
      }
      node.slice(0, 3).forEach((item, index) => visit(item, `${pointer}/${index}`, depth + 1));
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, item] of Object.entries(node)) {
        visit(item, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, depth + 1);
      }
    }
  };
  visit(value, "", 0);
  // Prefer large arrays near the top that are not inside another array's items.
  return found
    .filter((candidate) => !/\/\d+(?:\/|$)/.test(candidate.pointer))
    .sort((a, b) => b.length * (b.keys.length + 1) - a.length * (a.keys.length + 1))
    .slice(0, limit);
}

/**
 * Shortens a value for use as a definition `example`: arrays keep their
 * first three items, long strings are cut at 200 characters, and nesting
 * beyond eight levels is dropped.
 */
export function trimExample(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (Array.isArray(value)) return value.slice(0, 3).map((item) => trimExample(item, depth + 1));
  if (typeof value === "string") return value.length > 200 ? `${value.slice(0, 199)}…` : value;
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, 40))
      setOwn(result, key, trimExample(item, depth + 1));
    return result;
  }
  return value === undefined ? null : value;
}
