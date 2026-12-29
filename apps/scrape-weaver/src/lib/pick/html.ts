/**
 * Picking elements: selectors for an element and for the ones like it, the
 * values it holds, and text search. Works on any DOM document. Selectors must
 * mean the same to core (Cheerio) as here, so only plain CSS is written.
 */
import type { JsonObject } from "../textEdits.ts";
import { fieldName, type PickOption } from "./scope.ts";

type Container = Document | Element;

const IDENT = /^-?[A-Za-z_][\w-]*$/;
const NOT_CONTENT = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "HEAD", "META", "LINK"]);

const DOCUMENT_NODE = 9;
const isPart = (container: Container): container is Element => container.nodeType !== DOCUMENT_NODE;

const tagOf = (element: Element) => element.localName;
const clean = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

/** Like core's `css`: descendants of the container, or itself with `:scope`. */
export function queryAll(container: Container, selector: string): Element[] {
  if (selector.trim() === "") return [];
  if (selector.trim() === ":scope") return isPart(container) ? [container] : [];
  try {
    return [...container.querySelectorAll(selector)];
  } catch {
    return []; // Not CSS a browser knows, such as `:contains()`.
  }
}

/** What a `css` extractor matches: the first of its selectors that finds anything. */
export function selectElements(container: Container, extractor: JsonObject): Element[] {
  for (const selector of [extractor.css].flat()) {
    const found = typeof selector === "string" ? queryAll(container, selector) : [];
    if (found.length > 0) return found;
  }
  return [];
}

// ---- Selectors ------------------------------------------------------------

