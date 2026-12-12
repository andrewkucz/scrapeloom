import { isMissing, materialize, OMIT } from "../extract/context.ts";
import type { FieldProbe } from "../extract/scope.ts";
import type { TraceEntry } from "../types/options.ts";
import type { FieldCollector } from "./state.ts";

/** Maximum number of trace entries kept per run. */
export const TRACE_LIMIT = 5000;

/**
 * Turns a concrete extraction path into a field path shared by every list
 * item: `$.items[3].price` → `items[].price`. Evaluation-only segments
 * (`{first 1}`, `{let x}`, `<page 2>`) are dropped.
 */
export function fieldPath(path: string): string {
  return path
    .replace(/\{[^}]*\}/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/\[\d+\]/g, "[]")
    .replace(/^\$\.?/, "");
}

export function recordField(
  collector: FieldCollector,
  path: string,
  extractor: string,
  value: unknown,
  probe: FieldProbe,
  context: { url?: string; page: number },
): void {
  const status: TraceEntry["status"] =
    value === OMIT
      ? "omitted"
      : probe.defaulted
        ? "default"
        : isMissing(materialize(value))
          ? "missing"
          : "found";

  const key = fieldPath(path);
  let stats = collector.fields.get(key);
  if (!stats) {
    stats = {
      path: key,
      total: 0,
      found: 0,
      missing: 0,
      defaulted: 0,
      omitted: 0,
      fallbacks: 0,
      coverage: 0,
    };
    collector.fields.set(key, stats);
  }
  stats.total++;
  if (status === "found") stats.found++;
  else if (status === "missing") stats.missing++;
  else if (status === "default") stats.defaulted++;
  else stats.omitted++;
  if (probe.fallback !== undefined) stats.fallbacks++;
  stats.coverage = Math.round((stats.found / stats.total) * 1000) / 1000;

  const trace = collector.trace;
  if (!trace) return;
  if (trace.length >= TRACE_LIMIT) {
    collector.truncated = true;
    return;
  }
  const entry: TraceEntry = { path, extractor, status, page: context.page };
  if (probe.fallback !== undefined) entry.fallback = probe.fallback;
  if (context.url) entry.url = context.url;
  if (status !== "omitted") entry.preview = preview(materialize(value));
  trace.push(entry);
}

/**
 * Compact preview. Objects and arrays are summarized rather than serialized,
 * so tracing nested fields never re-serializes whole subtrees.
 */
function preview(value: unknown): string {
  if (Array.isArray(value)) return `[${value.length} item${value.length === 1 ? "" : "s"}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    const shown = keys.slice(0, 5).join(", ");
    return `{${shown}${keys.length > 5 ? ", …" : ""}}`;
  }
  const text = JSON.stringify(value) ?? "null";
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}
