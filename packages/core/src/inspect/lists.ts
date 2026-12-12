/**
 * Heuristics that find repeated structures (product grids, result lists,
 * article cards), tables, and pagination links in an HTML document, and
 * propose extractors for them.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode, Element } from "domhandler";
import { parseTable } from "../extract/css.ts";
import { collapseWhitespace } from "../extract/context.ts";
import { resolveUrl } from "../extract/urls.ts";
import type { Extractor } from "../types/definition.ts";
import { relativeSelector, simpleSelector, uniqueSelector } from "./selectors.ts";

export interface ListCandidate {
  /** Selector matching every item. */
  selector: string;
  count: number;
  /** Proposed per-item fields. */
  fields: Record<string, Extractor>;
  /** Heuristic quality score (higher is better). */
  score: number;
}

export interface TableCandidate {
  selector: string;
  rows: number;
  /** Column names (empty for headerless tables). */
  columns: string[];
}

export interface PaginationCandidate {
  /** Extractor for the next page's URL. */
  next: Extractor;
  /** The URL it currently resolves to. */
  url: string;
}

const SKIPPED = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "head",
  "select",
  "option",
]);
const CHROME = new Set(["nav", "header", "footer"]);
const PRICE =
  /(?:[$€£¥₹₩₽]|\b(?:USD|EUR|GBP|CAD|AUD|JPY|CHF|PLN|SEK|NOK|DKK)\b)\s?\d|\d[\d.,\s]*\s?(?:€|zł|kr|Kč|₽|\b(?:USD|EUR|GBP|PLN)\b)/;

/** Finds groups of three or more similar sibling elements, best first. */
export function detectLists($: CheerioAPI, limit = 5): ListCandidate[] {
  const candidates: { parent: Element; items: Element[]; signature: string; score: number }[] = [];

  $("body *").each((_, node) => {
    const parent = node as Element;
    if (SKIPPED.has(parent.name)) return;
    const children = elementChildren(parent).filter((child) => !SKIPPED.has(child.name));
    if (children.length < 3) return;

    const groups = new Map<string, Element[]>();
    for (const child of children) {
      const signature = simpleSelector(child, 1);
      const group = groups.get(signature);
      if (group) group.push(child);
      else groups.set(signature, [child]);
    }
    let best: [string, Element[]] | undefined;
    for (const entry of groups) if (!best || entry[1].length > best[1].length) best = entry;
    if (!best || best[1].length < 3) return;
    const [signature, items] = best;

    const texts = items.map((item) => collapseWhitespace($(item).text()));
    const averageText = texts.reduce((sum, text) => sum + text.length, 0) / items.length;
    if (averageText < 3) return;
    const distinct = new Set(texts).size / items.length;
    const hasLinks =
      items.filter((item) => $(item).find("a[href]").length > 0 || item.name === "a").length /
      items.length;
    const hasImages = items.filter((item) => $(item).find("img").length > 0).length / items.length;
    const hasHeadings =
      items.filter((item) => $(item).find("h1,h2,h3,h4,h5,h6").length > 0).length / items.length;
    const richness = 1 + hasLinks + hasImages * 1.5 + hasHeadings * 1.5;
    const inChrome = $(parent).closest("nav, header, footer").length > 0 || CHROME.has(parent.name);
    const score =
      Math.log2(items.length + 1) *
      Math.log2(averageText + 2) *
      richness *
      distinct *
      (inChrome ? 0.2 : 1);

    candidates.push({ parent, items, signature, score: Math.round(score * 100) / 100 });
  });

  candidates.sort((a, b) => b.score - a.score);
  const chosen: typeof candidates = [];
  for (const candidate of candidates) {
    // Skip lists nested inside (or containing) an already chosen list's items.
    const overlaps = chosen.some(
      (other) =>
        other.items.some((item) => contains(item, candidate.parent)) ||
        candidate.items.some((item) => contains(item, other.parent)),
    );
    if (overlaps) continue;
    chosen.push(candidate);
    if (chosen.length >= limit) break;
  }
  // Selectors and fields are built only for the chosen few: both query the
  // whole document, which would be quadratic across every candidate.
  return chosen.map(({ parent, items, signature, score }) => {
    const selector = `${uniqueSelector($, parent)} > ${signature}`;
    return { selector, count: $(selector).length, fields: proposeFields($, items), score };
  });
}

