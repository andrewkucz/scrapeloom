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
import { type Chunk } from "@rsc-parser/react-client";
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
  module?: {
    id: string;
    chunks: unknown;
    name: string;
  };
}
/** Decodes raw Flight bytes into rsc-parser chunks. Throws on malformed rows. */
export declare function decodeFlightChunks(payload: Uint8Array | string): Chunk[];
/** Heuristically detects a standalone Flight stream (`<hex id>:<row>`). */
export declare function looksLikeFlight(body: string): boolean;
export declare function normalizeFlight(chunks: Chunk[]): FlightPayload;
