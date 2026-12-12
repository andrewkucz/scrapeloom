/**
 * Running a definition with a URL instead of (or in addition to) inputs:
 * `run(definition, { url })`.
 *
 * The URL is turned into inputs, then validated like any other inputs:
 *
 * 1. `urlPattern` (WHATWG URLPattern): named groups become inputs. A URL
 *    that matches no pattern is rejected before any request.
 * 2. Otherwise, an input named `url` receives the URL.
 * 3. Otherwise, the root `source.url` template is matched in reverse
 *    (`https://shop.example/p/{id}{?page}` → `{ id, page }`), for templates
 *    built from simple expressions.
 * 4. Otherwise the definition cannot take a URL (`INVALID_INPUT`).
 *
 * Values taken from a URL are strings; they are converted to numbers or
 * booleans only where the inputs schema asks for that type.
 */
import { URLPattern as URLPatternPolyfill } from "urlpattern-polyfill/urlpattern";
import { ScraperInputError } from "../errors/index.ts";
import { setOwn } from "../formats/safe.ts";
import { redactUrl } from "../http/redact.ts";
import { parseUriTemplate, type TemplatePart } from "../templates/uri-template.ts";
import type { ScraperDefinition } from "../types/definition.ts";
import type { JsonSchema } from "../types/json.ts";

type Pattern = {
  exec(input: string): Record<string, { groups: Record<string, string | undefined> }> | null;
};
type PatternConstructor = new (pattern: string) => Pattern;

/** The runtime's URLPattern when it has one (browsers, Deno, Node ≥ 23.8), else the polyfill. */
const URLPatternImpl: PatternConstructor =
  ((globalThis as { URLPattern?: PatternConstructor }).URLPattern as
    | PatternConstructor
    | undefined) ?? (URLPatternPolyfill as unknown as PatternConstructor);

/** How a URL was turned into inputs. */
export type UrlMatchKind = "pattern" | "input" | "template";

export interface UrlMatch {
  inputs: Record<string, unknown>;
  match: UrlMatchKind;
}

const COMPONENTS = [
  "protocol",
  "username",
  "password",
  "hostname",
  "port",
  "pathname",
  "search",
  "hash",
];

