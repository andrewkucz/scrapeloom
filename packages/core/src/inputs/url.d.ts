import type { ScraperDefinition } from "../types/definition.ts";
/** How a URL was turned into inputs. */
export type UrlMatchKind = "pattern" | "input" | "template";
export interface UrlMatch {
  inputs: Record<string, unknown>;
  match: UrlMatchKind;
}
/** Compiles a URLPattern string; returns an error message when invalid. */
export declare function checkUrlPattern(pattern: string): string | undefined;
/**
 * Matches a URL against a definition. Returns the inputs it implies, or
 * `undefined` when the definition does not accept this URL. Never throws for
 * non-matching URLs (useful for routing a URL to one of several definitions).
 */
export declare function matchDefinitionUrl(
  definition: ScraperDefinition,
  url: string,
): UrlMatch | undefined;
/**
 * Like {@link matchDefinitionUrl}, but throws a `ScraperInputError` explaining
 * why the URL was not accepted.
 */
export declare function inputsFromUrl(
  definition: ScraperDefinition,
  url: string,
): Record<string, unknown>;
