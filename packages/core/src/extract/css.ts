import type { Cheerio, CheerioAPI } from "cheerio/slim";
import type { AnyNode, Element } from "domhandler";
import { ScraperExtractionError } from "../errors/index.ts";
import { setOwn } from "../formats/safe.ts";
import { loadHtmlFragment } from "../html/load.ts";
import type { CssExtractor, CssValue } from "../types/definition.ts";
import { collapseWhitespace, HtmlNode } from "./context.ts";
import type { Scope } from "./scope.ts";
import { isUrlAttribute, resolveSrcset, resolveUrl, SRCSET_ATTRIBUTES } from "./urls.ts";

/**
 * Evaluates a CSS extractor against an HTML node (or an HTML string, which is
 * parsed as a fragment). Selectors are matched against descendants of the
 * context (use `:scope` to anchor). Fallback selectors are tried in order;
 * the first that matches anything wins.
 */
export function selectCss(extractor: CssExtractor, context: unknown, scope: Scope): unknown {
  const node = toNode(context, scope);
  if (node === undefined) return undefined;

  const selectors = Array.isArray(extractor.css) ? extractor.css : [extractor.css];
  let matches: Cheerio<AnyNode> | undefined;
  for (const selector of selectors) {
    let found: Cheerio<AnyNode>;
    try {
      found = node.$(node.node).find(selector);
    } catch (error) {
      throw new ScraperExtractionError(
        `Invalid CSS selector ${JSON.stringify(selector)} at ${scope.path}: ${error instanceof Error ? error.message : String(error)}`,
        "EXPRESSION_FAILED",
        { scraper: scope.state.scraper, path: scope.path, extractor: "css", cause: error },
      );
    }
    if (found.length > 0) {
      matches = found;
      break;
    }
  }

  const mode: CssValue =
    extractor.value ??
    (extractor.fields !== undefined || extractor.extract !== undefined ? "element" : "text");

  if (mode === "exists") return (matches?.length ?? 0) > 0;
  if (mode === "count") return matches?.length ?? 0;
  if (!matches) return extractor.all ? [] : undefined;

  const elements = extractor.all ? matches.toArray() : [matches.get(0)!];
  const values = elements.map((element) =>
    readValue(node.$, element, mode, extractor, node.baseUrl),
  );
  return extractor.all ? values : values[0];
}

function toNode(context: unknown, scope: Scope): HtmlNode | undefined {
  if (context instanceof HtmlNode) return context;
  if (typeof context === "string") {
    const $ = loadHtmlFragment(context);
    return new HtmlNode($, $.root()[0]!, scope.doc.baseUrl);
  }
  if (context === undefined || context === null) return undefined;
  throw new ScraperExtractionError(
    `A "css" extractor needs an HTML/XML context or an HTML string at ${scope.path}, but the context is ${Array.isArray(context) ? "an array" : typeof context}`,
    "INVALID_CONTEXT",
    { scraper: scope.state.scraper, path: scope.path, extractor: "css" },
  );
}

