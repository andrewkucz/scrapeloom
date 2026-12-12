import { setOwn } from "./safe.ts";

/**
 * Converts rich JavaScript values into plain, JSON-friendly data that
 * JSONata and JSON Pointer can query predictably:
 *
 * - `Date` → ISO 8601 string, `BigInt` → decimal string, `URL`/`RegExp` → string
 * - `Map` → object (or `[key, value]` pairs for non-string keys), `Set` → array
 * - Typed arrays → number arrays, symbols → their description, functions → removed
 * - Shared references stay shared; cycles are broken with `null`.
 */
export function toPlainData(value: unknown): unknown {
  return convert(value, new Map(), new Set());
}

function convert(value: unknown, memo: Map<object, unknown>, active: Set<object>): unknown {
  switch (typeof value) {
    case "bigint":
      return value.toString();
    case "symbol":
      return value.description ?? value.toString();
    case "function":
      return undefined;
    case "object":
      break;
    default:
      return value;
  }
  if (value === null) return null;

  const object = value as object;
  if (active.has(object)) return null;
  if (memo.has(object)) return memo.get(object);

  if (object instanceof Date) return Number.isNaN(object.getTime()) ? null : object.toISOString();
  if (object instanceof URL || object instanceof RegExp) return object.toString();
  if (ArrayBuffer.isView(object)) return Array.from(object as unknown as ArrayLike<number>);

  active.add(object);
  let result: unknown;

  if (Array.isArray(object)) {
    const array: unknown[] = [];
    memo.set(object, array);
    for (const item of object) array.push(convert(item, memo, active));
    result = array;
  } else if (object instanceof Set) {
    const array: unknown[] = [];
    memo.set(object, array);
    for (const item of object) array.push(convert(item, memo, active));
    result = array;
  } else if (object instanceof Map) {
    const keys = [...object.keys()];
    if (keys.every((key) => typeof key === "string" || typeof key === "number")) {
      const record: Record<string, unknown> = {};
      memo.set(object, record);
      for (const [key, item] of object) setOwn(record, String(key), convert(item, memo, active));
      result = record;
    } else {
      const pairs: unknown[] = [];
      memo.set(object, pairs);
      for (const [key, item] of object)
        pairs.push([convert(key, memo, active), convert(item, memo, active)]);
      result = pairs;
    }
  } else if (object instanceof Error) {
    result = { name: object.name, message: object.message };
    memo.set(object, result);
  } else {
    const record: Record<string, unknown> = {};
    memo.set(object, record);
    for (const [key, item] of Object.entries(object)) {
      const converted = convert(item, memo, active);
      if (converted !== undefined) setOwn(record, key, converted);
    }
    result = record;
  }

  active.delete(object);
  return result;
}
