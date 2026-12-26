import type { Payload, PayloadKind, PayloadLanguage } from "./types.ts";

/**
 * JSON.stringify that survives what decoded framework state can contain:
 * symbols, bigints, functions, `undefined` and circular references.
 */
export function toPrettyJson(value: unknown): string {
  const ancestors: unknown[] = [];
  const out = JSON.stringify(
    value,
    function (this: unknown, _key, v: unknown) {
      switch (typeof v) {
        case "symbol":
          return v.toString();
        case "bigint":
          return `${v}n`;
        case "function":
          return `[Function ${v.name || "anonymous"}]`;
        case "object":
          if (v === null) return v;
          // `this` is the object holding the current key; trim the stack back to it.
          while (ancestors.length > 0 && ancestors.at(-1) !== this) ancestors.pop();
          if (ancestors.includes(v)) return "[Circular]";
          ancestors.push(v);
          return v;
        default:
          return v;
      }
    },
    2,
  );
  return out ?? String(value);
}

/** A one-line description of a value: `@type: Product`, `Array(12)`, `{ a, b, … }`. */
export function describe(value: unknown): string {
  if (Array.isArray(value)) return `Array(${value.length})`;
  if (typeof value === "string") return `string (${value.length} chars)`;
  if (value === null || typeof value !== "object") return String(value);
  const obj = value as Record<string, unknown>;
  const type = obj["@type"];
  if (typeof type === "string" || Array.isArray(type)) {
    return `@type: ${Array.isArray(type) ? type.join(", ") : type}`;
  }
  if (Array.isArray(obj["@graph"])) return `@graph (${obj["@graph"].length} items)`;
  const keys = Object.keys(obj);
  if (keys.length === 0) return "{}";
  const shown = keys.slice(0, 4).join(", ");
  return keys.length > 4 ? `{ ${shown}, … }` : `{ ${shown} }`;
}

function countLines(text: string): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

export function makePayload(
  kind: PayloadKind,
  index: number,
  label: string,
  detail: string,
  text: string,
  language: PayloadLanguage = "json",
): Payload {
  return { id: `${kind}-${index}`, kind, label, detail, language, text, lines: countLines(text) };
}

/** Picks an editor language for a response body, pretty-printing JSON. */
export function formatBody(
  body: string,
  contentType: string | null,
): { text: string; language: PayloadLanguage } {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (type.includes("json") || /^\s*[[{]/.test(body)) {
    try {
      return { text: JSON.stringify(JSON.parse(body), null, 2), language: "json" };
    } catch {
      // Not JSON after all (NDJSON, JSONP, ...): show it as is.
    }
  }
  if (type.includes("html")) return { text: body, language: "html" };
  if (type.includes("xml") || /^\s*<\?xml/.test(body)) return { text: body, language: "xml" };
  return { text: body, language: "text" };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Keeps examples small: long arrays and strings are cut. */
export function trimExample(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.slice(0, 3).map((item) => trimExample(item, depth + 1));
  if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (!isObject(value)) return value ?? null;
  if (depth > 6) return "…";
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 40)
      .map(([key, item]) => [key, trimExample(item, depth + 1)]),
  );
}
