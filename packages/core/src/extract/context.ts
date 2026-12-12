import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode } from "domhandler";

/**
 * An HTML/XML element (or document root) used as an extraction context.
 * Never leaks into output: it is materialized to its collapsed text.
 */
export class HtmlNode {
  constructor(
    readonly $: CheerioAPI,
    readonly node: AnyNode,
    readonly baseUrl: string,
  ) {}

  text(): string {
    return collapseWhitespace(this.$(this.node).text());
  }
}

/** Marker for "omit this key from the parent object". */
export const OMIT: unique symbol = Symbol("scrapeloom.omit");

/**
 * The single definition of "missing" used for defaults, fallbacks,
 * pagination stop conditions, and `missing` handling:
 * `undefined`, `null`, `""`, `[]`, or an omitted value.
 * `false`, `0`, and `{}` are values.
 */
export function isMissing(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === OMIT ||
    value === "" ||
    (typeof value === "number" && Number.isNaN(value)) ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** JSONata-compatible truthiness (`$boolean` semantics). */
export function isTruthy(value: unknown): boolean {
  if (isMissing(value)) return false;
  if (value instanceof HtmlNode) return true;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (Array.isArray(value)) return value.some(isTruthy);
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** Converts context-only values (HTML nodes) into JSON output values, deeply. */
export function materialize(value: unknown): unknown {
  if (value instanceof HtmlNode) return value.text();
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      // Arrays are JSON output: missing items become null.
      const result = item === undefined || item === OMIT ? null : materialize(item);
      if (result !== item) changed = true;
      return result;
    });
    return changed ? items : value;
  }
  return value;
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Text of a value for string transforms. */
export function asText(value: unknown): string | undefined {
  if (value instanceof HtmlNode) return value.text();
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}
