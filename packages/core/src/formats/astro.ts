/**
 * Decoder for Astro island props (`<astro-island props="…">`).
 *
 * Astro serializes every prop as a `[type, value]` tuple
 * (https://github.com/withastro/astro/blob/main/packages/astro/src/runtime/server/serialize.ts):
 * 0 value (objects recurse), 1 JSON array (items recurse), 2 RegExp, 3 Date,
 * 4 Map, 5 Set, 6 BigInt, 7 URL, 8–10 typed arrays, 11 ±Infinity.
 */
import { setOwn } from "./safe.ts";

export function decodeAstroProps(serialized: unknown): Record<string, unknown> {
  if (!serialized || typeof serialized !== "object" || Array.isArray(serialized)) {
    throw new SyntaxError("Astro island props must be an object");
  }
  return decodeObject(serialized as Record<string, unknown>);
}

function decodeObject(object: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(object)) setOwn(result, key, decodeValue(value));
  return result;
}

function decodeValue(value: unknown): unknown {
  if (!Array.isArray(value) || value.length < 2 || typeof value[0] !== "number") return value;
  const [type, payload] = value as [number, unknown];
  switch (type) {
    case 0:
      return payload && typeof payload === "object" && !Array.isArray(payload)
        ? decodeObject(payload as Record<string, unknown>)
        : payload;
    case 1:
      return Array.isArray(payload) ? payload.map(decodeValue) : payload;
    case 2:
      return String(payload);
    case 3: {
      // An invalid date must not discard the whole island.
      const date = new Date(payload as string);
      return Number.isNaN(date.getTime()) ? payload : date.toISOString();
    }
    case 4: {
      const entries = parseNested(payload) as [unknown, unknown][];
      return Object.fromEntries(entries.map(([k, v]) => [String(k), v]));
    }
    case 5:
      return (parseNested(payload) as unknown[]).map(decodeValue);
    case 6:
      return String(payload);
    case 7:
      return String(payload);
    case 8:
    case 9:
    case 10:
      return Array.isArray(payload) ? payload : [];
    case 11:
      return Number(payload) * Number.POSITIVE_INFINITY;
    default:
      return payload;
  }
}

function parseNested(payload: unknown): unknown[] {
  const parsed = typeof payload === "string" ? (JSON.parse(payload) as unknown) : payload;
  return Array.isArray(parsed) ? parsed.map(decodeValue) : [];
}
