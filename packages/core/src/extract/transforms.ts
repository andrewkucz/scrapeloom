import { addDiagnostic } from "../engine/state.ts";
import { parseJsonValue } from "../embedded/json-repair.ts";
import { ScraperExtractionError } from "../errors/index.ts";
import { denormalizeJsonApi, jsonApiProblem, MAX_JSONAPI_RESOURCES } from "../formats/jsonapi.ts";
import { parseLlmsTxt } from "../formats/llms-txt.ts";
import { dehydratedStateProblem, readDehydratedQueries } from "../formats/tanstack-query.ts";
import { loadHtmlFragment } from "../html/load.ts";
import type { Transform } from "../types/definition.ts";
import { asText, collapseWhitespace, HtmlNode, isMissing, materialize } from "./context.ts";
import { evaluateJsonata } from "./jsonata.ts";
import { isValidTime, toIsoDate } from "./dates.ts";
import { parseNumber } from "./numbers.ts";
import type { Scope } from "./scope.ts";
import { resolveUrl } from "./urls.ts";

/** Steps that operate on whole arrays; every other step maps over array items. */
const ARRAY_STEPS = new Set<string>([
  "first",
  "last",
  "unique",
  "compact",
  "flatten",
  "reverse",
  "length",
  "join",
  "slice",
]);

/**
 * Applies transform steps in order. Missing values short-circuit (the
 * extractor's `default`/`missing` policy then applies). Scalar steps map
 * over arrays element-wise; array steps (`first`, `join`, ...) and `jsonata`
 * operate on the whole value.
 */
export async function applyTransforms(
  value: unknown,
  transforms: Transform | Transform[] | undefined,
  scope: Scope,
): Promise<unknown> {
  if (transforms === undefined) return value;
  const steps = Array.isArray(transforms) ? transforms : [transforms];
  let current = value;
  for (const step of steps) {
    if (isMissing(current)) return current;
    current = await applyStep(current, step, scope);
  }
  return current;
}

async function applyStep(value: unknown, step: Transform, scope: Scope): Promise<unknown> {
  const name = stepName(step);

  if (name === "jsonata") {
    return evaluateJsonata((step as { jsonata: string }).jsonata, materialize(value), scope);
  }

  if (ARRAY_STEPS.has(name)) {
    if (name === "length" && !Array.isArray(value)) {
      const text = asText(value);
      // Length in Unicode code points, matching JSONata's $length.
      return text === undefined ? undefined : Array.from(text).length;
    }
    if (name === "join" && !Array.isArray(value)) return asText(value);
    if (name === "slice" && !Array.isArray(value)) {
      // Strings slice by Unicode code point.
      const text = asText(value);
      const [start, end] = (step as { slice: [number, number?] }).slice;
      return text === undefined ? value : Array.from(text).slice(start, end).join("");
    }
    if (!Array.isArray(value)) {
      return name === "first" || name === "last" || name === "unique" || name === "reverse"
        ? value
        : [value];
    }
    return arrayStep(value.map(materialize), step);
  }

  if (Array.isArray(value)) {
    const mapped: unknown[] = [];
    for (const item of value)
      mapped.push(isMissing(item) ? item : await scalarStep(item, step, scope));
    return mapped;
  }
  return scalarStep(value, step, scope);
}

