/**
 * RFC 6570 URI Template (Level 4) parser and expander.
 *
 * https://www.rfc-editor.org/rfc/rfc6570
 *
 * Parsing is strict: malformed expressions, reserved operators, invalid
 * variable names and out-of-range prefix modifiers are rejected with a
 * {@link ScraperTemplateError}. Applying a prefix modifier to a list or
 * associative array is an error, as recommended by RFC 6570 §2.4.1.
 *
 * Verified against the official uritemplate-test suite
 * (https://github.com/uri-templates/uritemplate-test), including the
 * extended and negative tests.
 */
import { ScraperTemplateError } from "../errors/index.ts";

interface OperatorSpec {
  first: string;
  sep: string;
  named: boolean;
  ifemp: string;
  /** Allow reserved characters and pct-encoded triplets (U+R). */
  reserved: boolean;
}

const OPERATORS: Record<string, OperatorSpec> = {
  "": { first: "", sep: ",", named: false, ifemp: "", reserved: false },
  "+": { first: "", sep: ",", named: false, ifemp: "", reserved: true },
  "#": { first: "#", sep: ",", named: false, ifemp: "", reserved: true },
  ".": { first: ".", sep: ".", named: false, ifemp: "", reserved: false },
  "/": { first: "/", sep: "/", named: false, ifemp: "", reserved: false },
  ";": { first: ";", sep: ";", named: true, ifemp: "", reserved: false },
  "?": { first: "?", sep: "&", named: true, ifemp: "=", reserved: false },
  "&": { first: "&", sep: "&", named: true, ifemp: "=", reserved: false },
};

/** Operators reserved by RFC 6570 for future extensions. */
const RESERVED_OPERATORS = new Set(["=", ",", "!", "@", "|"]);

/** varname = varchar *( ["."] varchar ); varchar = ALPHA / DIGIT / "_" / pct-encoded */
const VARNAME = /^(?:[A-Za-z0-9_]|%[0-9A-Fa-f]{2})+(?:\.(?:[A-Za-z0-9_]|%[0-9A-Fa-f]{2})+)*$/;
const PREFIX = /^[1-9][0-9]{0,3}$/;

export interface VariableSpec {
  name: string;
  explode: boolean;
  /** Prefix length (1-9999) when a `:n` modifier is present. */
  prefix?: number;
}

export interface TemplateExpression {
  operator: string;
  variables: VariableSpec[];
}

export type TemplatePart = string | TemplateExpression;

/** A parsed, validated URI Template. */
export interface UriTemplate {
  readonly template: string;
  readonly parts: readonly TemplatePart[];
  /** Every variable name referenced by the template, in order, without duplicates. */
  readonly variables: readonly string[];
  expand(variables: Readonly<Record<string, unknown>>): string;
}

const cache = new Map<string, UriTemplate>();

/** Parses (and caches) a URI Template, throwing {@link ScraperTemplateError} on syntax errors. */
export function parseUriTemplate(template: string): UriTemplate {
  const cached = cache.get(template);
  if (cached) return cached;

  const parts: TemplatePart[] = [];
  let literal = "";
  let index = 0;

  while (index < template.length) {
    const character = template[index]!;

    if (character === "}") {
      throw new ScraperTemplateError(`Unmatched "}" in URI template at offset ${index}`, template, {
        position: index,
      });
    }

    if (character !== "{") {
      literal += character;
      index++;
      continue;
    }

    const close = template.indexOf("}", index + 1);
    const nextOpen = template.indexOf("{", index + 1);
    if (close === -1 || (nextOpen !== -1 && nextOpen < close)) {
      throw new ScraperTemplateError(
        `Unclosed expression in URI template at offset ${index}`,
        template,
        { position: index },
      );
    }

    if (literal) {
      parts.push(validateLiteral(literal, template, index - literal.length));
      literal = "";
    }

    parts.push(parseExpression(template.slice(index + 1, close), template, index));
    index = close + 1;
  }

  if (literal) parts.push(validateLiteral(literal, template, template.length - literal.length));

  const names: string[] = [];
  for (const part of parts) {
    if (typeof part === "string") continue;
    for (const variable of part.variables) {
      if (!names.includes(variable.name)) names.push(variable.name);
    }
  }

  const parsed: UriTemplate = {
    template,
    parts,
    variables: names,
    expand: (variables) => expandParts(parts, variables, template),
  };

  if (cache.size > 500) cache.clear();
  cache.set(template, parsed);
  return parsed;
}

