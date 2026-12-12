/**
 * XPath 1.0 over the parse5/domhandler tree used by every HTML and XML
 * source. The `xpath` package evaluates expressions against DOM-shaped
 * nodes; domhandler nodes are close to, but not quite, DOM nodes (no
 * `nodeName`, `ownerDocument`, or `NamedNodeMap` attributes), so they are
 * wrapped in small read-only views. Views are cached per node so XPath's
 * identity-based node-set operations (union, document order) work.
 */
import type { AnyNode, Document, Element } from "domhandler";
import xpath from "xpath";
import { ScraperExtractionError } from "../errors/index.ts";
import { loadHtmlFragment } from "../html/load.ts";
import type { XPathExtractor } from "../types/definition.ts";
import { collapseWhitespace, HtmlNode } from "./context.ts";
import type { Scope } from "./scope.ts";
import { isUrlAttribute, resolveSrcset, resolveUrl, SRCSET_ATTRIBUTES } from "./urls.ts";

const ELEMENT = 1;
const ATTRIBUTE = 2;
const TEXT = 3;
const CDATA = 4;
const PROCESSING_INSTRUCTION = 7;
const COMMENT = 8;
const DOCUMENT = 9;

type Raw = AnyNode;

/** Read-only DOM-like view of a domhandler node. */
class NodeView {
  #children?: NodeView[];
  #attributes?: AttributeList;

  constructor(
    readonly raw: Raw,
    readonly views: ViewCache,
  ) {}

  get nodeType(): number {
    // domhandler reports processing instructions (`<?xml-stylesheet ...?>`) as type 1.
    return this.raw.type === "directive" ? PROCESSING_INSTRUCTION : this.raw.nodeType;
  }

  get nodeName(): string {
    switch (this.nodeType) {
      case ELEMENT:
        return (this.raw as Element).name;
      case TEXT:
        return "#text";
      case CDATA:
        return "#cdata-section";
      case COMMENT:
        return "#comment";
      case DOCUMENT:
        return "#document";
      case PROCESSING_INSTRUCTION:
        return piTarget(this.raw);
      default:
        return "#node";
    }
  }

  get tagName(): string {
    return this.nodeName;
  }

  get localName(): string | null {
    if (this.nodeType !== ELEMENT) return null;
    const name = (this.raw as Element).name;
    const colon = name.indexOf(":");
    return colon === -1 ? name : name.slice(colon + 1);
  }

  get prefix(): string | null {
    if (this.nodeType !== ELEMENT) return null;
    const name = (this.raw as Element).name;
    const colon = name.indexOf(":");
    return colon === -1 ? null : name.slice(0, colon);
  }

  get namespaceURI(): string | null {
    if (this.nodeType !== ELEMENT) return null;
    return namespaceOf(this.raw as Element, this.prefix);
  }

  get nodeValue(): string | null {
    const type = this.nodeType;
    if (type === PROCESSING_INSTRUCTION) return piData(this.raw);
    if (type === TEXT || type === CDATA || type === COMMENT) return textOf(this.raw);
    return null;
  }

  get data(): string | null {
    return this.nodeValue;
  }

  get target(): string | undefined {
    return this.nodeType === PROCESSING_INSTRUCTION ? piTarget(this.raw) : undefined;
  }

  get parentNode(): NodeView | null {
    return this.raw.parent ? this.views.get(this.raw.parent) : null;
  }

  get childNodes(): NodeView[] {
    if (!this.#children) {
      const children = ((this.raw as { children?: Raw[] }).children ?? []).filter(
        (child) => !isIgnorable(child),
      );
      // CDATA sections in domhandler are containers of one text node.
      this.#children = children.map((child) => this.views.get(child));
    }
    return this.#children;
  }

  get firstChild(): NodeView | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): NodeView | null {
    return this.childNodes.at(-1) ?? null;
  }

  get nextSibling(): NodeView | null {
    let next = this.raw.next;
    while (next && isIgnorable(next)) next = next.next;
    return next ? this.views.get(next) : null;
  }

  get previousSibling(): NodeView | null {
    let previous = this.raw.prev;
    while (previous && isIgnorable(previous)) previous = previous.prev;
    return previous ? this.views.get(previous) : null;
  }

  get ownerDocument(): NodeView | null {
    return this.raw.nodeType === DOCUMENT ? null : this.views.document;
  }

  get documentElement(): NodeView | null {
    if (this.raw.nodeType !== DOCUMENT) return null;
    return this.childNodes.find((child) => child.nodeType === ELEMENT) ?? null;
  }

  get attributes(): AttributeList | undefined {
    if (this.nodeType !== ELEMENT) return undefined;
    this.#attributes ??= new AttributeList(this);
    return this.#attributes;
  }

  getAttribute(name: string): string | null {
    return this.nodeType === ELEMENT ? ((this.raw as Element).attribs[name] ?? null) : null;
  }
}