/** Proposes `title`, `url`, `image`, `price` (and a `text` fallback) fields for list items. */
function proposeFields($: CheerioAPI, items: Element[]): Record<string, Extractor> {
  const sample = items.slice(0, 10);
  const fields: Record<string, Extractor> = {};
  const majority = (selector: string) =>
    sample.filter((item) => $(item).find(selector).length > 0).length >=
    Math.ceil(sample.length / 2);
  const first = items[0]!;

  const heading = $(first).find("h1,h2,h3,h4,h5,h6").first()[0] as Element | undefined;
  const link =
    first.name === "a" ? first : ($(first).find("a[href]").first()[0] as Element | undefined);
  if (heading) {
    const selector = relativeSelector($, first, heading);
    if (majority(selector)) fields.title = { css: selector };
  }
  if (!fields.title && link && link !== first && collapseWhitespace($(link).text())) {
    const selector = relativeSelector($, first, link);
    if (majority(selector)) fields.title = { css: selector };
  }
  if (link) {
    if (link === first) fields.url = { css: ":scope", attr: "href" };
    else {
      const selector = relativeSelector($, first, link);
      if (majority(selector)) fields.url = { css: selector, attr: "href" };
    }
  }
  const image = $(first).find("img").first()[0] as Element | undefined;
  if (image) {
    const selector = relativeSelector($, first, image);
    const attr =
      image.attribs.src && !image.attribs.src.startsWith("data:")
        ? "src"
        : image.attribs["data-src"]
          ? "data-src"
          : "src";
    if (majority(selector)) fields.image = { css: selector, attr };
  }
  const price = $(first)
    .find("*")
    .toArray()
    .find((node) => {
      const element = node as Element;
      const own = collapseWhitespace(
        (element.children ?? [])
          .filter((child) => child.type === "text")
          .map((child) => (child as unknown as { data: string }).data)
          .join(""),
      );
      return own.length < 40 && PRICE.test(own);
    }) as Element | undefined;
  if (price) {
    const selector = relativeSelector($, first, price);
    if (majority(selector)) fields.price = { css: selector, transform: "number" };
  }
  if (Object.keys(fields).length === 0) fields.text = {};
  return fields;
}

/** Tables with at least two rows. */
export function detectTables($: CheerioAPI, limit = 5): TableCandidate[] {
  const tables: TableCandidate[] = [];
  $("table").each((_, node) => {
    if (tables.length >= limit) return;
    const rows = parseTable($, node);
    if (rows.length < 2) return;
    const firstRow = rows[0];
    tables.push({
      selector: uniqueSelector($, node as Element),
      rows: rows.length,
      columns: firstRow && !Array.isArray(firstRow) ? Object.keys(firstRow as object) : [],
    });
  });
  return tables;
}

const NEXT_TEXT =
  /^(?:next(?:\s+page)?|older(?:\s+posts)?|more|load more|›|»|→|>|weiter|suivant|siguiente|następna|volgende)\s*[›»→>]?$/i;

/** Finds "next page" links: `rel=next`, then links labelled "Next" (or ›, », →) or classed `next`. */
export function detectPagination($: CheerioAPI, baseUrl: string): PaginationCandidate[] {
  const found: PaginationCandidate[] = [];
  const add = (next: Extractor, href: string | undefined) => {
    const url = href ? resolveUrl(href, baseUrl) : undefined;
    if (!url || !/^https?:/i.test(url) || found.some((item) => item.url === url)) return;
    found.push({ next, url });
  };

  const linkNext = $('link[rel~="next"][href]').first();
  if (linkNext.length) add({ css: 'link[rel~="next"]', attr: "href" }, linkNext.attr("href"));
  const anchorNext = $('a[rel~="next"][href]').first();
  if (anchorNext.length) add({ css: 'a[rel~="next"]', attr: "href" }, anchorNext.attr("href"));

  $("a[href]").each((_, node) => {
    if (found.length >= 3) return;
    const element = node as Element;
    const label = collapseWhitespace(
      $(element).text() || element.attribs["aria-label"] || element.attribs.title || "",
    );
    const classes = element.attribs.class ?? "";
    if (NEXT_TEXT.test(label) || /(?:^|[\s_-])next(?:$|[\s_-])/i.test(classes)) {
      add({ css: uniqueSelector($, element), attr: "href" }, element.attribs.href);
    }
  });
  return found;
}

function elementChildren(element: Element): Element[] {
  return (element.children ?? []).filter((child): child is Element => child.type === "tag");
}

function contains(ancestor: AnyNode, node: AnyNode): boolean {
  for (let current: AnyNode | null = node; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}
