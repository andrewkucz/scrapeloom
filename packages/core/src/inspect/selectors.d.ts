/**
 * Readable, reasonably stable CSS selectors for elements found by
 * `inspect()`. Prefers ids and "semantic" class names; skips classes that
 * look generated (CSS-in-JS hashes, utility classes with numbers).
 */
import type { CheerioAPI } from "cheerio/slim";
import type { Element } from "domhandler";
/** Class names worth using in selectors. */
export declare function stableClasses(element: Element, limit?: number): string[];
/** `tag.class1.class2` for one element (no ancestors). */
export declare function simpleSelector(element: Element, limit?: number): string;
/** A selector matching `element` uniquely in the document, using up to four ancestors. */
export declare function uniqueSelector($: CheerioAPI, element: Element): string;
/** A selector for `target` relative to `root` (`h2.title`, `a`), as simple as still finds it first. */
export declare function relativeSelector($: CheerioAPI, root: Element, target: Element): string;
export declare function parentElement(element: Element): Element | null;
