import { load, type CheerioAPI } from "cheerio/slim";
import { parse, parseFragment } from "parse5";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/**
 * Parses an HTML document with parse5 (WHATWG-compliant tree construction)
 * and wraps it with Cheerio's `slim` entry point, which avoids loading
 * Cheerio's network stack.
 */
export function loadHtml(html: string): CheerioAPI {
  return load(parse(html, { treeAdapter: adapter }));
}

/** Parses an HTML fragment (no implied `<html>`/`<body>`), e.g. an HTML string found in JSON. */
export function loadHtmlFragment(html: string): CheerioAPI {
  return load(parseFragment(html, { treeAdapter: adapter }));
}

/** Parses XML with htmlparser2's XML mode (case-sensitive, self-closing tags, CDATA). */
export function loadXml(xml: string): CheerioAPI {
  return load(xml, { xml: true });
}