function arrayStep(items: unknown[], step: Transform): unknown {
  const name = stepName(step);
  switch (name) {
    case "first":
      return items.find((item) => !isMissing(item));
    case "last":
      return items.findLast((item) => !isMissing(item));
    case "unique": {
      const seen = new Set<string>();
      return items.filter((item) => {
        const key = JSON.stringify(item) ?? "undefined";
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    case "compact":
      return items.filter((item) => !isMissing(item));
    case "flatten":
      return items.flat();
    case "reverse":
      return [...items].reverse();
    case "length":
      return items.length;
    case "join":
      return items
        .filter((item) => !isMissing(item))
        .map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
        .join((step as { join: string }).join);
    case "slice": {
      const [start, end] = (step as { slice: [number, number?] }).slice;
      return items.slice(start, end);
    }
    default:
      return items;
  }
}

async function scalarStep(value: unknown, step: Transform, scope: Scope): Promise<unknown> {
  const name = stepName(step);
  const text = asText(value);

  const requireText = (): string => {
    if (text === undefined) {
      throw new ScraperExtractionError(
        `Transform "${name}" expects a string at ${scope.path}, received ${describe(value)}`,
        "TRANSFORM_FAILED",
        { scraper: scope.state.scraper, path: scope.path },
      );
    }
    return text;
  };

  switch (name) {
    case "trim":
      return requireText().trim();
    case "collapseWhitespace":
      return collapseWhitespace(requireText());
    case "lowercase":
      return requireText().toLowerCase();
    case "uppercase":
      return requireText().toUpperCase();
    case "stripTags":
      return collapseWhitespace(loadHtmlFragment(separateBlocks(requireText())).root().text());
    case "string":
      return value instanceof HtmlNode
        ? value.text()
        : typeof value === "string"
          ? value
          : JSON.stringify(value);
    case "number":
    case "integer": {
      const decimal =
        typeof step === "object" && "number" in step ? step.number.decimal : undefined;
      const number = parseNumber(value instanceof HtmlNode ? value.text() : value, decimal);
      if (number === undefined) return unparsable(scope, name, value);
      return name === "integer" ? Math.trunc(number) : number;
    }
    case "boolean":
      return parseBoolean(value, scope);
    case "date":
      return parseDate(value, typeof step === "object" && "date" in step ? step.date : {}, scope);
    case "json": {
      const source = requireText();
      try {
        return parseJsonValue(source);
      } catch {
        return unparsable(scope, name, value);
      }
    }
    case "url": {
      const base = typeof step === "object" && "url" in step ? step.url.base : scope.doc.baseUrl;
      return resolveUrl(requireText(), base) ?? unparsable(scope, name, value);
    }
    case "regex": {
      const { regex, flags, group, all } = step as {
        regex: string;
        flags?: string;
        group?: number | string;
        all?: boolean;
      };
      const pattern = compileRegex(
        regex,
        all ? withGlobal(flags) : (flags ?? "").replace("g", ""),
        scope,
      );
      const source = requireText();
      const pick = (match: RegExpMatchArray): string | undefined => {
        if (group !== undefined)
          return typeof group === "number" ? match[group] : match.groups?.[group];
        return match.length > 1 ? match[1] : match[0];
      };
      if (all) return [...source.matchAll(pattern)].map(pick).filter((item) => item !== undefined);
      const match = pattern.exec(source);
      return match ? pick(match) : undefined;
    }
    case "replace": {
      const {
        replace,
        with: replacement,
        flags,
      } = step as { replace: string; with?: string; flags?: string };
      return requireText().replace(compileRegex(replace, flags ?? "g", scope), replacement ?? "");
    }
    case "split":
      return requireText()
        .split((step as { split: string }).split)
        .map((part) => part.trim())
        .filter((part) => part !== "");
    case "jsonApi": {
      const document = materialize(value);
      const problem = jsonApiProblem(document);
      if (problem) {
        throw new ScraperExtractionError(
          `Transform "jsonApi" at ${scope.path}: ${problem}, received ${describe(value)}`,
          "TRANSFORM_FAILED",
          { scraper: scope.state.scraper, path: scope.path },
        );
      }
      const { value: resources, truncated } = denormalizeJsonApi(
        document as Record<string, unknown>,
      );
      if (truncated) {
        addDiagnostic(scope.state, {
          level: "warning",
          code: "LIMIT_REACHED",
          message: `Transform "jsonApi" built ${MAX_JSONAPI_RESOURCES} resources at ${scope.path}; further included resources were left as { id, type } identifiers`,
          path: scope.path,
          url: scope.doc.safeUrl,
        });
      }
      return resources;
    }
    case "dehydratedQueries": {
      const state = materialize(value);
      const problem = dehydratedStateProblem(state);
      if (problem) {
        throw new ScraperExtractionError(
          `Transform "dehydratedQueries" at ${scope.path}: ${problem}, received ${describe(value)}`,
          "TRANSFORM_FAILED",
          { scraper: scope.state.scraper, path: scope.path },
        );
      }
      return readDehydratedQueries(state);
    }
    case "llmsTxt":
      return parseLlmsTxt(requireText(), scope.doc.baseUrl) ?? unparsable(scope, name, value);
    case "map": {
      const { map, default: fallback } = step as {
        map: Record<string, unknown>;
        default?: unknown;
      };
      const key = text ?? JSON.stringify(value);
      return Object.hasOwn(map, key) ? map[key] : fallback;
    }
    default:
      throw new ScraperExtractionError(
        `Unknown transform "${name}" at ${scope.path}`,
        "TRANSFORM_FAILED",
        {
          scraper: scope.state.scraper,
          path: scope.path,
        },
      );
  }
}

export function stepName(step: Transform): string {
  if (typeof step === "string") return step;
  const keys = Object.keys(step);
  for (const key of [
    "regex",
    "replace",
    "split",
    "join",
    "slice",
    "number",
    "date",
    "url",
    "map",
    "jsonata",
  ]) {
    if (keys.includes(key)) return key;
  }
  return keys[0] ?? "unknown";
}

/** Every recognised transform name, for definition validation. */
export const TRANSFORM_NAMES: ReadonlySet<string> = new Set<string>([
  "trim",
  "collapseWhitespace",
  "lowercase",
  "uppercase",
  "stripTags",
  "number",
  "integer",
  "boolean",
  "date",
  "json",
  "url",
  "string",
  "first",
  "last",
  "unique",
  "compact",
  "flatten",
  "reverse",
  "length",
  "regex",
  "replace",
  "split",
  "join",
  "slice",
  "map",
  "jsonata",
  "jsonApi",
  "llmsTxt",
  "dehydratedQueries",
]);

const regexCache = new Map<string, RegExp>();

export function compileRegex(source: string, flags: string, scope?: Scope): RegExp {
  const key = `${flags}/${source}`;
  let regex = regexCache.get(key);
  if (!regex) {
    try {
      regex = new RegExp(source, flags);
    } catch (error) {
      throw new ScraperExtractionError(
        `Invalid regular expression /${source}/${flags}: ${error instanceof Error ? error.message : String(error)}`,
        "TRANSFORM_FAILED",
        scope ? { scraper: scope.state.scraper, path: scope.path, cause: error } : { cause: error },
      );
    }
    if (regexCache.size > 1000) regexCache.clear();
    regexCache.set(key, regex);
  }
  // Global regexes are stateful; hand out a fresh copy.
  return regex.global || regex.sticky ? new RegExp(regex) : regex;
}

function withGlobal(flags: string | undefined): string {
  return (flags ?? "").includes("g") ? (flags ?? "") : `${flags ?? ""}g`;
}

const TRUE = new Set(["true", "yes", "y", "on", "1", "checked", "enabled"]);
const FALSE = new Set(["false", "no", "n", "off", "0", "unchecked", "disabled"]);

function parseBoolean(value: unknown, scope: Scope): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = asText(value)?.trim().toLowerCase();
  if (text !== undefined && TRUE.has(text)) return true;
  if (text !== undefined && FALSE.has(text)) return false;
  return unparsable(scope, "boolean", value);
}

async function parseDate(
  value: unknown,
  options: { picture?: string; unit?: "s" | "ms" },
  scope: Scope,
): Promise<unknown> {
  const text = asText(value)?.trim();
  let iso: string | undefined;

  if (options.picture && text !== undefined) {
    const result = await evaluateJsonata("$toMillis($v, $p)", null, scope, {
      v: text,
      p: options.picture,
    });
    iso =
      typeof result === "number" && isValidTime(result)
        ? new Date(result).toISOString()
        : undefined;
  } else {
    iso = toIsoDate(typeof value === "number" ? value : text, options.unit);
  }

  return iso ?? unparsable(scope, "date", value);
}

function unparsable(scope: Scope, transform: string, value: unknown): undefined {
  addDiagnostic(scope.state, {
    level: "warning",
    code: "UNPARSABLE_VALUE",
    message: `Transform "${transform}" could not parse ${describe(value)}; treating as missing`,
    path: scope.path,
    url: scope.doc.safeUrl,
  });
  return undefined;
}

function describe(value: unknown): string {
  if (value instanceof HtmlNode) return "an HTML element";
  const json = JSON.stringify(materialize(value));
  if (json === undefined) return String(value);
  return json.length > 80 ? `${json.slice(0, 77)}...` : json;
}

/** Block-level and line-break tags, which separate words when markup is turned into text. */
const BLOCK_TAG =
  /<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)\b[^>]*>/gi;

/** `<li>A</li><li>B</li>` → `A B` rather than `AB`. */
function separateBlocks(html: string): string {
  return html.replace(BLOCK_TAG, " $& ");
}
