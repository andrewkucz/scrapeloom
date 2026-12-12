/**
 * React Flight (React Server Components wire format) decoding and
 * normalization.
 *
 * Decoding uses `@rsc-parser/react-client`, a port of React's own Flight
 * client row parser. The decoded chunks still contain unresolved references
 * (`$1`, `$L1`, `$@1`), client-module references, and Symbol-tagged React
 * elements; {@link normalizeFlight} turns them into plain data:
 *
 * - React elements → `{ $$typeof: "react.element", type, key, props }` where
 *   `type` is the tag name, the client component's export name, or the
 *   symbol description (`react.fragment`, `react.suspense`).
 * - Client component references additionally carry `module: { id, chunks, name }`.
 * - References are resolved to the referenced chunk's value (shared values
 *   stay shared; cycles become `{ $ref: "<id>" }`).
 * - Text chunks become strings; error chunks become `{ $$typeof: "react.error", message, digest }`.
 */
import {
  type Chunk,
  createFlightResponse,
  isElement,
  isReference,
  processBinaryChunk,
} from "@rsc-parser/react-client";
import { toPlainData } from "../formats/plain.ts";

/** Normalized, plain-data view of a Flight payload. */
export interface FlightPayload {
  /** The root model (chunk `0`), or the first model chunk when there is no `0`. */
  root: unknown;
  /** Every model chunk value by (hex) row id. */
  chunks: Record<string, unknown>;
  /** Every React element, breadth-first from the root, then other chunks. */
  elements: FlightElement[];
  /** `elements[*].props` that are objects, in the same order. */
  props: Record<string, unknown>[];
}

export interface FlightElement {
  $$typeof: "react.element";
  type: string;
  key: string | null;
  props: Record<string, unknown>;
  module?: { id: string; chunks: unknown; name: string };
}

/** Decodes raw Flight bytes into rsc-parser chunks. Throws on malformed rows. */
export function decodeFlightChunks(payload: Uint8Array | string): Chunk[] {
  const response = createFlightResponse(false);
  response._currentTimestamp = 0;
  let bytes = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  // A final row without its terminating newline would otherwise be dropped.
  if (bytes.length > 0 && bytes[bytes.length - 1] !== 0x0a) {
    const terminated = new Uint8Array(bytes.length + 1);
    terminated.set(bytes);
    terminated[bytes.length] = 0x0a;
    bytes = terminated;
  }
  processBinaryChunk(response, bytes);
  return response._chunks;
}