/** Parses and expands a URI Template in one step. */
export function expandUriTemplate(
  template: string,
  variables: Readonly<Record<string, unknown>>,
): string {
  return parseUriTemplate(template).expand(variables);
}

function parseExpression(body: string, template: string, offset: number): TemplateExpression {
  if (body.length === 0) {
    throw new ScraperTemplateError(
      `Empty expression in URI template at offset ${offset}`,
      template,
      {
        position: offset,
      },
    );
  }

  let operator = "";
  let list = body;
  const first = body[0]!;

  if (first in OPERATORS && first !== "") {
    operator = first;
    list = body.slice(1);
  } else if (RESERVED_OPERATORS.has(first)) {
    throw new ScraperTemplateError(
      `Reserved operator "${first}" in URI template at offset ${offset}`,
      template,
      { position: offset },
    );
  }

  const variables = list.split(",").map((spec): VariableSpec => {
    let name = spec;
    let explode = false;
    let prefix: number | undefined;

    if (name.endsWith("*")) {
      explode = true;
      name = name.slice(0, -1);
    }

    const colon = name.indexOf(":");
    if (colon !== -1) {
      if (explode) {
        throw new ScraperTemplateError(
          `A variable cannot have both a prefix and an explode modifier: "{${body}}"`,
          template,
          { position: offset },
        );
      }
      const length = name.slice(colon + 1);
      if (!PREFIX.test(length)) {
        throw new ScraperTemplateError(
          `Invalid prefix modifier ":${length}" in "{${body}}" (must be 1-9999)`,
          template,
          { position: offset },
        );
      }
      prefix = Number(length);
      name = name.slice(0, colon);
    }

    if (!VARNAME.test(name)) {
      throw new ScraperTemplateError(
        `Invalid variable name "${name}" in "{${body}}" at offset ${offset}`,
        template,
        { position: offset },
      );
    }

    return prefix === undefined ? { name, explode } : { name, explode, prefix };
  });

  return { operator, variables };
}

/**
 * RFC 6570 §2.1: literals exclude CTL, SP, DQUOTE, "<", ">", "\", "^", "`",
 * "{", "|", "}". The RFC grammar also excludes "'", but the official test
 * suite (and common practice) accept it as the reserved sub-delim it is.
 */
function validateLiteral(literal: string, template: string, offset: number): string {
  for (let index = 0; index < literal.length; index++) {
    const character = literal[index]!;
    const code = character.charCodeAt(0);
    const invalid = code <= 0x20 || code === 0x7f || `"<>\\^\`{|}`.includes(character);
    if (invalid) {
      throw new ScraperTemplateError(
        `Invalid literal character ${JSON.stringify(character)} in URI template at offset ${offset + index}`,
        template,
        { position: offset + index },
      );
    }
    if (character === "%" && !/^%[0-9A-Fa-f]{2}/.test(literal.slice(index))) {
      throw new ScraperTemplateError(
        `Invalid percent-encoding in URI template literal at offset ${offset + index}`,
        template,
        { position: offset + index },
      );
    }
  }
  // Literals may contain non-ASCII characters, which must be pct-encoded.
  return encode(literal, true);
}

function expandParts(
  parts: readonly TemplatePart[],
  variables: Readonly<Record<string, unknown>>,
  template: string,
): string {
  let result = "";
  for (const part of parts) {
    result += typeof part === "string" ? part : expandExpression(part, variables, template);
  }
  return result;
}

