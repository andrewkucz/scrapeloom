import xpath from "xpath";
import type { XPathExtractor } from "../types/definition.ts";
import type { Scope } from "./scope.ts";
/** Parses (and caches) an XPath expression. Throws a `SyntaxError`-like error when invalid. */
export declare function parseXPath(expression: string): xpath.XPathEvaluator;
/** Returns an error message when `expression` is not valid XPath 1.0, otherwise `undefined`. */
export declare function checkXPath(expression: string): string | undefined;
/**
 * Evaluates an XPath extractor against an HTML/XML context. Fallback
 * expressions are tried in order; the first producing a non-empty result wins.
 */
export declare function selectXPath(
  extractor: XPathExtractor,
  context: unknown,
  scope: Scope,
): unknown;
