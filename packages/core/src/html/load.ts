import { load, type CheerioAPI } from "cheerio/slim";
import { type AnyNode, type ParentNode, isTag } from "domhandler";
import { parse, parseFragment } from "parse5";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/**
 * Parses an HTML document with parse5 (WHATWG-compliant tree construction)
 * and wraps it with Cheerio's `slim` entry point, which avoids loading
 * Cheerio's network stack.
 */
export function loadHtml(html: string): CheerioAPI {
  const document = parse(html, { treeAdapter: adapter });
  if (TEMPLATE.test(html)) inlineTemplateContents(document);
  return load(document);
}

/** Parses an HTML fragment (no implied `<html>`/`<body>`), e.g. an HTML string found in JSON. */
export function loadHtmlFragment(html: string): CheerioAPI {
  const fragment = parseFragment(html, { treeAdapter: adapter });
  if (TEMPLATE.test(html)) inlineTemplateContents(fragment);
  return load(fragment);
}

/** Parses XML with htmlparser2's XML mode (case-sensitive, self-closing tags, CDATA). */
export function loadXml(xml: string): CheerioAPI {
  return load(xml, { xml: true });
}

const TEMPLATE = /<template[\s/>]/i;

/**
 * parse5 puts a `<template>`'s content in a separate document fragment (the
 * template's only child), which breaks ancestor combinators: `template > div`
 * and `turbo-stream template .item` never match, and XPath sees a document
 * node in the middle of the tree. The fragment's children are moved into the
 * `<template>` element itself, so template content (Turbo Stream actions,
 * declarative shadow DOM, client-side templates) is ordinary, selectable
 * markup. Serialization (`html`, `outerHtml`, text) is unchanged.
 */
function inlineTemplateContents(root: ParentNode): void {
  const stack: AnyNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!("children" in node)) continue;
    if (isTag(node) && node.name === "template") {
      const content = node.children[0];
      if (node.children.length === 1 && content?.type === "root") {
        node.children = (content as ParentNode).children;
        for (const child of node.children) child.parent = node;
      }
    }
    for (const child of node.children) stack.push(child);
  }
}