function readValue(
  $: CheerioAPI,
  element: AnyNode,
  mode: CssValue,
  extractor: CssExtractor,
  baseUrl: string,
): unknown {
  const $el = $(element);

  if (extractor.attr !== undefined) {
    const name = extractor.attr;
    const raw = $el.attr(name);
    if (raw === undefined) return undefined;
    if (extractor.resolveUrls === false) return raw;
    const lower = name.toLowerCase();
    if (isUrlAttribute(lower, (element as { name?: string }).name))
      return resolveUrl(raw, baseUrl) ?? raw;
    if (SRCSET_ATTRIBUTES.has(lower)) return resolveSrcset(raw, baseUrl);
    return raw;
  }

  switch (mode) {
    case "text":
      return collapseWhitespace($el.text());
    case "rawText":
      return $el.text();
    case "ownText":
      return collapseWhitespace(
        $el
          .contents()
          .toArray()
          .filter((child) => child.type === "text")
          .map((child) => (child as unknown as { data: string }).data)
          .join(""),
      );
    case "html":
      return $el.html() ?? "";
    case "outerHtml":
      return $.html(element);
    case "tag":
      return (element as Element).tagName?.toLowerCase();
    case "attrs":
      return { ...(element as Element).attribs };
    case "table":
      return parseTable($, element);
    case "element":
      return new HtmlNode($, element, baseUrl);
    default:
      return collapseWhitespace($el.text());
  }
}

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
export function parseTable($: CheerioAPI, table: AnyNode): unknown[] {
  const rows = $(table)
    .find("tr")
    .toArray()
    .filter((row) => $(row).closest("table")[0] === table);

  const grid: string[][] = [];
  const headerFlags: boolean[] = [];
  const theadFlags: boolean[] = [];
  // Column → cells still owed to following rows by a `rowspan`.
  const pending = new Map<number, { text: string; remaining: number }>();
  let group: AnyNode | null | undefined;
  let cellCount = 0;

  for (const row of rows) {
    // Row spans end with their row group (thead / tbody / tfoot), as in HTML.
    const parent = row.parent;
    if (parent !== group) {
      pending.clear();
      group = parent;
    }
    const cells = $(row).children("th, td").toArray();
    const line: string[] = [];
    let column = 0;
    const fillPending = () => {
      for (let entry = pending.get(column); entry; entry = pending.get(column)) {
        line[column] = entry.text;
        if (--entry.remaining === 0) pending.delete(column);
        column++;
      }
    };
    for (const cell of cells) {
      fillPending();
      const $cell = $(cell);
      const colspan = clampSpan($cell.attr("colspan"), 1);
      const rowspan = clampSpan($cell.attr("rowspan"), 1);
      const text = collapseWhitespace($cell.text());
      for (let offset = 0; offset < colspan && column < MAX_TABLE_COLUMNS; offset++) {
        line[column] = text;
        if (rowspan > 1) pending.set(column, { text, remaining: rowspan - 1 });
        column++;
      }
    }
    // Spanned cells to the right of the last real cell.
    for (const key of [...pending.keys()].sort((a, b) => a - b)) {
      if (key < column) continue;
      column = key;
      fillPending();
    }
    if (line.length === 0) continue;
    // Bound the output: spans let a few bytes of markup describe millions of cells.
    cellCount += line.length;
    if (cellCount > MAX_TABLE_CELLS) break;
    grid.push(Array.from(line, (value) => value ?? ""));
    const isHead = $(row).parent().is("thead");
    theadFlags.push(isHead);
    headerFlags.push(
      isHead || (cells.length > 0 && cells.every((cell) => (cell as Element).tagName === "th")),
    );
  }

  // Header rows: the leading <thead> rows, or (without <thead>) leading all-<th> rows.
  const flags = theadFlags.some(Boolean) ? theadFlags : headerFlags;
  let headerCount = 0;
  while (headerCount < grid.length && flags[headerCount]) headerCount++;
  if (!theadFlags.some(Boolean) && headerCount === grid.length)
    headerCount = Math.max(0, grid.length - 1);
  if (headerCount === 0) return grid;

  let width = 0;
  for (const line of grid) width = Math.max(width, line.length);
  const names = Array.from({ length: width }, (_, column) => {
    const parts: string[] = [];
    for (const line of grid.slice(0, headerCount)) {
      const part = line[column] ?? "";
      if (part && parts.at(-1) !== part) parts.push(part);
    }
    return parts.join(" / ");
  });
  const keys = uniqueKeys(names);

  return grid.slice(headerCount).map((line) => {
    const record: Record<string, string> = {};
    line.forEach((cell, index) => {
      setOwn(record, keys[index] ?? `column${index + 1}`, cell);
    });
    return record;
  });
}

/** Upper bounds on a parsed table (cells in total, and columns per row). */
const MAX_TABLE_CELLS = 100_000;
const MAX_TABLE_COLUMNS = 1_000;

function clampSpan(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, 1000) : fallback;
}

function uniqueKeys(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name, index) => {
    const base = name || `column${index + 1}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}_${count}`;
  });
}
