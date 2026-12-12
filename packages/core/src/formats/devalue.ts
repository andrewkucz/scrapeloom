/**
 * Decoder for devalue's `stringify` / `unflatten` format (devalue 4–5), as used
 * by Nuxt 3's `<script id="__NUXT_DATA__">` and SvelteKit's data payloads.
 * https://github.com/sveltejs/devalue
 *
 * The payload is a JSON array of values; the first entry is the root and
 * numbers inside objects/arrays are indices into the array. Tagged arrays
 * (`["Date", "…"]`, `["Map", k, v, …]`) encode rich types. Unknown tags (custom
 * reducers such as Nuxt's `ShallowReactive`, `Ref`, `NuxtError`) are unwrapped
 * to their first argument — they are all reactivity/marker wrappers.
 */

import { setOwn } from "./safe.ts";

const UNDEFINED = -1;
const HOLE = -2;
const NAN = -3;
const POSITIVE_INFINITY = -4;
const NEGATIVE_INFINITY = -5;
const NEGATIVE_ZERO = -6;

/** Tags whose payload means "no value". */
const EMPTY_TAGS = new Set(["EmptyRef", "EmptyShallowRef"]);

export function decodeDevalue(parsed: unknown): unknown {
  if (typeof parsed === "number") return special(parsed);
  if (!Array.isArray(parsed) || parsed.length === 0)
    throw new SyntaxError("Invalid devalue payload");

  const values = parsed as unknown[];
  const hydrated = new Map<number, unknown>();

  const hydrate = (index: number): unknown => {
    if (index < 0) return special(index);
    if (hydrated.has(index)) return hydrated.get(index);
    if (index >= values.length) throw new SyntaxError(`Invalid devalue reference ${index}`);

    const value = values[index];
    if (!value || typeof value !== "object") {
      hydrated.set(index, value);
      return value;
    }

    if (Array.isArray(value)) {
      if (typeof value[0] === "string")
        return hydrateTagged(index, value as [string, ...unknown[]]);
      const array: unknown[] = [];
      hydrated.set(index, array);
      value.forEach((ref: number, i) => {
        if (ref !== HOLE) array[i] = hydrate(ref);
      });
      return array;
    }

    const object: Record<string, unknown> = {};
    hydrated.set(index, object);
    for (const [key, ref] of Object.entries(value as Record<string, number>))
      setOwn(object, key, hydrate(ref));
    return object;
  };

  const hydrateTagged = (index: number, [tag, ...args]: [string, ...unknown[]]): unknown => {
    const set = (result: unknown) => {
      hydrated.set(index, result);
      return result;
    };
    switch (tag) {
      case "Date":
        return set(new Date(args[0] as string));
      case "RegExp":
        return set(new RegExp(args[0] as string, args[1] as string | undefined));
      case "BigInt":
        return set(BigInt(args[0] as string));
      case "URL":
        return set(new URL(args[0] as string));
      case "URLSearchParams":
        return set(Object.fromEntries(new URLSearchParams(args[0] as string)));
      case "Object":
        return set(args[0]);
      case "Set": {
        const result: unknown[] = [];
        hydrated.set(index, result);
        for (const ref of args) result.push(hydrate(ref as number));
        return result;
      }
      case "Map":
      case "null": {
        const result: Record<string, unknown> = {};
        hydrated.set(index, result);
        for (let i = 0; i < args.length; i += 2) {
          const key = tag === "Map" ? hydrate(args[i] as number) : args[i];
          setOwn(result, String(key), hydrate(args[i + 1] as number));
        }
        return result;
      }
      default:
        if (EMPTY_TAGS.has(tag)) return set(undefined);
        // Custom reducer (e.g. Nuxt's Reactive/ShallowReactive/Ref/NuxtError): unwrap.
        return set(args.length > 0 ? hydrate(args[0] as number) : undefined);
    }
  };

  return hydrate(0);
}

function special(index: number): unknown {
  switch (index) {
    case UNDEFINED:
      return undefined;
    case NAN:
      return Number.NaN;
    case POSITIVE_INFINITY:
      return Number.POSITIVE_INFINITY;
    case NEGATIVE_INFINITY:
      return Number.NEGATIVE_INFINITY;
    case NEGATIVE_ZERO:
      return -0;
    default:
      throw new SyntaxError(`Invalid devalue special value ${index}`);
  }
}