/** An attribute node (`@href`). */
class AttributeView {
  readonly nodeType = ATTRIBUTE;
  readonly childNodes: never[] = [];
  readonly firstChild = null;
  readonly parentNode = null;

  constructor(
    readonly ownerElement: NodeView,
    readonly name: string,
    readonly value: string,
  ) {}

  get nodeName(): string {
    return this.name;
  }

  get localName(): string {
    const colon = this.name.indexOf(":");
    return colon === -1 ? this.name : this.name.slice(colon + 1);
  }

  get prefix(): string | null {
    const colon = this.name.indexOf(":");
    return colon === -1 ? null : this.name.slice(0, colon);
  }

  get namespaceURI(): string | null {
    const prefix = this.prefix;
    if (prefix === "xmlns" || this.name === "xmlns") return "http://www.w3.org/2000/xmlns/";
    if (prefix === "xml") return "http://www.w3.org/XML/1998/namespace";
    return prefix ? namespaceOf(this.ownerElement.raw as Element, prefix) : null;
  }

  get nodeValue(): string {
    return this.value;
  }

  get ownerDocument(): NodeView | null {
    return this.ownerElement.ownerDocument;
  }
}

/** A `NamedNodeMap`-like attribute list. */
class AttributeList {
  readonly #items: AttributeView[];
  [index: number]: AttributeView;

  constructor(element: NodeView) {
    const attribs = (element.raw as Element).attribs ?? {};
    this.#items = Object.entries(attribs).map(
      ([name, value]) => new AttributeView(element, name, value),
    );
    this.#items.forEach((item, index) => {
      this[index] = item;
    });
  }

  get length(): number {
    return this.#items.length;
  }

  item(index: number): AttributeView | null {
    return this.#items[index] ?? null;
  }

  getNamedItem(name: string): AttributeView | null {
    return this.#items.find((item) => item.name === name) ?? null;
  }
}

class ViewCache {
  readonly #views = new WeakMap<Raw, NodeView>();
  readonly document: NodeView;

  constructor(root: Raw) {
    this.document = this.get(root);
  }

  get(raw: Raw): NodeView {
    let view = this.#views.get(raw);
    if (!view) {
      view = new NodeView(raw, this);
      this.#views.set(raw, view);
    }
    return view;
  }
}

/** One view cache per document root, so repeated evaluations share node identities. */
const caches = new WeakMap<Raw, ViewCache>();

function viewOf(node: Raw): NodeView {
  let root = node;
  while (root.parent) root = root.parent;
  let cache = caches.get(root);
  if (!cache) {
    cache = new ViewCache(root);
    caches.set(root, cache);
  }
  return cache.get(node);
}

function namespaceOf(element: Element, prefix: string | null): string | null {
  const attribute = prefix ? `xmlns:${prefix}` : "xmlns";
  for (let node: Raw | null = element; node; node = node.parent) {
    const attribs = (node as Element).attribs;
    if (attribs && attribute in attribs) return attribs[attribute] || null;
  }
  // parse5 records the namespace of HTML, SVG and MathML elements.
  if (!prefix) return (element as Element & { namespace?: string }).namespace ?? null;
  return null;
}

/** The XML declaration and doctype are not XPath nodes. */
function isIgnorable(node: Raw): boolean {
  return (
    node.type === "directive" &&
    /^(?:!doctype|\?xml)$/i.test((node as unknown as { name: string }).name)
  );
}

/** domhandler stores `<?target data?>` as name `?target` and data `?target data?`. */
function piTarget(node: Raw): string {
  return (node as unknown as { name: string }).name.replace(/^\?/, "");
}

function piData(node: Raw): string {
  return ((node as unknown as { data: string }).data ?? "")
    .replace(/^\?\S+\s*/, "")
    .replace(/\?$/, "");
}

function textOf(node: Raw): string {
  if ("data" in node && typeof node.data === "string") return node.data;
  const children = (node as { children?: Raw[] }).children ?? [];
  return children.map(textOf).join("");
}

const parsed = new Map<string, xpath.XPathEvaluator>();

/** Parses (and caches) an XPath expression. Throws a `SyntaxError`-like error when invalid. */
export function parseXPath(expression: string): xpath.XPathEvaluator {
  let evaluator = parsed.get(expression);
  if (!evaluator) {
    evaluator = xpath.parse(expression);
    if (parsed.size > 500) parsed.clear();
    parsed.set(expression, evaluator);
  }
  return evaluator;
}