/** Compiles a URLPattern string; returns an error message when invalid. */
export function checkUrlPattern(pattern: string): string | undefined {
  try {
    new URLPatternImpl(pattern);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const compiled = new Map<string, Pattern>();
function pattern(source: string): Pattern {
  let result = compiled.get(source);
  if (!result) {
    result = new URLPatternImpl(source);
    if (compiled.size > 500) compiled.clear();
    compiled.set(source, result);
  }
  return result;
}

/**
 * Matches a URL against a definition. Returns the inputs it implies, or
 * `undefined` when the definition does not accept this URL. Never throws for
 * non-matching URLs (useful for routing a URL to one of several definitions).
 */
export function matchDefinitionUrl(
  definition: ScraperDefinition,
  url: string,
): UrlMatch | undefined {
  let normalized: string;
  try {
    normalized = new URL(url).href;
  } catch {
    return undefined;
  }
  if (!/^https?:/i.test(normalized)) return undefined;
  const schema = typeof definition.inputs === "object" ? definition.inputs : undefined;
  const declaresUrl = schema?.properties !== undefined && Object.hasOwn(schema.properties, "url");

  const patterns =
    definition.urlPattern === undefined ? [] : ([] as string[]).concat(definition.urlPattern);
  if (patterns.length > 0) {
    for (const source of patterns) {
      const result = pattern(source).exec(normalized);
      if (!result) continue;
      const values: Record<string, unknown> = {};
      for (const component of COMPONENTS) {
        for (const [name, value] of Object.entries(result[component]?.groups ?? {})) {
          // Unnamed wildcard groups are numbered ("0", "1", ...).
          if (/^\d+$/.test(name) || value === undefined) continue;
          setOwn(values, name, decode(value));
        }
      }
      if (declaresUrl || definition.inputs === undefined) setOwn(values, "url", normalized);
      return { inputs: coerce(values, schema), match: "pattern" };
    }
    return undefined;
  }

  if (declaresUrl) return { inputs: { url: normalized }, match: "input" };

  const values = reverseTemplate(definition.source.url, normalized);
  if (values === "unsupported" || values === undefined) return undefined;
  return { inputs: coerce(values, schema), match: "template" };
}

/**
 * Like {@link matchDefinitionUrl}, but throws a `ScraperInputError` explaining
 * why the URL was not accepted.
 */
export function inputsFromUrl(definition: ScraperDefinition, url: string): Record<string, unknown> {
  const safe = redactUrl(url);
  const fail = (message: string): never => {
    throw new ScraperInputError(
      message,
      [{ instancePath: "", schemaPath: "", keyword: "url", message }],
      {
        scraper: definition.name,
        url: safe,
      },
    );
  };
  if (typeof url !== "string") return fail(`The "url" option must be a string`);
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    // Reported below.
  }
  if (!parsed || !/^https?:$/.test(parsed.protocol))
    return fail(`"${safe}" is not an absolute http(s) URL`);

  const matched = matchDefinitionUrl(definition, url);
  if (matched) return matched.inputs;
  if (definition.urlPattern !== undefined) {
    const patterns = ([] as string[]).concat(definition.urlPattern);
    return fail(
      `"${safe}" does not match ${patterns.length === 1 ? "the urlPattern" : "any urlPattern"} of "${definition.name}" (${patterns.join(", ")})`,
    );
  }
  if (reverseTemplate(definition.source.url, parsed.href) === "unsupported") {
    return fail(
      `"${definition.name}" cannot take a URL: declare "urlPattern", or a "url" input, or use a source URL template made of simple expressions`,
    );
  }
  return fail(
    `"${safe}" does not match the source URL template of "${definition.name}" (${definition.source.url})`,
  );
}

/**
 * Reverse-matches an RFC 6570 template against a URL. Supports literals and
 * `{var}`, `{+var}`, `{#var}`, `{/var}`, `{.var}`, `{?a,b}`, `{&c}` with
 * plain variables (no `*` explode or `:n` prefix, which are not reversible).
 */
function reverseTemplate(
  template: string,
  url: string,
): Record<string, unknown> | undefined | "unsupported" {
  let parts: readonly TemplatePart[];
  try {
    parts = parseUriTemplate(template).parts;
  } catch {
    return "unsupported";
  }
  let regex = "";
  let literalQuery = false;
  const captured: string[] = [];
  const queryNames: string[] = [];

  for (const part of parts) {
    if (typeof part === "string") {
      regex += escapeRegex(part);
      if (part.includes("?")) literalQuery = true;
      continue;
    }
    if (part.variables.some((spec) => spec.explode || spec.prefix !== undefined))
      return "unsupported";
    const names = part.variables.map((spec) => spec.name);
    const segment = literalQuery ? "[^&#]*" : "[^/?#]*";
    switch (part.operator) {
      case "":
        if (names.length !== 1) return "unsupported";
        regex += `(${segment})`;
        captured.push(names[0]!);
        break;
      case "+":
        if (names.length !== 1) return "unsupported";
        regex += "(.*?)";
        captured.push(names[0]!);
        break;
      case "#":
        if (names.length !== 1) return "unsupported";
        regex += "(?:#(.*))?";
        captured.push(names[0]!);
        break;
      case "/":
        for (const name of names) {
          regex += "(?:/([^/?#]*))?";
          captured.push(name);
        }
        break;
      case ".":
        for (const name of names) {
          regex += "(?:\\.([^/?#.]*))?";
          captured.push(name);
        }
        break;
      case "?":
      case "&":
        queryNames.push(...names);
        break;
      default:
        return "unsupported";
    }
  }
  if (
    captured.length === 0 &&
    queryNames.length === 0 &&
    parts.every((part) => typeof part === "string")
  ) {
    // A fixed URL: it matches itself.
    return normalizeTemplateLiteral(template) === url ? {} : undefined;
  }
  const match = new RegExp(`^${regex}${literalQuery ? "(?:[&#].*)?" : "(?:[?#].*)?"}$`).exec(url);
  if (!match) return undefined;

  const values: Record<string, unknown> = {};
  captured.forEach((name, index) => {
    const value = match[index + 1];
    if (value !== undefined && value !== "") setOwn(values, name, decode(value));
  });
  if (queryNames.length > 0) {
    const params = new URL(url).searchParams;
    for (const name of queryNames) {
      const value = params.get(name);
      if (value !== null) setOwn(values, name, value);
    }
  }
  return values;
}

function normalizeTemplateLiteral(template: string): string {
  try {
    return new URL(template).href;
  } catch {
    return template;
  }
}

/** Converts URL-derived strings to the scalar type their input property declares. */
function coerce(
  values: Record<string, unknown>,
  schema: JsonSchema | undefined,
): Record<string, unknown> {
  const properties = (schema?.properties ?? {}) as Record<string, { type?: unknown }>;
  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(values)) {
    const property = Object.hasOwn(properties, name) ? properties[name] : undefined;
    const types = property?.type === undefined ? [] : ([] as unknown[]).concat(property.type);
    let converted: unknown = value;
    if (typeof value === "string" && !types.includes("string")) {
      if (types.includes("integer") && /^[-+]?\d+$/.test(value)) converted = Number(value);
      else if (types.includes("number") && value.trim() !== "" && Number.isFinite(Number(value)))
        converted = Number(value);
      else if (types.includes("boolean") && (value === "true" || value === "false"))
        converted = value === "true";
    }
    setOwn(result, name, converted);
  }
  return result;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
