import { parse as parseYaml, parseDocument, stringify as stringifyYaml } from "yaml";
import type { DefinitionFormat } from "../../server/types.ts";

/** Serializes a definition object for the editor. */
export function toText(definition: unknown, format: DefinitionFormat): string {
  return format === "json"
    ? `${JSON.stringify(definition, null, 2)}\n`
    : stringifyYaml(definition, { lineWidth: 0 });
}

/** Parses editor text loosely (no validation); `undefined` when it does not parse. */
export function parseLoose(text: string, format: DefinitionFormat): unknown {
  try {
    return format === "json" ? JSON.parse(text) : parseYaml(text);
  } catch {
    return undefined;
  }
}

/** Converts editor text to the other format; `undefined` when it does not parse. */
export function convert(text: string, from: DefinitionFormat, to: DefinitionFormat) {
  if (from === to) return text;
  const value = parseLoose(text, from);
  return value === undefined ? undefined : toText(value, to);
}

/**
 * Sets one top-level property (e.g. `example`) in the text. YAML keeps its
 * comments and layout; JSON is re-indented.
 */
export function setProperty(
  text: string,
  format: DefinitionFormat,
  key: string,
  value: unknown,
): string | undefined {
  if (format === "yaml") {
    const doc = parseDocument(text);
    if (doc.errors.length > 0) return undefined;
    doc.set(key, doc.createNode(value));
    return doc.toString({ lineWidth: 0 });
  }
  const parsed = parseLoose(text, "json");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  return toText({ ...parsed, [key]: value }, "json");
}

/**
 * Turns a literal `source.url` (as `inspect()` suggestions have) into a `url`
 * input: `source.url` becomes `{+url}`, with an inputs schema and the old URL
 * as `exampleInputs`. `undefined` when there is nothing to generalize.
 */
export function parameterizeUrl(text: string, format: DefinitionFormat): string | undefined {
  const parsed = parseLoose(text, format) as
    | { source?: { url?: unknown }; inputs?: { properties?: Record<string, unknown> } }
    | undefined;
  const url = parsed?.source?.url;
  if (typeof url !== "string" || !/^https?:\/\//.test(url) || url.includes("{")) return undefined;
  if (parsed?.inputs?.properties?.url) return undefined;
  const inputs = {
    type: "object",
    properties: { url: { type: "string", format: "uri", description: "The page to scrape." } },
    required: ["url"],
  };
  if (format === "yaml") {
    const doc = parseDocument(text);
    if (doc.errors.length > 0) return undefined;
    doc.setIn(["source", "url"], "{+url}");
    doc.set("inputs", doc.createNode(inputs));
    doc.set("exampleInputs", doc.createNode({ url }));
    return doc.toString({ lineWidth: 0 });
  }
  const definition = parsed as Record<string, unknown> & { source: Record<string, unknown> };
  return toText(
    {
      ...definition,
      inputs,
      exampleInputs: { url },
      source: { ...definition.source, url: "{+url}" },
    },
    "json",
  );
}

export const EMPTY_DEFINITION = {
  $schema: "https://unpkg.com/@scrapeloom/core@1/schema/scraper-definition.schema.json",
  name: "my-scraper",
  description: "Describe what this scraper returns.",
  inputs: {
    type: "object",
    properties: { url: { type: "string", format: "uri", description: "The page to scrape." } },
    required: ["url"],
  },
  exampleInputs: { url: "https://en.wikipedia.org/wiki/Web_scraping" },
  source: { type: "html", url: "{+url}" },
  extract: {
    fields: {
      title: { first: [{ css: "meta[property='og:title']", attr: "content" }, { css: "title" }] },
      description: { css: "meta[name=description]", attr: "content" },
      heading: { css: "h1" },
      sections: { css: "h2", all: true },
    },
  },
  // Run it, then "Save as example": health checks and tests compare against this.
  example: null,
};
