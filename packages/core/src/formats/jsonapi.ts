/**
 * JSON:API (https://jsonapi.org, v1.0 and v1.1) compound documents →
 * denormalized resources, for the `jsonApi` transform.
 *
 * Each resource object `{ type, id, attributes, relationships, links, meta }`
 * becomes `{ id, type, ...attributes, <relationship>: <resolved> }`, where a
 * relationship's resource linkage is replaced by the resource itself when the
 * document includes it (in `included` or in the primary data), and by its
 * identifier `{ id, type }` otherwise.
 */
import { setOwn } from "./safe.ts";

/** Upper bound on resource objects built per document (cyclic graphs can grow exponentially). */
export const MAX_JSONAPI_RESOURCES = 10_000;

export interface JsonApiResult {
  /** The denormalized primary data: a resource, an array of resources, or `null`. */
  value: unknown;
  /** Some included resources were left as identifiers because the resource cap was reached. */
  truncated: boolean;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `type` + `id` (or `lid`, the v1.1 local identifier), or `undefined` for non-identifiers. */
function keyOf(value: unknown): string | undefined {
  if (!isObject(value) || typeof value.type !== "string") return undefined;
  if (typeof value.id === "string" || typeof value.id === "number")
    return `${value.type}\u0000${String(value.id)}`;
  if (typeof value.lid === "string") return `${value.type}\u0000lid:${value.lid}`;
  return undefined;
}

/** A resource identifier as output: `{ id, type }` (`lid` when there is no `id`). */
function identifier(value: JsonObject): JsonObject {
  const result: JsonObject = {};
  if (value.id !== undefined) result.id = value.id;
  else if (value.lid !== undefined) result.lid = value.lid;
  result.type = value.type;
  return result;
}

/**
 * Explains why `document` is not a JSON:API document with primary data, or
 * returns `undefined` when it is one.
 */
export function jsonApiProblem(document: unknown): string | undefined {
  if (!isObject(document)) return 'expected a JSON:API document (an object with "data")';
  if (Object.hasOwn(document, "data")) return undefined;
  if (Array.isArray(document.errors)) {
    const first = document.errors[0] as JsonObject | undefined;
    const detail = [first?.status, first?.title, first?.detail]
      .filter((part) => typeof part === "string" || typeof part === "number")
      .join(" ");
    return `the JSON:API document has errors and no data${detail ? ` (${detail})` : ""}`;
  }
  return 'expected a JSON:API document (an object with "data")';
}

/**
 * Denormalizes the primary data of a JSON:API document. Call
 * {@link jsonApiProblem} first: documents without `data` give `null`.
 */
export function denormalizeJsonApi(
  document: JsonObject,
  maxResources = MAX_JSONAPI_RESOURCES,
): JsonApiResult {
  const data = document.data;
  const primary = Array.isArray(data) ? data : data === undefined || data === null ? [] : [data];
  const index = new Map<string, JsonObject>();
  for (const resource of [
    ...primary,
    ...(Array.isArray(document.included) ? document.included : []),
  ]) {
    const key = keyOf(resource);
    if (key !== undefined && !index.has(key)) index.set(key, resource as JsonObject);
  }

  let budget = maxResources;
  let truncated = false;

  const build = (resource: JsonObject, ancestors: Set<string>): JsonObject => {
    budget--;
    const result = identifier(resource);
    if (isObject(resource.attributes)) {
      for (const [name, value] of Object.entries(resource.attributes)) {
        // `id` and `type` are reserved; a server that sends them as attributes is not overriding them.
        if (name !== "id" && name !== "type") setOwn(result, name, value);
      }
    }
    if (isObject(resource.relationships)) {
      for (const [name, relationship] of Object.entries(resource.relationships)) {
        // Relationships with only `links`/`meta` have no linkage to resolve.
        if (name === "id" || name === "type" || !isObject(relationship)) continue;
        if (!Object.hasOwn(relationship, "data")) continue;
        const linkage = relationship.data;
        setOwn(
          result,
          name,
          Array.isArray(linkage)
            ? linkage.map((item) => resolve(item, ancestors))
            : resolve(linkage, ancestors),
        );
      }
    }
    for (const member of ["links", "meta"]) {
      if (resource[member] !== undefined && !Object.hasOwn(result, member))
        setOwn(result, member, resource[member]);
    }
    return result;
  };

  const resolve = (linkage: unknown, ancestors: Set<string>): unknown => {
    const key = keyOf(linkage);
    if (key === undefined) return linkage ?? null;
    const target = index.get(key);
    // Resources already being built on this path are cycles: they stay identifiers.
    if (!target || ancestors.has(key)) return identifier(linkage as JsonObject);
    if (budget <= 0) {
      truncated = true;
      return identifier(linkage as JsonObject);
    }
    ancestors.add(key);
    const value = build(target, ancestors);
    ancestors.delete(key);
    return value;
  };

  const top = (resource: unknown): unknown => {
    if (!isObject(resource)) return resource ?? null;
    const key = keyOf(resource);
    return build(resource, new Set(key === undefined ? [] : [key]));
  };

  const value = Array.isArray(data) ? data.map(top) : data === undefined ? null : top(data);
  return { value, truncated };
}
