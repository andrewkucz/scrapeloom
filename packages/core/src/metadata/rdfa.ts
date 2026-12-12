/**
 * RDFa Lite 1.1 (https://www.w3.org/TR/rdfa-lite/) extraction, producing
 * items in the same shape as microdata:
 *
 * `{ type: string[], id?: string, properties: { [name]: (string | RdfaItem)[] } }`
 *
 * Supports the five RDFa Lite attributes — `vocab`, `typeof`, `property`,
 * `resource`, `prefix` — plus RDFa Core's `about`, `content`, `datatype`
 * (ignored), and `href`/`src` object values. Types and property names are
 * reported as written when they use a declared or well-known prefix
 * (`og:title`, `schema:name`) and relative to `vocab` otherwise (`name`);
 * `vocabulary` records the vocabulary in effect for each item.
 *
 * Properties outside any `typeof` item describe the document itself and are
 * returned as a first item with `type: []` and `id` set to the page URL.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode, Element } from "domhandler";
import { collapseWhitespace } from "../extract/context.ts";
import { resolveUrl } from "../extract/urls.ts";
import { getOwn, setOwn } from "../formats/safe.ts";

export interface RdfaItem {
  type: string[];
  id?: string;
  /** The `vocab` in effect where the item was declared. */
  vocabulary?: string;
  properties: Record<string, (string | RdfaItem)[]>;
}

/** RDFa initial context prefixes (subset): https://www.w3.org/2011/rdfa-context/rdfa-1.1 */
const INITIAL_PREFIXES: Record<string, string> = {
  schema: "http://schema.org/",
  og: "http://ogp.me/ns#",
  dc: "http://purl.org/dc/terms/",
  dcterms: "http://purl.org/dc/terms/",
  foaf: "http://xmlns.com/foaf/0.1/",
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  xsd: "http://www.w3.org/2001/XMLSchema#",
  sioc: "http://rdfs.org/sioc/ns#",
  gr: "http://purl.org/goodrelations/v1#",
  cc: "http://creativecommons.org/ns#",
};

const URL_ELEMENTS: Record<string, string> = {
  a: "href",
  area: "href",
  link: "href",
  img: "src",
  audio: "src",
  video: "src",
  source: "src",
  iframe: "src",
  embed: "src",
  track: "src",
  object: "data",
};

interface Context {
  vocab?: string;
  prefixes: Readonly<Record<string, string>>;
  subject: RdfaItem;
}

export function extractRdfa($: CheerioAPI, baseUrl: string): RdfaItem[] {
  const documentItem: RdfaItem = { type: [], id: baseUrl, properties: {} };
  const items: RdfaItem[] = [];
  const root = $.root()[0]!;

  // Iterative depth-first walk (deeply nested markup must not overflow the stack).
  const stack: { node: AnyNode; context: Context }[] = [
    { node: root, context: { prefixes: INITIAL_PREFIXES, subject: documentItem } },
  ];
  while (stack.length > 0) {
    const { node, context } = stack.pop()!;
    const children = (node as { children?: AnyNode[] }).children ?? [];
    const pending: { node: AnyNode; context: Context }[] = [];
    for (const child of children) {
      if (child.type !== "tag" && child.type !== "script" && child.type !== "style") continue;
      const element = child as Element;
      const attribs = element.attribs;
      let next = context;

      if (attribs.vocab !== undefined || attribs.prefix !== undefined) {
        next = {
          ...next,
          ...(attribs.vocab !== undefined ? { vocab: attribs.vocab || undefined } : {}),
          prefixes: attribs.prefix
            ? { ...next.prefixes, ...parsePrefixes(attribs.prefix) }
            : next.prefixes,
        };
      }

      const properties = tokens(attribs.property).map((term) => propertyName(term, next));
      const types = tokens(attribs.typeof);

      if (attribs.typeof !== undefined) {
        const id = attribs.resource ?? attribs.about;
        const item: RdfaItem = {
          type: types.map((term) => typeName(term, next)),
          ...(id !== undefined ? { id: resolveUrl(id, baseUrl) ?? id } : {}),
          ...(next.vocab ? { vocabulary: next.vocab } : {}),
          properties: {},
        };
        // A typed element with `property` is that property's value; otherwise it is a
        // top-level item (even when nested inside another item's markup).
        if (properties.length > 0) {
          for (const name of properties) add(next.subject, name, item);
        } else {
          items.push(item);
        }
        pending.push({ node: element, context: { ...next, subject: item } });
        continue;
      }

      if (properties.length > 0) {
        const value = valueOf($, element, baseUrl);
        for (const name of properties) add(next.subject, name, value);
      }
      pending.push({ node: element, context: next });
    }
    // Children are visited in document order.
    for (let index = pending.length - 1; index >= 0; index--) stack.push(pending[index]!);
  }

  return Object.keys(documentItem.properties).length > 0 ? [documentItem, ...items] : items;
}

function valueOf($: CheerioAPI, element: Element, baseUrl: string): string {
  const attribs = element.attribs;
  if (attribs.content !== undefined) return attribs.content;
  const resource = attribs.resource ?? attribs.href ?? attribs.src;
  if (attribs.resource !== undefined || (resource !== undefined && URL_ELEMENTS[element.name])) {
    return resolveUrl(resource!, baseUrl) ?? resource!;
  }
  if (element.name === "time" && attribs.datetime !== undefined) return attribs.datetime;
  if (element.name === "data" && attribs.value !== undefined) return attribs.value;
  return collapseWhitespace($(element).text());
}

function add(item: RdfaItem, name: string, value: string | RdfaItem): void {
  const list = getOwn(item.properties, name) as (string | RdfaItem)[] | undefined;
  if (list) list.push(value);
  else setOwn(item.properties, name, [value]);
}

function propertyName(term: string, context: Context): string {
  const prefix = prefixOf(term);
  if (prefix && prefix in context.prefixes) return term;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(term)) {
    return context.vocab && term.startsWith(context.vocab)
      ? term.slice(context.vocab.length)
      : term;
  }
  return term;
}

function typeName(term: string, context: Context): string {
  const prefix = prefixOf(term);
  if (prefix && prefix in context.prefixes) return term;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(term)) return term;
  return context.vocab ? `${context.vocab}${term}` : term;
}

function prefixOf(term: string): string | undefined {
  const colon = term.indexOf(":");
  return colon > 0 && !term.startsWith("http") ? term.slice(0, colon) : undefined;
}

function parsePrefixes(value: string): Record<string, string> {
  const prefixes: Record<string, string> = {};
  const parts = value.trim().split(/\s+/);
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const name = parts[index]!;
    if (name.endsWith(":")) setOwn(prefixes, name.slice(0, -1), parts[index + 1]!);
  }
  return prefixes;
}

function tokens(value: string | undefined): string[] {
  return value ? value.trim().split(/\s+/).filter(Boolean) : [];
}