/** Heuristically detects a standalone Flight stream (`<hex id>:<row>`). */
export function looksLikeFlight(body: string): boolean {
  return /^[0-9a-f]{1,8}:(?:[A-Za-z@$]?[[{"\dtfn-]|[A-Z])/.test(body.trimStart());
}

export function normalizeFlight(chunks: Chunk[]): FlightPayload {
  const byId = new Map<string, Chunk>();
  for (const chunk of chunks) {
    if (!byId.has(chunk.id)) byId.set(chunk.id, chunk);
  }

  const resolved = new Map<string, unknown>();
  const resolving = new Set<string>();

  const resolveChunk = (id: string): unknown => {
    if (resolved.has(id)) return resolved.get(id);
    if (resolving.has(id)) return { $ref: id };
    const chunk = byId.get(id);
    if (!chunk) return null;

    resolving.add(id);
    let value: unknown;
    switch (chunk.type) {
      case "model":
        value = convert(chunk.value);
        break;
      case "text":
        value = chunk.value;
        break;
      case "module":
        value = clientReference(chunk.value);
        break;
      case "errorDev":
      case "errorProd": {
        const error = chunk.error as { message?: unknown; digest?: unknown } | undefined;
        value = {
          $$typeof: "react.error",
          message: error?.message ?? null,
          digest: error?.digest ?? null,
        };
        break;
      }
      default:
        value = toPlainData("value" in chunk ? chunk.value : null);
    }
    resolving.delete(id);
    resolved.set(id, value);
    return value;
  };

  const memo = new Map<object, unknown>();
  const convert = (value: unknown): unknown => {
    if (value === null || typeof value !== "object") {
      return typeof value === "symbol" ? (value.description ?? null) : toPlainData(value);
    }
    if (memo.has(value)) return memo.get(value);

    if (isReference(value)) return resolveChunk(value.id);

    if (isElement(value)) {
      const element: Record<string, unknown> = {
        $$typeof: "react.element",
        type: null,
        key: null,
        props: {},
      };
      memo.set(value, element);
      const type = convert(value.type);
      const reference = isClientReference(type) ? type : undefined;
      element.type = reference
        ? reference.name
        : typeof type === "string"
          ? type
          : elementTypeName(type);
      element.key = value.key === null || value.key === undefined ? null : String(value.key);
      element.props = (convert(value.props) as Record<string, unknown> | null) ?? {};
      if (reference)
        element.module = { id: reference.id, chunks: reference.chunks, name: reference.name };
      return element;
    }

    if (Array.isArray(value)) {
      const array: unknown[] = [];
      memo.set(value, array);
      for (const item of value) array.push(convert(item));
      return array;
    }

    if (value instanceof Date || value instanceof Map || value instanceof Set)
      return toPlainData(value);

    const object: Record<string, unknown> = {};
    memo.set(value, object);
    for (const [key, item] of Object.entries(value)) {
      const converted = convert(item);
      if (converted !== undefined) object[key] = converted;
    }
    return object;
  };

  const modelIds = chunks.filter((chunk) => chunk.type === "model").map((chunk) => chunk.id);
  const chunkValues: Record<string, unknown> = {};
  for (const id of modelIds) chunkValues[id] = resolveChunk(id);

  const rootId = byId.get("0")?.type === "model" ? "0" : modelIds[0];
  const root = rootId === undefined ? null : chunkValues[rootId];

  const elements = collectElements([
    root,
    ...modelIds.filter((id) => id !== rootId).map((id) => chunkValues[id]),
  ]);
  const props = elements.map((element) => element.props).filter((p) => p && typeof p === "object");
  return { root, chunks: chunkValues, elements, props };
}

interface ClientReference {
  $$typeof: "react.client.reference";
  id: string;
  chunks: unknown;
  name: string;
}

function clientReference(value: unknown): ClientReference {
  // React ≥19: [id, chunks, name] (sometimes [id, name, chunks…]); older: { id, chunks, name }.
  let id: unknown;
  let chunks: unknown;
  let name: unknown;
  if (Array.isArray(value)) {
    [id, chunks, name] = value;
    if (typeof chunks === "string" && Array.isArray(name)) [chunks, name] = [name, chunks];
  } else if (value && typeof value === "object") {
    ({ id, chunks, name } = value as Record<string, unknown>);
  }
  const exportName = typeof name === "string" && name !== "" && name !== "*" ? name : "default";
  return {
    $$typeof: "react.client.reference",
    id: typeof id === "string" || typeof id === "number" ? String(id) : "",
    chunks: toPlainData(chunks) ?? [],
    name: exportName,
  };
}

function isClientReference(value: unknown): value is ClientReference {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { $$typeof?: unknown }).$$typeof === "react.client.reference"
  );
}

function elementTypeName(type: unknown): string {
  if (type && typeof type === "object") {
    const element = type as { $$typeof?: unknown; type?: unknown };
    if (element.$$typeof === "react.element" && typeof element.type === "string")
      return element.type;
  }
  return typeof type === "string" ? type : "unknown";
}

/** Breadth-first over the root tree, then over each remaining chunk not already visited. */
function collectElements(roots: unknown[]): FlightElement[] {
  const elements: FlightElement[] = [];
  const seen = new Set<object>();
  for (const root of roots) {
    const queue: unknown[] = [root];
    for (let index = 0; index < queue.length; index++) {
      const node = queue[index];
      if (!node || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node)) {
        queue.push(...node);
        continue;
      }
      const record = node as Record<string, unknown>;
      if (record.$$typeof === "react.element") {
        elements.push(record as unknown as FlightElement);
        queue.push(record.props);
        continue;
      }
      for (const value of Object.values(record)) queue.push(value);
    }
  }
  return elements;
}
