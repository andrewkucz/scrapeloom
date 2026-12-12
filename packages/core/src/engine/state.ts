import type { CompiledDefinition } from "../definition/compile.ts";
import type { FetchedResponse } from "../http/fetch.ts";
import type {
  Diagnostic,
  FetchLike,
  FieldReport,
  RequestRecord,
  TraceEntry,
} from "../types/options.ts";

export interface ResolvedLimits {
  maxRequests: number;
  concurrency: number;
  maxDepth: number;
  delay: number;
  expressionTimeout: number;
}

export const DEFAULT_LIMITS: ResolvedLimits = {
  maxRequests: 100,
  concurrency: 4,
  maxDepth: 5,
  delay: 0,
  expressionTimeout: 5000,
};

/** Mutable state shared by everything in one `run()`. */
export interface RunState {
  readonly scraper: string;
  readonly definition: CompiledDefinition;
  readonly inputs: Record<string, unknown>;
  readonly fetch: FetchLike;
  readonly fetchOptions: RequestInit;
  readonly limits: ResolvedLimits;
  readonly diagnostics: Diagnostic[];
  readonly requests: RequestRecord[];
  /** Named-source documents, loaded at most once per run. */
  readonly namedSources: Map<string, Promise<unknown>>;
  /** Responses to identical GET requests, shared across sources in the run. */
  readonly responses: Map<string, Promise<FetchedResponse>>;
  /** Aborted when the run fails, cancelling requests still in flight. */
  readonly runSignal: AbortSignal;
  requestCount: number;
  nextRequestAt: number;
  /** Field coverage and trace collection (`runWithReport()` only). */
  readonly collector?: FieldCollector;
}

export interface FieldCollector {
  readonly fields: Map<string, FieldReport>;
  /** Present when tracing. */
  readonly trace?: TraceEntry[];
  truncated: boolean;
}

export function addDiagnostic(state: RunState, diagnostic: Diagnostic): void {
  // Keep memory bounded on huge runs.
  if (state.diagnostics.length < 1000) state.diagnostics.push(diagnostic);
}