function expandExpression(
  expression: TemplateExpression,
  variables: Readonly<Record<string, unknown>>,
  template: string,
): string {
  const op = OPERATORS[expression.operator]!;
  const expanded: string[] = [];

  for (const spec of expression.variables) {
    const value = Object.hasOwn(variables, spec.name) ? variables[spec.name] : undefined;
    const result = expandVariable(spec, value, op, template);
    if (result !== undefined) expanded.push(result);
  }

  return expanded.length === 0 ? "" : op.first + expanded.join(op.sep);
}

function expandVariable(
  spec: VariableSpec,
  value: unknown,
  op: OperatorSpec,
  template: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;

  const name = spec.name;

  if (Array.isArray(value)) {
    const items = value.filter((item) => item !== undefined && item !== null).map(scalarToString);
    if (items.length === 0) return undefined;
    assertNoPrefix(spec, template);

    if (!spec.explode) {
      const joined = items.map((item) => encode(item, op.reserved)).join(",");
      return op.named ? `${name}=${joined}` : joined;
    }

    return items
      .map((item) => {
        const encoded = encode(item, op.reserved);
        if (!op.named) return encoded;
        return encoded === "" ? name + op.ifemp : `${name}=${encoded}`;
      })
      .join(op.sep);
  }

  if (typeof value === "object" && !(value instanceof Date) && !(value instanceof URL)) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined && item !== null)
      .map(([key, item]) => [key, scalarToString(item)] as const);
    if (entries.length === 0) return undefined;
    assertNoPrefix(spec, template);

    if (!spec.explode) {
      const joined = entries
        .map(([key, item]) => `${encode(key, op.reserved)},${encode(item, op.reserved)}`)
        .join(",");
      return op.named ? `${name}=${joined}` : joined;
    }

    return entries
      .map(([key, item]) => {
        const encodedKey = encode(key, op.reserved);
        const encoded = encode(item, op.reserved);
        if (op.named && encoded === "") return encodedKey + op.ifemp;
        return `${encodedKey}=${encoded}`;
      })
      .join(op.sep);
  }

  let string = scalarToString(value);
  // RFC 6570 §2.4.1: prefix lengths count Unicode characters (code points), not UTF-16 units.
  if (spec.prefix !== undefined) string = Array.from(string).slice(0, spec.prefix).join("");
  const encoded = encode(string, op.reserved);

  if (!op.named) return encoded;
  return encoded === "" ? name + op.ifemp : `${name}=${encoded}`;
}

function assertNoPrefix(spec: VariableSpec, template: string): void {
  if (spec.prefix !== undefined) {
    throw new ScraperTemplateError(
      `Prefix modifier ":${spec.prefix}" cannot be applied to list or object variable "${spec.name}"`,
      template,
      { code: "TEMPLATE_EXPANSION_FAILED" },
    );
  }
}

function scalarToString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;
const RESERVED = /[:/?#[\]@!$&'()*+,;=]/;

/**
 * Percent-encodes a string as UTF-8. Unreserved characters are always kept;
 * with `allowReserved`, reserved characters and existing pct-encoded triplets
 * are kept as well (U+R in RFC 6570 §1.5).
 */
function encode(value: string, allowReserved: boolean): string {
  let result = "";
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;

    if (UNRESERVED.test(character)) {
      result += character;
      continue;
    }

    if (allowReserved) {
      if (RESERVED.test(character)) {
        result += character;
        continue;
      }
      if (character === "%" && /^%[0-9A-Fa-f]{2}/.test(value.slice(index, index + 3))) {
        result += value.slice(index, index + 3);
        index += 2;
        continue;
      }
    }

    // Encode the full code point (handles surrogate pairs).
    const codePoint = value.codePointAt(index)!;
    const char = String.fromCodePoint(codePoint);
    if (char.length === 2) index++;
    for (const byte of new TextEncoder().encode(char)) {
      result += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return result;
}
