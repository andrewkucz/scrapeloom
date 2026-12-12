import type { Transform } from "../types/definition.ts";
import type { Scope } from "./scope.ts";
/**
 * Applies transform steps in order. Missing values short-circuit (the
 * extractor's `default`/`missing` policy then applies). Scalar steps map
 * over arrays element-wise; array steps (`first`, `join`, ...) and `jsonata`
 * operate on the whole value.
 */
export declare function applyTransforms(
  value: unknown,
  transforms: Transform | Transform[] | undefined,
  scope: Scope,
): Promise<unknown>;
export declare function stepName(step: Transform): string;
/** Every recognised transform name, for definition validation. */
export declare const TRANSFORM_NAMES: ReadonlySet<string>;
export declare function compileRegex(source: string, flags: string, scope?: Scope): RegExp;
