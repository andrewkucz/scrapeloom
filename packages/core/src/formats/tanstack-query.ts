/**
 * TanStack Query (React/Vue/Svelte/Solid Query v4–v5) dehydrated state →
 * a list of queries, for the `dehydratedQueries` transform, and detection
 * of dehydrated states inside embedded data for `inspect()`.
 *
 * `dehydrate(queryClient)` produces
 * `{ mutations: [...], queries: [{ queryKey, queryHash, state: { data,
 * dataUpdatedAt, error, status, fetchStatus, ... }, promise?, dehydratedAt? }] }`.
 * The format is TanStack Query's own (unspecified); tRPC passes the same
 * shape as `trpcState`, often serialized with superjson as `{ json, meta }`.
 */
import { setOwn } from "./safe.ts";

type JsonObject = Record<string, unknown>;

/** One query of a dehydrated state, as the `dehydratedQueries` transform outputs it. */
export interface DehydratedQuery {
  /** The query key, as written by the application (an array). */
  key: unknown;
  /** The key's stable JSON hash (`queryHash`), e.g. `["product","123"]`. */
  hash: string;
  /** `"success"`, `"error"`, or `"pending"` (v4's `"loading"` is reported as `"pending"`). */
  status: string;
  /** The query's data, or `null` when it has none. superjson `{ json, meta }` wrappers are unwrapped. */
  data: unknown;
  /** The query's (serialized) error, or `null`. */
  error: unknown;
  /** When the data was fetched (`dataUpdatedAt`) as ISO 8601, or `null`. */
  updatedAt: string | null;
}

/** Members that commonly hold a dehydrated state: Next.js page props, tRPC, `<HydrationBoundary>` props. */
const STATE_MEMBERS = ["dehydratedState", "trpcState", "state"] as const;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * superjson's `serialize()` output: `{ json }` or `{ json, meta }` and nothing
 * else (`meta` holds type annotations such as `{ values: { createdAt: ["Date"] } }`).
 */
function isSuperjson(value: unknown): value is { json: unknown; meta?: unknown } {
  if (!isObject(value) || !Object.hasOwn(value, "json")) return false;
  const keys = Object.keys(value);
  return (
    keys.every((key) => key === "json" || key === "meta") &&
    (value.meta === undefined || isObject(value.meta))
  );
}

/** superjson's JSON half. Its JSON forms are kept: Dates are ISO strings, Sets and Maps arrays. */
function unwrapSuperjson(value: unknown): unknown {
  return isSuperjson(value) ? value.json : value;
}

/** A dehydrated query: an array `queryKey` and an object `state`. */
export function isDehydratedQuery(value: unknown): value is JsonObject {
  return isObject(value) && Array.isArray(value.queryKey) && isObject(value.state);
}

/** The queries of a dehydrated state (superjson-wrapped or not), or `undefined`. */
function stateQueries(value: unknown): unknown[] | undefined {
  const state = unwrapSuperjson(value);
  return isObject(state) && Array.isArray(state.queries) ? state.queries : undefined;
}

/**
 * A dehydrated state, or an object whose `dehydratedState`, `trpcState`, or
 * `state` member is one → its queries; a single dehydrated query → itself.
 */
function resolve(value: unknown): { queries: unknown[] } | { query: JsonObject } | undefined {
  const unwrapped = unwrapSuperjson(value);
  if (isDehydratedQuery(unwrapped)) return { query: unwrapped };
  const queries = stateQueries(unwrapped);
  if (queries) return { queries };
  if (!isObject(unwrapped)) return undefined;
  for (const member of STATE_MEMBERS) {
    const nested = stateQueries(unwrapped[member]);
    if (nested) return { queries: nested };
  }
  return undefined;
}

/**
 * Explains why `value` is not a dehydrated state (or a dehydrated query), or
 * returns `undefined` when it is one.
 */