/** Returns an error message when `expression` is not valid XPath 1.0, otherwise `undefined`. */
export function checkXPath(expression: string): string | undefined {
  try {
    parseXPath(expression);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Evaluates an XPath extractor against an HTML/XML context. Fallback
 * expressions are tried in order; the first producing a non-empty result wins.
 */
export function selectXPath(extractor: XPathExtractor, context: unknown, scope: Scope): unknown {
  const node = toNode(context, scope);
  if (node === undefined) return undefined;
  const html = scope.doc.sourceType !== "xml";
  const expressions = Array.isArray(extractor.xpath) ? extractor.xpath : [extractor.xpath];
  const mode =
    extractor.value ??
    (extractor.fields !== undefined || extractor.extract !== undefined ? "element" : "text");

  for (const expression of expressions) {
    let result: unknown;
    try {
      const evaluated = parseXPath(expression).evaluate({
        node: viewOf(node.node) as unknown as Node,
        ...(extractor.namespaces ? { namespaces: extractor.namespaces } : {}),
        // Unprefixed name tests match elements in any namespace (`//entry` in Atom),
        // and HTML name tests are case-insensitive.
        allowAnyNamespaceForNoPrefix: true,
        isHtml: html,
      }) as unknown as { toArray?: () => unknown[] } & xpath.XPathResult;
      result =
        typeof evaluated.toArray === "function"
          ? evaluated.toArray()
          : scalarOf(evaluated as unknown as XPathScalar);
    } catch (error) {
      throw new ScraperExtractionError(
        `XPath ${JSON.stringify(expression)} failed at ${scope.path}: ${error instanceof Error ? error.message : String(error)}`,
        "EXPRESSION_FAILED",
        { scraper: scope.state.scraper, path: scope.path, extractor: "xpath", cause: error },
      );
    }

    if (!Array.isArray(result)) {
      if (result === "" && expressions.length > 1) continue;
      return extractor.all ? [result] : result;
    }
    if (result.length === 0) continue;
    const values = (extractor.all ? result : [result[0]]).map((item) =>
      readValue(item, mode, extractor, node),
    );
    return extractor.all ? values : values[0];
  }
  return extractor.all ? [] : undefined;
}

type XPathScalar = { stringValue(): string; numberValue(): number; booleanValue(): boolean };

// Exported by the `xpath` package at runtime but not in its type declarations.
const { XNumber, XBoolean } = xpath as unknown as {
  XNumber: abstract new (...args: never[]) => XPathScalar;
  XBoolean: abstract new (...args: never[]) => XPathScalar;
};

function scalarOf(result: XPathScalar): unknown {
  // xpath returns XString / XNumber / XBoolean wrappers for scalar expressions.
  // (`instanceof`, not constructor names: those change when bundles are minified.)
  const wrapper: object = result;
  if (wrapper instanceof XNumber) return result.numberValue();
  if (wrapper instanceof XBoolean) return result.booleanValue();
  return result.stringValue();
}

function readValue(
  item: unknown,
  mode: NonNullable<XPathExtractor["value"]>,
  extractor: XPathExtractor,
  context: HtmlNode,
): unknown {
  if (item instanceof AttributeView) {
    const name = item.name.toLowerCase();
    if (extractor.resolveUrls === false) return item.value;
    if (isUrlAttribute(name, item.ownerElement.nodeName))
      return resolveUrl(item.value, context.baseUrl) ?? item.value;
    if (SRCSET_ATTRIBUTES.has(name)) return resolveSrcset(item.value, context.baseUrl);
    return item.value;
  }
  if (!(item instanceof NodeView)) return item;
  const raw = item.raw;
  if (item.nodeType !== ELEMENT && item.nodeType !== DOCUMENT) {
    const text = item.nodeValue ?? "";
    return mode === "rawText" ? text : collapseWhitespace(text);
  }
  const $ = context.$;
  switch (mode) {
    case "rawText":
      return $(raw).text();
    case "html":
      return $(raw).html() ?? "";
    case "outerHtml":
      return $.html(raw);
    case "element":
      return new HtmlNode($, raw, context.baseUrl);
    default:
      return collapseWhitespace($(raw).text());
  }
}

function toNode(context: unknown, scope: Scope): HtmlNode | undefined {
  if (context instanceof HtmlNode) return context;
  if (typeof context === "string") {
    const $ = loadHtmlFragment(context);
    return new HtmlNode($, $.root()[0]! as Document, scope.doc.baseUrl);
  }
  if (context === undefined || context === null) return undefined;
  throw new ScraperExtractionError(
    `An "xpath" extractor needs an HTML/XML context or an HTML string at ${scope.path}, but the context is ${Array.isArray(context) ? "an array" : typeof context}`,
    "INVALID_CONTEXT",
    { scraper: scope.state.scraper, path: scope.path, extractor: "xpath" },
  );
}
