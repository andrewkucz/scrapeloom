import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode } from "domhandler";
import type { CssExtractor } from "../types/definition.ts";
import type { Scope } from "./scope.ts";
/**
 * Evaluates a CSS extractor against an HTML node (or an HTML string, which is
 * parsed as a fragment). Selectors are matched against descendants of the
 * context (use `:scope` to anchor). Fallback selectors are tried in order;
 * the first that matches anything wins.
 */
export declare function selectCss(extractor: CssExtractor, context: unknown, scope: Scope): unknown;
/**
 * Converts a `<table>` into rows. Cells are laid out on a grid first, so
 * `colspan` and `rowspan` cells are repeated across every column and row
 * they cover.
 *
 * Header rows are the rows of `<thead>`, or (without `<thead>`) the leading
 * rows made only of `<th>` cells. With header rows, each body row becomes an
 * object keyed by its column's header; multi-row headers are joined with
 * `" / "` (`"Price / Min"`), and duplicate or empty headers get a suffix
 * (`"Name_2"`, `"column3"`). Without header rows, rows are arrays of strings.
 */
export declare function parseTable($: CheerioAPI, table: AnyNode): unknown[];