export function dehydratedStateProblem(value: unknown): string | undefined {
  return resolve(value)
    ? undefined
    : 'expected a TanStack Query dehydrated state (an object with "queries")';
}

/**
 * The queries of a dehydrated state, in order. A single dehydrated query
 * gives one object instead of an array. Call {@link dehydratedStateProblem}
 * first: other values give `undefined`.
 */
export function readDehydratedQueries(
  value: unknown,
): DehydratedQuery[] | DehydratedQuery | undefined {
  const resolved = resolve(value);
  if (!resolved) return undefined;
  if ("query" in resolved) return normalizeQuery(resolved.query);
  return resolved.queries.filter(isDehydratedQuery).map(normalizeQuery);
}

function normalizeQuery(query: JsonObject): DehydratedQuery {
  const state = query.state as JsonObject;
  let data = unwrapSuperjson(state.data);
  let error = state.error ?? null;
  let status = typeof state.status === "string" ? state.status : undefined;

  // v5 streams pending queries with a `promise`. In an RSC payload the promise is
  // resolved to its value (or to an error) when the server streamed it; serialized
  // as JSON it is `{}`, and an unresolved Flight reference is `null`.
  if (data === undefined && Object.hasOwn(query, "promise")) {
    const settled = unwrapSuperjson(query.promise);
    if (isObject(settled) && settled.$$typeof === "react.error") {
      status = "error";
      error = settled;
    } else if (
      settled !== null &&
      settled !== undefined &&
      !(isObject(settled) && Object.keys(settled).length === 0)
    ) {
      status = "success";
      data = settled;
    }
  }

  if (status === "loading") status = "pending";
  status ??= data === undefined ? "pending" : "success";

  const updated = state.dataUpdatedAt;
  const updatedAt =
    typeof updated === "number" && updated > 0 && Number.isFinite(new Date(updated).getTime())
      ? new Date(updated).toISOString()
      : null;

  return {
    key: query.queryKey,
    hash: typeof query.queryHash === "string" ? query.queryHash : hashKey(query.queryKey),
    status,
    data: data === undefined ? null : data,
    error: error === undefined ? null : error,
    updatedAt,
  };
}

/** TanStack Query's `hashKey`: JSON with plain-object keys sorted. */
export function hashKey(key: unknown): string {
  return JSON.stringify(key, (_, value: unknown) => {
    if (!isObject(value)) return value;
    const sorted: JsonObject = {};
    for (const name of Object.keys(value).sort()) setOwn(sorted, name, value[name]);
    return sorted;
  });
}

export interface DehydratedStateLocation {
  /** RFC 6901 pointer to the state (or to its superjson wrapper); `""` for the value itself. */
  pointer: string;
  /** Number of dehydrated queries in it. */
  queries: number;
}

/**
 * Finds the first dehydrated state with at least one query in `value`,
 * breadth-first, at most `maxDepth` levels deep and `maxNodes` nodes in all.
 */
export function findDehydratedState(
  value: unknown,
  maxDepth = 8,
  maxNodes = 5000,
): DehydratedStateLocation | undefined {
  const queue: { node: unknown; pointer: string; depth: number }[] = [
    { node: value, pointer: "", depth: 0 },
  ];
  let visited = 0;
  while (queue.length > 0 && visited < maxNodes) {
    const { node, pointer, depth } = queue.shift()!;
    visited++;
    const queries = stateQueries(node);
    if (queries && queries.length > 0 && queries.every(isDehydratedQuery))
      return { pointer, queries: queries.length };
    if (depth >= maxDepth || node === null || typeof node !== "object") continue;
    const entries = Array.isArray(node)
      ? node.slice(0, 20).map((item, index) => [String(index), item] as const)
      : Object.entries(node);
    for (const [key, item] of entries) {
      if (item === null || typeof item !== "object") continue;
      queue.push({
        node: item,
        pointer: `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
        depth: depth + 1,
      });
    }
  }
  return undefined;
}
