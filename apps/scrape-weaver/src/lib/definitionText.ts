import { stringify as stringifyYaml } from "yaml";
import type { DefinitionFormat } from "../../server/types.ts";
import { anyPageEdits, DEFINITION_SCHEMA } from "./builder.ts";
import { applyEdits, getAt, isObject, parseText } from "./textEdits.ts";

/** Serializes a definition object for the editor. */
export function toText(definition: unknown, format: DefinitionFormat): string {
  return format === "json"
    ? `${JSON.stringify(definition, null, 2)}\n`
    : stringifyYaml(definition, { lineWidth: 0 });
}

/** Parses editor text loosely (no validation); `undefined` when it does not parse. */
export function parseLoose(text: string, format: DefinitionFormat): unknown {
  try {
    return parseText(text, format);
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

/** Sets one top-level property (e.g. `example`) in the text, keeping the rest as it is. */
export function setProperty(
  text: string,
  format: DefinitionFormat,
  key: string,
  value: unknown,
): string | undefined {
  return applyEdits(text, format, [{ op: "set", path: [key], value }]);
}

/**
 * Turns a literal `source.url` (as `inspect()` suggestions have) into a `url`
 * input: `source.url` becomes `{+url}`, with a `url` input and the old URL in
 * `exampleInputs`. `undefined` when there is nothing to generalize.
 */
export function parameterizeUrl(text: string, format: DefinitionFormat): string | undefined {
  const definition = parseLoose(text, format);
  const url = getAt(definition, ["source", "url"]);
  if (!isObject(definition) || typeof url !== "string") return undefined;
  if (!/^https?:\/\//.test(url) || url.includes("{")) return undefined;
  if (getAt(definition, ["inputs", "properties", "url"]) !== undefined) return undefined;
  return applyEdits(text, format, anyPageEdits(definition));
}

/** A scraper for any page: what the Studio used to start with, now one of its examples. */
export const EMPTY_DEFINITION = {
  $schema: DEFINITION_SCHEMA,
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

const OLD_SCHEMAS = [1, 2].map(
  (major) => `https://unpkg.com/@scrapeloom/core@${major}/schema/scraper-definition.schema.json`,
);

/** Moves an untouched starter with an old `$schema` to the current one; other text is returned as is. */
export function refreshStarter(text: string, format: DefinitionFormat): string {
  return OLD_SCHEMAS.some(($schema) => text === toText({ ...EMPTY_DEFINITION, $schema }, format))
    ? toText(EMPTY_DEFINITION, format)
    : text;
}
