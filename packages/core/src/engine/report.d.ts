import type { FieldProbe } from "../extract/scope.ts";
import type { FieldCollector } from "./state.ts";
/** Maximum number of trace entries kept per run. */
export declare const TRACE_LIMIT = 5000;
/**
 * Turns a concrete extraction path into a field path shared by every list
 * item: `$.items[3].price` → `items[].price`. Evaluation-only segments
 * (`{first 1}`, `{let x}`, `<page 2>`) are dropped.
 */
export declare function fieldPath(path: string): string;
export declare function recordField(
  collector: FieldCollector,
  path: string,
  extractor: string,
  value: unknown,
  probe: FieldProbe,
  context: {
    url?: string;
    page: number;
  },
): void;
