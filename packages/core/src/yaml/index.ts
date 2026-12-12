/**
 * `@scrapeloom/core/yaml` — load scraper definitions from JSON or YAML text.
 *
 * Requires the optional peer dependency `yaml` (`npm install yaml`); the main
 * `@scrapeloom/core` entry never imports it.
 *
 * ```ts
 * import { readFile } from "node:fs/promises";
 * import { run } from "@scrapeloom/core";
 * import { parseDefinition } from "@scrapeloom/core/yaml";
 *
 * const definition = parseDefinition(await readFile("product.yaml", "utf8"));
 * const product = await run(definition, { inputs: { url: "https://shop.example/p/1" } });
 * ```
 *
 * YAML is read with the YAML 1.2 core schema, so it produces exactly the data
 * a JSON definition can hold: `2024-01-01`, `yes`, and `on` stay strings.
 */
import {
  type Document,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  type ParseOptions,
  parseDocument,
  Scalar,
  type DocumentOptions,
  type SchemaOptions,
  type YAMLMap,
} from "yaml";
import { validateDefinition } from "../definition/compile.ts";
import { type DefinitionIssue, errorMessage, ScraperDefinitionError } from "../errors/index.ts";
import { parsePointer } from "../extract/json-pointer.ts";
import type { ScraperDefinition } from "../types/definition.ts";

/** A text format a scraper definition can be written in. */
export type DefinitionFormat = "json" | "yaml";

export interface ParseDefinitionOptions {
  /**
   * The format of `text`. Default: detected — `json` when the text starts with
   * `{` (ignoring a byte order mark and whitespace), `yaml` otherwise.
   */
  format?: DefinitionFormat;
}

/** Location of an issue in the definition text (1-based). */
interface Position {
  line: number;
  column: number;
}

const YAML_OPTIONS: ParseOptions & DocumentOptions & SchemaOptions = {
  // YAML 1.2 core schema: only JSON-compatible scalars (no timestamps, no
  // `yes`/`no` booleans, no sexagesimal numbers).
  schema: "core",
  version: "1.2",
  // Explicit YAML 1.1 tags (`!!timestamp`, `!!binary`, `!!set`, ...) would
  // produce non-JSON values; leave them unresolved so they are reported.
  resolveKnownTags: false,
  // `<<` merge keys are a common way to share settings between sources.
  merge: true,
  // Mapping keys are always strings, as in JSON; collection keys are errors.
  stringKeys: true,
  // Duplicate keys are errors (JSON.parse would silently keep the last one).
  uniqueKeys: true,
  prettyErrors: false,
};

/**
 * Parses a scraper definition from JSON or YAML text and validates it with
 * `validateDefinition()`.
 *
 * Throws a {@link ScraperDefinitionError} (code `INVALID_DEFINITION`) when the
 * text is not well-formed or the definition is invalid. Its `issues` carry the
 * JSON Pointer of each problem and, when known, its `line` and `column`.
 *
 * In YAML: anchors and aliases are expanded into independent copies (at most
 * 100 aliases), `<<` merge keys are supported, duplicate keys are errors,
 * and tags other than the core schema's (`!!str`, `!!int`, `!!map`, ...) are
 * errors. Comments are ignored. Only a single document is allowed.
 */
export function parseDefinition(
  text: string,
  options: ParseDefinitionOptions = {},
): ScraperDefinition {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const format = options.format ?? detectFormat(source);
  const label = format === "json" ? "JSON" : "YAML";

  let data: unknown;
  let document: ParsedYaml | undefined;
  if (format === "json") {
    try {
      data = JSON.parse(source);
    } catch (error) {
      const message = errorMessage(error);
      throw syntaxError(label, [
        {
          pointer: "",
          // The position is reported as `line`/`column` instead.
          message: message.replace(/ at position \d+(?: \(line \d+ column \d+\))?/, ""),
          ...jsonErrorPosition(message, source),
        },
      ]);
    }
  } else {
    document = parseYaml(source);
    const problems = [...document.doc.errors, ...document.doc.warnings];
    if (problems.length > 0) {
      throw syntaxError(
        label,
        problems.map((problem) => ({
          pointer: "",
          message: problem.message,
          ...position(document!.lines, problem.pos[0]),
        })),
      );
    }
    try {
      data = document.doc.toJS({ maxAliasCount: 100 });
    } catch (error) {
      throw syntaxError(label, [{ pointer: "", message: errorMessage(error) }]);
    }
  }

  let issues: DefinitionIssue[];
  try {
    data = clone(data, "", new Set());
    issues = validateDefinition(data);
  } catch (error) {
    if (!(error instanceof RecursiveAliasError)) throw error;
    issues = [
      { pointer: error.pointer, message: "A recursive alias cannot be represented as JSON" },
    ];
  }
  if (issues.length > 0) {
    // Locations come from a lenient YAML parse (JSON is YAML), only when needed.
    const located = document ?? parseYaml(source, { uniqueKeys: false });
    if (located.doc.errors.length === 0) {
      issues = issues.map((issue) => ({ ...issue, ...locate(located, issue.pointer) }));
    }
    const name =
      data && typeof data === "object" && typeof (data as { name?: unknown }).name === "string"
        ? (data as { name: string }).name
        : "(unnamed)";
    throw new ScraperDefinitionError(
      `Invalid scraper definition "${name}" (${label}): ${summarize(issues)}`,
      issues,
      { scraper: name },
    );
  }
  return data as ScraperDefinition;
}

