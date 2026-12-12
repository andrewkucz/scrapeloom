import { type RunState } from "../engine/state.ts";
import type { RequestDefinition, SourceType } from "../types/definition.ts";
export declare const DEFAULT_TIMEOUT_MS = 30000;
/** A fully resolved request, before runtime `fetchOptions` are merged in. */
export interface PreparedRequest {
  url: string;
  method: string;
  headers: Headers;
  body?: string | URLSearchParams;
  definition: RequestDefinition;
  /** Source type used for the default `Accept` header (`rsc-standalone` for Flight streams). */
  acceptProfile: SourceType | "rsc-standalone";
}
/** A completed response with its body already read. */
export interface FetchedResponse {
  /** Final URL after redirects. */
  url: string;
  requestedUrl: string;
  status: number;
  statusText: string;
  headers: Headers;
  bytes: Uint8Array;
  contentType: string | null;
  mediaType: string;
  /** Decoded body (charset-aware). */
  text(): string;
}
export declare function defaultHeaders(profile: PreparedRequest["acceptProfile"]): Headers;
/**
 * Merges request settings deterministically:
 *
 * 1. Library defaults (`Accept`, `redirect: "follow"`).
 * 2. The definition's `request` (method, headers, body, RequestInit fields).
 * 3. Runtime `fetchOptions`: every field overrides; headers merge per name
 *    (runtime wins); `signal` is combined with the per-attempt timeout.
 */
export declare function buildRequestInit(
  prepared: PreparedRequest,
  runtime: RequestInit,
  signal: AbortSignal | undefined,
): RequestInit;
/** Executes a request with limits, spacing, timeout, retries, and status/bot checks. */
export declare function performRequest(
  state: RunState,
  prepared: PreparedRequest,
): Promise<FetchedResponse>;
/** Largest body a gzip file may inflate to (guards against decompression bombs). */
export declare const MAX_INFLATED_BYTES: number;
