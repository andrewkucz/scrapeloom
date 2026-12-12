/**
 * Readable, reasonably stable CSS selectors for elements found by
 * `inspect()`. Prefers ids and "semantic" class names; skips classes that
 * look generated (CSS-in-JS hashes, utility classes with numbers).
 */
import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode, Element } from "domhandler";

const IDENT = /^-?[A-Za-z_][\w-]*$/;

/** Class names worth using in selectors. */
export function stableClasses(element: Element, limit = 2): string[] {
  return (element.attribs.class ?? "")
    .split(/\s+/)
    .filter(
      (name) =>
        IDENT.test(name) &&
        name.length <= 40 &&
        // Hashed (css-1x2y3z, sc-bdVaJa, jsx-123456) and numeric utility classes.
        !/(?:^|[-_])(?:css|sc|jsx|emotion|svelte)-/i.test(name) &&
        !/[0-9a-f]{5,}/i.test(name) &&
        !/\d{2,}/.test(name) &&
        !/^(?:active|selected|open|hidden|show|visible|js-.*|is-.*|has-.*)$/.test(name),
    )
    .slice(0, limit);
}

/** `tag.class1.class2` for one element (no ancestors). */
export function simpleSelector(element: Element, limit = 2): string {
  const classes = stableClasses(element, limit);
  return `${element.name}${classes.map((name) => `.${cssEscape(name)}`).join("")}`;
}

/** A selector matching `element` uniquely in the document, using up to four ancestors. */
export function uniqueSelector($: CheerioAPI, element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  for (let depth = 0; current && depth < 5; depth++) {
    const id = idSelector($, current);
    if (id) {
      parts.unshift(id);
      break;
    }
    parts.unshift(simpleSelector(current));
    const selector = parts.join(" > ");
    if ($(selector).length === 1) return selector;
    current = parentElement(current);
    if (!current || current.name === "html" || current.name === "body") break;
  }
  const selector = parts.join(" > ");
  if ($(selector).length === 1) return selector;
  return positionalSelector($, element);
}

/**
 * A fully positional path (`body > div:nth-of-type(2) > table:nth-of-type(1)`),
 * anchored at the nearest ancestor with a unique id. Always unique.
 */
function positionalSelector($: CheerioAPI, element: Element): string {
  const parts: string[] = [];
  for (let current: Element | null = element; current; current = parentElement(current)) {
    const id = idSelector($, current);
    if (id) {
      parts.unshift(id);
      break;
    }
    if (current.name === "html") {
      parts.unshift("html");
      break;
    }
    const siblings = ((current.parent as { children?: AnyNode[] } | null)?.children ?? []).filter(
      (node): node is Element => node.type === "tag" && (node as Element).name === current!.name,
    );
    parts.unshift(`${current.name}:nth-of-type(${siblings.indexOf(current) + 1})`);
  }
  return parts.join(" > ");
}

function idSelector($: CheerioAPI, element: Element): string | undefined {
  const id = element.attribs.id;
  if (!id || !IDENT.test(id) || /\d{3,}/.test(id)) return undefined;
  const selector = `#${cssEscape(id)}`;
  return $(selector).length === 1 ? selector : undefined;
}

/** A selector for `target` relative to `root` (`h2.title`, `a`), as simple as still finds it first. */
export function relativeSelector($: CheerioAPI, root: Element, target: Element): string {
  for (const candidate of [target.name, simpleSelector(target, 1), simpleSelector(target, 2)]) {
    if ($(root).find(candidate).first()[0] === target) return candidate;
  }
  return simpleSelector(target, 2);
}

export function parentElement(element: Element): Element | null {
  const parent = element.parent;
  return parent && parent.type === "tag" ? (parent as Element) : null;
}

function cssEscape(value: string): string {
  return value.replace(/([^\w-])/g, "\\$1");
}
