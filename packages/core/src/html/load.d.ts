import { type CheerioAPI } from "cheerio/slim";
/**
 * Parses an HTML document with parse5 (WHATWG-compliant tree construction)
 * and wraps it with Cheerio's `slim` entry point, which avoids loading
 * Cheerio's network stack.
 */
export declare function loadHtml(html: string): CheerioAPI;
/** Parses an HTML fragment (no implied `<html>`/`<body>`), e.g. an HTML string found in JSON. */
export declare function loadHtmlFragment(html: string): CheerioAPI;
/** Parses XML with htmlparser2's XML mode (case-sensitive, self-closing tags, CDATA). */
export declare function loadXml(xml: string): CheerioAPI;