function detectFormat(text: string): DefinitionFormat {
  return text.trimStart().startsWith("{") ? "json" : "yaml";
}

interface ParsedYaml {
  doc: Document.Parsed;
  lines: LineCounter;
}

function parseYaml(text: string, overrides: Partial<typeof YAML_OPTIONS> = {}): ParsedYaml {
  const lines = new LineCounter();
  const doc = parseDocument(text, { ...YAML_OPTIONS, ...overrides, lineCounter: lines });
  return { doc, lines };
}

function syntaxError(label: string, issues: DefinitionIssue[]): ScraperDefinitionError {
  return new ScraperDefinitionError(
    `Invalid ${label} in scraper definition: ${summarize(issues)}`,
    issues,
  );
}

function summarize(issues: readonly DefinitionIssue[]): string {
  const summary = issues
    .slice(0, 8)
    .map((issue) => {
      const at = issue.line === undefined ? "" : ` (line ${issue.line}, column ${issue.column})`;
      return issue.pointer ? `${issue.pointer}${at}: ${issue.message}` : `${issue.message}${at}`;
    })
    .join("; ");
  return issues.length > 8 ? `${summary} (+${issues.length - 8} more)` : summary;
}

function position(lines: LineCounter, offset: number | undefined): Position | undefined {
  if (offset === undefined) return undefined;
  const { line, col } = lines.linePos(offset);
  return { line, column: col };
}

/** Line and column of a `JSON.parse` syntax error, from its message. */
function jsonErrorPosition(message: string, text: string): Position | undefined {
  const lineColumn = /\(line (\d+) column (\d+)\)/.exec(message);
  if (lineColumn) return { line: Number(lineColumn[1]), column: Number(lineColumn[2]) };
  const offset = /at position (\d+)/.exec(message);
  if (!offset) return undefined;
  const before = text.slice(0, Number(offset[1]));
  const lineStart = before.lastIndexOf("\n") + 1;
  return { line: before.split("\n").length, column: before.length - lineStart + 1 };
}

class RecursiveAliasError extends Error {
  constructor(public readonly pointer: string) {
    super("recursive alias");
  }
}

/**
 * Copies parsed data so every alias becomes an independent value (definitions
 * are plain JSON trees), rejecting recursive aliases.
 */
function clone(value: unknown, pointer: string, ancestors: Set<object>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) throw new RecursiveAliasError(pointer);
  ancestors.add(value);
  const copy = Array.isArray(value)
    ? value.map((item, index) => clone(item, `${pointer}/${index}`, ancestors))
    : Object.getPrototypeOf(value) === Object.prototype
      ? Object.fromEntries(
          Object.entries(value).map(([key, item]) => [
            key,
            clone(item, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, ancestors),
          ]),
        )
      : value;
  ancestors.delete(value);
  return copy;
}

/**
 * Finds the position of the YAML node at a JSON Pointer: the key of a mapping
 * entry or the start of a sequence item. Falls back to the nearest ancestor.
 */
function locate({ doc, lines }: ParsedYaml, pointer: string): Position | undefined {
  let node: unknown = doc.contents;
  let offset: number | undefined;
  for (const token of parsePointer(pointer)) {
    node = resolveAlias(doc, node);
    if (isMap(node)) {
      const pair = findPair(doc, node, token, new Set());
      if (!pair) break;
      offset = rangeStart(pair.key) ?? rangeStart(pair.value);
      node = pair.value;
    } else if (isSeq(node) && /^(?:0|[1-9]\d*)$/.test(token)) {
      const item = node.items[Number(token)];
      if (item === undefined) break;
      offset = rangeStart(item);
      node = item;
    } else break;
  }
  return position(lines, offset);
}

function findPair(
  doc: Document.Parsed,
  map: YAMLMap,
  key: string,
  visited: Set<unknown>,
): { key: unknown; value: unknown } | undefined {
  if (visited.has(map)) return undefined;
  visited.add(map);
  const direct = map.items.find((pair) => isScalar(pair.key) && String(pair.key.value) === key);
  if (direct) return direct;
  // Keys merged in with `<<: *anchor` or `<<: [*a, *b]`.
  for (const pair of map.items) {
    if (!isMergeKey(pair.key)) continue;
    const source = resolveAlias(doc, pair.value);
    const sources = isSeq(source) ? source.items.map((item) => resolveAlias(doc, item)) : [source];
    for (const candidate of sources) {
      const found = isMap(candidate) ? findPair(doc, candidate, key, visited) : undefined;
      if (found) return found;
    }
  }
  return undefined;
}

/** A plain (unquoted) `<<` key, which `merge` treats as a merge key. */
function isMergeKey(key: unknown): boolean {
  if (!isScalar(key) || (key.type !== undefined && key.type !== Scalar.PLAIN)) return false;
  const value: unknown = key.value;
  return value === "<<" || (typeof value === "symbol" && value.description === "<<");
}

function resolveAlias(doc: Document.Parsed, node: unknown): unknown {
  return isAlias(node) ? node.resolve(doc) : node;
}

function rangeStart(node: unknown): number | undefined {
  return (node as { range?: [number, number, number] } | null)?.range?.[0];
}
