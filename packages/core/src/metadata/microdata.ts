/**
 * WHATWG HTML Microdata extraction, producing the spec's JSON format:
 * https://html.spec.whatwg.org/multipage/microdata.html#json
 *
 * `{ type: string[], id?: string, properties: { [name]: (string | Item)[] } }`
 *
 * Implements property crawling with `itemref`, per-element value rules, URL
 * resolution for URL properties, and cycle protection.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode, Element } from "domhandler";
import { resolveUrl } from "../extract/urls.ts";

export interface MicrodataItem {
  type: string[];
  id?: string;
  properties: Record<string, (string | MicrodataItem)[]>;
}

export function extractMicrodata($: CheerioAPI, baseUrl: string): MicrodataItem[] {
  const items: MicrodataItem[] = [];
  $("[itemscope]").each((_, element) => {
    if ($(element).attr("itemprop") === undefined) {
      items.push(toItem($, element, baseUrl, new Set()));
    }
  });
  return items;
}

function toItem(
  $: CheerioAPI,
  root: Element,
  baseUrl: string,
  memory: Set<Element>,
): MicrodataItem {
  const $root = $(root);
  const item: MicrodataItem = {
    type: tokens($root.attr("itemtype")),
    properties: {},
  };
  const itemid = $root.attr("itemid");
  if (itemid !== undefined) item.id = resolveUrl(itemid.trim(), baseUrl) ?? itemid.trim();

  const nextMemory = new Set(memory).add(root);
  for (const property of crawlProperties($, root)) {
    const value =
      $(property).attr("itemscope") !== undefined
        ? nextMemory.has(property)
          ? "ERROR"
          : toItem($, property, baseUrl, nextMemory)
        : propertyValue($, property, baseUrl);
    for (const name of tokens($(property).attr("itemprop"))) {
      (item.properties[name] ??= []).push(value);
    }
  }
  return item;
}

/** The spec's "crawl the properties" algorithm, returning properties in tree order. */
function crawlProperties($: CheerioAPI, root: Element): Element[] {
  const results = new Set<Element>();
  const pending: Element[] = [...childElements(root)];
  const visited = new Set<Element>([root]);

  for (const id of tokens($(root).attr("itemref"))) {
    const referenced = $(`[id="${id.replace(/"/g, '\\"')}"]`).get(0);
    if (referenced) pending.push(referenced as Element);
  }

  while (pending.length > 0) {
    const current = pending.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    if ($(current).attr("itemprop") !== undefined) results.add(current);
    if ($(current).attr("itemscope") === undefined) pending.push(...childElements(current));
  }

  return [...results].sort(compareDocumentPosition);
}

function childElements(element: Element): Element[] {
  return element.children.filter(
    (child): child is Element =>
      child.type === "tag" || child.type === "script" || child.type === "style",
  );
}

const URL_ELEMENTS: Record<string, string> = {
  a: "href",
  area: "href",
  link: "href",
  audio: "src",
  embed: "src",
  iframe: "src",
  img: "src",
  source: "src",
  track: "src",
  video: "src",
  object: "data",
};

function propertyValue($: CheerioAPI, element: Element, baseUrl: string): string {
  const $el = $(element);
  const tag = element.tagName.toLowerCase();
  if (tag === "meta") return $el.attr("content") ?? "";
  const urlAttribute = URL_ELEMENTS[tag];
  if (urlAttribute) {
    const raw = $el.attr(urlAttribute);
    return raw === undefined ? "" : (resolveUrl(raw.trim(), baseUrl) ?? raw);
  }
  if (tag === "data" || tag === "meter") return $el.attr("value") ?? "";
  if (tag === "time") return $el.attr("datetime") ?? $el.text().trim();
  return $el.text().replace(/\s+/g, " ").trim();
}

function tokens(value: string | undefined): string[] {
  return value ? value.split(/\s+/).filter(Boolean) : [];
}

function compareDocumentPosition(a: AnyNode, b: AnyNode): number {
  const pathA = ancestry(a);
  const pathB = ancestry(b);
  for (let index = 0; index < Math.min(pathA.length, pathB.length); index++) {
    if (pathA[index] !== pathB[index]) return pathA[index]! - pathB[index]!;
  }
  return pathA.length - pathB.length;
}

function ancestry(node: AnyNode): number[] {
  const path: number[] = [];
  let current: AnyNode | null = node;
  while (current?.parent) {
    path.unshift(current.parent.children.indexOf(current as never));
    current = current.parent as AnyNode;
  }
  return path;
}
