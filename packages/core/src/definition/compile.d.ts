import { type ResolvedLimits } from "../engine/state.ts";
import { type DefinitionIssue } from "../errors/index.ts";
import type { Extractor, ScraperDefinition } from "../types/definition.ts";
/** A validated definition plus derived runtime data. */
export interface CompiledDefinition {
  readonly definition: ScraperDefinition;
  readonly limits: ResolvedLimits;
  resolveRef(ref: string): Extractor | undefined;
}
/**
 * Validates and compiles a definition (cached per definition object; treat
 * definitions as immutable once run). Throws {@link ScraperDefinitionError}.
 */
export declare function compileDefinition(definition: unknown): CompiledDefinition;
/**
 * Returns every structural and semantic problem in a definition (an empty
 * array means valid). Checks keys, kinds, CSS selectors, JSONata expressions,
 * regular expressions, URI templates, JSON Pointers, `$ref`s, named sources,
 * pagination, and JSON-serializability.
 */
export declare function validateDefinition(definition: unknown): DefinitionIssue[];
