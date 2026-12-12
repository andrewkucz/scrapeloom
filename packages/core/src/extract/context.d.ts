import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode } from "domhandler";
/**
 * An HTML/XML element (or document root) used as an extraction context.
 * Never leaks into output: it is materialized to its collapsed text.
 */
export declare class HtmlNode {
  readonly $: CheerioAPI;
  readonly node: AnyNode;
  readonly baseUrl: string;
  constructor($: CheerioAPI, node: AnyNode, baseUrl: string);
  text(): string;
}
/** Marker for "omit this key from the parent object". */
export declare const OMIT: unique symbol;
/**
 * The single definition of "missing" used for defaults, fallbacks,
 * pagination stop conditions, and `missing` handling:
 * `undefined`, `null`, `""`, `[]`, or an omitted value.
 * `false`, `0`, and `{}` are values.
 */
export declare function isMissing(value: unknown): boolean;
/** JSONata-compatible truthiness (`$boolean` semantics). */
export declare function isTruthy(value: unknown): boolean;
/** Converts context-only values (HTML nodes) into JSON output values, deeply. */
export declare function materialize(value: unknown): unknown;
export declare function collapseWhitespace(text: string): string;
/** Text of a value for string transforms. */
export declare function asText(value: unknown): string | undefined;
