/**
 * Decoder for devalue's `stringify` / `unflatten` format (devalue 4–5), as used
 * by Nuxt 3's `<script id="__NUXT_DATA__">` and `_payload.json`, and
 * SvelteKit's `__data.json` data endpoint.
 * https://github.com/sveltejs/devalue
 *
 * The payload is a JSON array of values; the first entry is the root and
 * numbers inside objects/arrays are indices into the array. Tagged arrays
 * (`["Date", "…"]`, `["Map", k, v, …]`) encode rich types. Unknown tags (custom
 * reducers such as Nuxt's `ShallowReactive`, `Ref`, `NuxtError`) are unwrapped
 * to their first argument — they are all reactivity/marker wrappers.
 */

import { toPlainData } from "./plain.ts";
import { setOwn } from "./safe.ts";

const UNDEFINED = -1;
const HOLE = -2;
const NAN = -3;
const POSITIVE_INFINITY = -4;
const NEGATIVE_INFINITY = -5;
const NEGATIVE_ZERO = -6;

/** Tags whose payload means "no value". */
const EMPTY_TAGS = new Set(["EmptyRef", "EmptyShallowRef"]);

/** Custom revivers by tag, called with the hydrated first argument (as devalue's `unflatten`). */
export type DevalueRevivers = Record<string, (value: unknown) => unknown>;

export function decodeDevalue(parsed: unknown, revivers?: DevalueRevivers): unknown {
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
    if (revivers && Object.hasOwn(revivers, tag))
      return set(revivers[tag]!(args.length > 0 ? hydrate(args[0] as number) : undefined));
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

/**
 * Decodes a fetched devalue response into plain data:
 *
 * - a devalue array (Nuxt 3+ `_payload.json`, the same payload as
 *   `__NUXT_DATA__`), with Nuxt reactivity wrappers unwrapped;
 * - a SvelteKit `__data.json` envelope, `{ "type": "data", "nodes": [...] }`,
 *   including the newline-delimited `text/sveltekit-data` form whose later
 *   `{ "type": "chunk", "id", "data" | "error" }` lines settle streamed promises.
 *   The result is `{ nodes, data }`, as the `sveltekit` embedded kind produces.
 *
 * @throws SyntaxError when the body is neither; Error for a SvelteKit redirect
 *   or a failed `load`.
 */
export function parseDevalueBody(body: string): unknown {
  let lines: unknown[];
  try {
    lines = [JSON.parse(body)];
  } catch (error) {
    // SvelteKit streams one JSON value per line; anything else is malformed.
    const parts = body.split("\n").filter((line) => line.trim() !== "");
    if (parts.length < 2) throw error;
    lines = parts.map((line) => JSON.parse(line) as unknown);
  }
  const [first, ...rest] = lines;
  if (lines.length === 1 && (Array.isArray(first) || typeof first === "number"))
    return toPlainData(decodeDevalue(first));
  if (first && typeof first === "object" && !Array.isArray(first)) {
    const envelope = first as { type?: unknown };
    if (envelope.type === "data" || envelope.type === "redirect" || envelope.type === "error")
      return decodeSvelteKitData(envelope, rest);
  }
  throw new SyntaxError("Expected a devalue array or a SvelteKit data envelope");
}

interface SvelteKitChunk {
  type: "chunk";
  id: number;
  data?: unknown;
  error?: unknown;
}

function decodeSvelteKitData(envelope: { type?: unknown }, rest: unknown[]): unknown {
  if (envelope.type === "redirect") {
    const location = (envelope as { location?: unknown }).location;
    throw new Error(`SvelteKit data request redirected to ${String(location)}`);
  }
  if (envelope.type === "error") throw svelteKitError(envelope);
  const nodes = (envelope as { nodes?: unknown }).nodes;
  if (!Array.isArray(nodes)) throw new SyntaxError('SvelteKit data envelope has no "nodes" array');

  const chunks = new Map<number, SvelteKitChunk>();
  for (const line of rest) {
    const chunk = line as Partial<SvelteKitChunk> | null;
    if (chunk?.type !== "chunk" || typeof chunk.id !== "number")
      throw new SyntaxError("Invalid SvelteKit data chunk");
    chunks.set(chunk.id, chunk as SvelteKitChunk);
  }

  // SvelteKit's `Promise` reducer encodes each pending promise as its numeric
  // id; a later chunk line settles it. Unsettled promises become undefined.
  const settled = new Map<number, unknown>();
  const revivers: DevalueRevivers = {
    Promise: (id) => {
      if (typeof id !== "number") return undefined;
      if (settled.has(id)) return settled.get(id);
      settled.set(id, undefined); // A chunk never refers to its own promise.
      const chunk = chunks.get(id);
      let value: unknown;
      if (chunk?.error !== undefined) {
        const error = decodeDevalue(chunk.error, revivers);
        value =
          error && typeof error === "object" && !Array.isArray(error)
            ? { name: "Error", ...error }
            : { name: "Error", message: String(error) };
      } else if (chunk) value = decodeDevalue(chunk.data, revivers);
      settled.set(id, value);
      return value;
    },
  };

  const nodeData = nodes.map((node: unknown, index) => {
    const { type, data } = (node ?? {}) as { type?: unknown; data?: unknown };
    if (type === "error") throw svelteKitError(node as object, index);
    if (type !== "data") return null;
    return toPlainData(decodeDevalue(data, revivers)) ?? null;
  });
  return svelteKitPageData(nodeData);
}

function svelteKitError(envelope: object, node?: number): Error {
  const { error, status } = envelope as { error?: { message?: unknown }; status?: unknown };
  const message = typeof error?.message === "string" ? error.message : JSON.stringify(error);
  return new Error(
    `SvelteKit load failed${node === undefined ? "" : ` for node ${node}`}${typeof status === "number" ? ` (${status})` : ""}: ${message}`,
  );
}

/**
 * SvelteKit page data from each layout/page node's data (or `null`), in
 * layout → page order: `{ nodes, data }`, where `data` merges the nodes with
 * page data last, as SvelteKit's `$page.data` does.
 */
export function svelteKitPageData(nodes: unknown[]): {
  nodes: unknown[];
  data: Record<string, unknown>;
} {
  const merged: Record<string, unknown> = {};
  for (const data of nodes) {
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [key, value] of Object.entries(data)) setOwn(merged, key, value);
    }
  }
  return { nodes, data: merged };
}