/** Class names worth using: not hashes, utility numbers or states. As core's `inspect()` does. */
export function stableClasses(element: Element): string[] {
  return (element.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter(
      (name) =>
        IDENT.test(name) &&
        name.length <= 40 &&
        !/(?:^|[-_])(?:css|sc|jsx|emotion|svelte)-/i.test(name) &&
        !/[0-9a-f]{5,}/i.test(name) &&
        !/\d{2,}/.test(name) &&
        !/^(?:active|selected|current|open|hidden|show|visible|first|last|odd|even|js-.*|is-.*|has-.*)$/.test(
          name,
        ),
    );
}

/** `div.product`, or just the tag. */
function signature(element: Element): string {
  const [first] = stableClasses(element);
  return first ? `${tagOf(element)}.${first}` : tagOf(element);
}

function idOf(element: Element): string | undefined {
  const id = element.getAttribute("id");
  // MediaWiki numbers every paragraph (`mwCA`), and those change with each edit.
  const generated = /\d{3,}|^mw[\w-]{2,4}$/;
  return id && IDENT.test(id) && !generated.test(id) ? `#${id}` : undefined;
}

/** Selectors for the element alone, the most telling first. */
function ownSelectors(element: Element): string[] {
  const tag = tagOf(element);
  const classes = stableClasses(element);
  const attributes = ["itemprop", "data-testid", "data-test", "rel", "name", "property", "role"]
    .map((name) => [name, element.getAttribute(name)] as const)
    .filter(([, value]) => value && /^[\w:. -]{1,60}$/.test(value))
    .map(([name, value]) => `${tag}[${name}="${value}"]`);
  return [
    ...(["h1", "title", "main", "time"].includes(tag) ? [tag] : []),
    ...classes.slice(0, 4).map((name) => `${tag}.${name}`),
    ...(classes.length > 1 ? [`${tag}.${classes[0]}.${classes[1]}`] : []),
    ...attributes,
    tag,
  ];
}

const parentOf = (element: Element, container: Container): Element | null =>
  element === container || element.parentElement === container ? null : element.parentElement;

/**
 * The way down by position, from the container or the nearest ancestor that
 * can be told apart. Exact, and the last resort.
 */
function positional(container: Container, element: Element): string {
  const parts: string[] = [];
  for (let current: Element | null = element; current; current = parentOf(current, container)) {
    if (current !== element && !isPart(container)) {
      const anchor = [idOf(current), ...ownSelectors(current)].find(
        (selector) => selector && queryAll(container, selector).length === 1,
      );
      if (anchor) return [anchor, ...parts].join(" > ");
    }
    const tag = tagOf(current);
    const same = [...(current.parentElement?.children ?? [])].filter((e) => tagOf(e) === tag);
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(current) + 1})` : tag);
  }
  return isPart(container) ? `:scope > ${parts.join(" > ")}` : parts.join(" > ");
}

/**
 * A selector whose first match in the container is the element. With several
 * containers (the items of a list), one that finds something in most of them.
 */
export function selectorFor(containers: readonly Container[], element: Element): string {
  const own = containers.find((container) => container === element || container.contains(element));
  if (!own) return "";
  if (own === element) return ":scope";
  const single = containers.length === 1;
  const candidates: string[] = [];
  const id = idOf(element);
  if (id && single) candidates.push(id);
  const names = ownSelectors(element);
  candidates.push(...names);
  let ancestor = parentOf(element, own);
  for (let depth = 0; ancestor && depth < 8; depth++, ancestor = parentOf(ancestor, own)) {
    const ancestorId = single ? idOf(ancestor) : undefined;
    const around = [ancestorId, ...ownSelectors(ancestor).slice(0, 2)].filter(
      (s) => s !== undefined,
    );
    for (const outer of around) {
      for (const inner of new Set([names[0]!, tagOf(element)])) {
        candidates.push(`${outer} > ${inner}`, `${outer} ${inner}`);
      }
    }
  }

  const sample = containers.slice(0, 20);
  const coverage = (selector: string) =>
    sample.filter((container) => queryAll(container, selector).length > 0).length;
  let best: { selector: string; coverage: number } | undefined;
  const consider = (accept: (found: Element[]) => boolean) => {
    for (const selector of new Set(candidates)) {
      if (!accept(queryAll(own, selector))) continue;
      const covered = coverage(selector);
      if (!best || covered > best.coverage) best = { selector, coverage: covered };
      if (covered === sample.length) return;
    }
  };
  consider((found) => found.length === 1 && found[0] === element);
  // In an item, being the first is good enough; on a whole page it breaks too easily.
  if (!best && !single) consider((found) => found[0] === element);
  return best?.selector ?? positional(own, element);
}

// ---- Repeated parts --------------------------------------------------------

export interface Group {
  selector: string;
  /** The repeated element that holds (or is) the picked one. */
  item: Element;
  items: Element[];
}

const nested = (elements: readonly Element[]) =>
  elements.some((element) =>
    elements.some((other) => other !== element && element.contains(other)),
  );

/** The repeated elements around an element, from the inside out. */
export function groupsAround(container: Container, element: Element): Group[] {
  const groups: Group[] = [];
  for (let item: Element | null = element; item; item = parentOf(item, container)) {
    const parent: Element | null = item.parentElement;
    if (!parent || ["html", "head", "body"].includes(tagOf(item))) break;
    const own = signature(item);
    const siblings = [...parent.children].filter((other) => signature(other) === own);
    if (siblings.length < 2) continue;
    const outer = container === parent ? ":scope" : signature(parent);
    const options = [
      ...(own.includes(".") ? [own] : []),
      ...(outer.includes(".") || outer === ":scope" ? [`${outer} > ${own}`] : []),
      `${parent === container ? ":scope" : selectorFor([container], parent)} > ${own}`,
    ];
    for (const selector of options) {
      const items = queryAll(container, selector);
      if (!items.includes(item) || nested(items)) continue;
      if (!groups.some((group) => group.selector === selector)) {
        groups.push({ selector, item, items });
      }
      break;
    }
  }
  return groups;
}

/** The group most likely meant by "each of these": the closest one around the element. */
const mainGroup = (groups: readonly Group[], element: Element) =>
  groups.find((group) => group.item !== element && group.items.length > 2) ??
  groups.find((group) => group.item !== element) ??
  groups[0];

// ---- Values ----------------------------------------------------------------

export interface TakeOption {
  /** As in `builder.ts`: `value:text`, `attr:href`, … */
  value: string;
  label: string;
  sample: string;
}

const TAKE_LABELS: Record<string, string> = {
  href: "Link",
  src: "Image or file",
  "data-src": "Image (lazy)",
  srcset: "Image sizes",
  alt: "Image description",
  title: "Tooltip",
  datetime: "Exact date",
  content: "Content",
};
const TAKE_ORDER = Object.keys(TAKE_LABELS);
const URL_ATTRIBUTES = new Set(["href", "src", "data-src", "action", "poster"]);

export function readTake(element: Element, take: string, baseUrl: string): string {
  if (take === "value:table") {
    const rows = element.querySelectorAll("tr").length;
    return `Table with ${rows} ${rows === 1 ? "row" : "rows"}`;
  }
  if (!take.startsWith("attr:")) return clean(element.textContent);
  const name = take.slice(5);
  const value = element.getAttribute(name) ?? "";
  if (!URL_ATTRIBUTES.has(name) || value === "") return value;
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

/** What an element has to take, the likeliest first. */
export function takesOf(element: Element, baseUrl: string): TakeOption[] {
  const option = (value: string, label: string): TakeOption => ({
    value,
    label,
    sample: readTake(element, value, baseUrl),
  });
  const rank = (name: string) => TAKE_ORDER.indexOf(name) + 1 || 99;
  const attributes = [...element.attributes]
    .map((attribute) => attribute.name)
    .filter(
      (name) =>
        !/^(?:class|id|style|on.*|target|rel|loading|decoding|width|height|sizes|tabindex|role|item\w+|aria-.*)$/.test(
          name,
        ) &&
        IDENT.test(name) &&
        element.getAttribute(name) !== "",
    )
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 8)
    .map((name) => option(`attr:${name}`, TAKE_LABELS[name] ?? name));
  const text = clean(element.textContent) === "" ? [] : [option("value:text", "Text")];
  const table = tagOf(element) === "table" ? [option("value:table", "Table rows")] : [];
  // A placeholder in `src` means the real address is elsewhere.
  if (element.getAttribute("src")?.startsWith("data:")) {
    attributes.sort((a, b) => Number(a.value === "attr:src") - Number(b.value === "attr:src"));
  }
  return [...table, ...text, ...attributes];
}

const PRICE = /(?:[$€£¥₹]|\b(?:USD|EUR|GBP)\b)\s?\d|\d\s?(?:€|zł|kr|\b(?:USD|EUR|GBP)\b)/;

export function suggestName(element: Element, take: string): string {
  const tag = tagOf(element);
  const attribute = take.startsWith("attr:") ? take.slice(5) : null;
  if (attribute === "href") return "url";
  if (attribute && /src/.test(attribute)) return tag === "img" ? "image" : "file";
  if (attribute === "datetime") return "date";
  if (attribute && !["content", "title", "alt"].includes(attribute)) {
    return fieldName(attribute.replace(/^data-/, "")) || "value";
  }
  const property = element.getAttribute("itemprop") ?? element.getAttribute("property");
  if (property) return fieldName(property.replace(/^\w+:/, "")) || "value";
  if (/^h[1-6]$/.test(tag) || element.closest("h1,h2,h3,h4,h5,h6")) return "title";
  if (tag === "time") return "date";
  if (tag === "table") return "rows";
  const text = clean(element.textContent);
  if (text.length < 30 && PRICE.test(text)) return "price";
  const named = stableClasses(element)
    .map((name) => fieldName(name))
    .find(
      (name) =>
        name.length > 2 && !/^(?:col|row|text[A-Z]|btn|flex|grid|item|m[tblrxy])/.test(name),
    );
  if (named) return named;
  if (tag === "a") return "link";
  return text.length > 200 ? "text" : "value";
}

/** The ways to collect an element's value, in the parts its fields are read from. */
export function elementOptions(
  containers: readonly Container[],
  element: Element,
  take: string,
  baseUrl: string,
): PickOption[] {
  const own = containers.find((container) => container === element || container.contains(element));
  if (!own) return [];
  const how: JsonObject = take.startsWith("attr:")
    ? { attr: take.slice(5) }
    : take === "value:text"
      ? {}
      : { value: take.slice(6) };
  const read = (found: Element) => readTake(found, take, baseUrl);
  const samples = (found: readonly Element[]) => found.slice(0, 5).map(read);

  const selector = selectorFor(containers, element);
  const matches = containers.flatMap((container) => queryAll(container, selector).slice(0, 1));
  const options: PickOption[] = [
    {
      id: "one",
      kind: "one",
      extractor: { css: selector, ...how },
      found: matches.length,
      total: containers.length,
      samples: containers.length === 1 ? [read(element)] : samples(matches),
    },
  ];

  const groups = groupsAround(own, element);
  const main = mainGroup(groups, element);
  const like = groups.find((group) => group.item === element) ?? main;
  if (like) {
    const inner = selectorFor(like.items, element);
    const joined =
      inner === ":scope"
        ? like.selector
        : inner.startsWith(":scope")
          ? inner.replace(":scope", () => like.selector)
          : `${like.selector} ${inner}`;
    const all = containers.flatMap((container) => queryAll(container, joined));
    if (all.length > 1) {
      options.push({
        id: "list",
        kind: "list",
        extractor: { css: joined, ...how, all: true },
        found: all.length,
        total: all.length,
        samples: samples(all),
      });
    }
  }
  // Pairs are mostly layout: only offered when nothing repeats more.
  const many = groups.some((group) => group.items.length > 2);
  const around = [...new Set([main, ...groups])].filter(
    (group) => group !== undefined && (!many || group.items.length > 2),
  ) as Group[];
  for (const group of around.slice(0, 3)) {
    const inner = selectorFor(group.items, element);
    const found = group.items.flatMap((item) => queryAll(item, inner).slice(0, 1));
    options.push({
      id: `objects ${group.selector}`,
      kind: "objects",
      item: { css: group.selector, all: true },
      extractor: { css: inner, ...how },
      found: found.length,
      total: group.items.length,
      samples: samples(found),
    });
  }
  return options;
}

// ---- Search ------------------------------------------------------------------

export interface ElementHit {
  element: Element;
  /** The take that holds the text. */
  take: string;
  text: string;
}

/**
 * Elements whose own text (or link, image address, …) contains the words,
 * inside the containers, visible text first.
 */
export function searchElements(
  containers: readonly Container[],
  query: string,
  limit = 50,
): { hits: ElementHit[]; total: number } {
  const needle = clean(query).toLowerCase();
  const text: ElementHit[] = [];
  const attributes: ElementHit[] = [];
  if (needle === "") return { hits: [], total: 0 };
  for (const container of containers) {
    const within = [...(isPart(container) ? [container] : []), ...container.querySelectorAll("*")];
    for (const element of within) {
      if (NOT_CONTENT.has(element.tagName.toUpperCase())) continue;
      if (element.closest("script, style, svg, head")) continue;
      const whole = clean(element.textContent);
      // The innermost element with the whole text, even when it is split over children.
      if (
        whole.toLowerCase().includes(needle) &&
        ![...element.children].some((child) =>
          clean(child.textContent).toLowerCase().includes(needle),
        )
      ) {
        text.push({ element, take: "value:text", text: whole });
        continue;
      }
      for (const name of TAKE_ORDER) {
        const value = element.getAttribute(name);
        if (value?.toLowerCase().includes(needle)) {
          attributes.push({ element, take: `attr:${name}`, text: value });
          break;
        }
      }
    }
  }
  return { hits: [...text, ...attributes].slice(0, limit), total: text.length + attributes.length };
}

/** Whether the words are only in data inside the page's scripts. */
export const inScripts = (document: Document, query: string): boolean =>
  [...document.querySelectorAll("script:not([src])")].some((script) =>
    (script.textContent ?? "").toLowerCase().includes(query.trim().toLowerCase()),
  );

/** `div.product`, with what it says, for a status line. */
export const describeElement = (element: Element): string => signature(element);

// ---- Showing the page ----------------------------------------------------------

/**
 * The page's HTML, ready for a sandboxed frame: links and images load from
 * where the page was, and nothing moves it elsewhere or hides its overflow.
 */
export function framedHtml(html: string, url: string): string {
  const document = new DOMParser().parseFromString(html, "text/html");
  const base = document.querySelector("base[href]");
  let href = url;
  try {
    href = new URL(base?.getAttribute("href") ?? "", url).href;
  } catch {
    // Keep the page's own address.
  }
  for (const meta of document.querySelectorAll("meta[http-equiv]")) {
    meta.removeAttribute("http-equiv");
  }
  if (base) base.setAttribute("href", href);
  else {
    const added = document.createElement("base");
    added.setAttribute("href", href);
    document.head.prepend(added);
  }
  const referrer = document.createElement("meta");
  referrer.setAttribute("name", "referrer");
  referrer.setAttribute("content", "no-referrer");
  const style = document.createElement("style");
  style.textContent =
    "html{height:auto!important;overflow:visible!important;scrollbar-width:none;scroll-behavior:auto!important}" +
    "html::-webkit-scrollbar{display:none}" +
    "body{height:auto!important;overflow:visible!important}";
  document.head.append(referrer, style);
  return `<!doctype html>${document.documentElement.outerHTML}`;
}
