import type { SourceDocument } from "../engine/document.ts";
import type { RunState } from "../engine/state.ts";

/** Lexical environment of an extractor evaluation. */
export interface Scope {
  readonly state: RunState;
  /** The document the current context belongs to. */
  readonly doc: SourceDocument;
  /** `let` bindings, visible to nested extractors. */
  readonly bindings: Readonly<Record<string, unknown>>;
  /** Extraction path for diagnostics, e.g. `$.reviews[2].rating`. */
  readonly path: string;
  /** Number of enclosing `follow` extractors. */
  readonly depth: number;
  /** 1-based page number of the current document. */
  readonly page: number;
  /** Number of enclosing `$ref` expansions (guards against unbounded recursion). */
  readonly refDepth?: number;
  /** Outcome of the field being evaluated (set by `fields`, read by reports). */
  readonly probe?: FieldProbe;
}

/** Records how a field's value was produced; only the field's own path writes to it. */
export interface FieldProbe {
  readonly path: string;
  defaulted?: boolean;
  fallback?: number;
}

/** Maximum nesting of `$ref` expansions. Recursive data deeper than this is almost certainly a cycle. */
export const MAX_REF_DEPTH = 200;

export function childPath(path: string, key: string | number): string {
  if (typeof key === "number") return `${path}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}
