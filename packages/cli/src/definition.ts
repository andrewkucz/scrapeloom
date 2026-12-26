/**
 * Resolving a definition argument. In order:
 *
 * 1. `-`: JSON or YAML read from standard input.
 * 2. Inline text: an argument starting with `{` is JSON; one with a line
 *    break (and no such file) is YAML.
 * 3. `curated:<name>`: a definition from `@scrapeloom/definitions`
 *    (`curated:*` is all of them, where several definitions are accepted).
 * 4. An `http://` or `https://` URL: fetched (a shared Scrape Weaver
 *    definition, a raw file in a repository). The content type or the URL's
 *    extension says JSON or YAML; otherwise it is detected from the content.
 * 5. A file path: `.yaml`/`.yml` is YAML, `.json` is JSON, anything else is
 *    detected from its content.
 * 6. A bare curated name (`npm-package`) when no such file exists.
 */
import type { ScraperDefinition } from "@scrapeloom/core";
import { type DefinitionFormat, parseDefinition } from "@scrapeloom/core/yaml";
import { definitions, getDefinition } from "@scrapeloom/definitions";
import { UsageError } from "./args.ts";
import type { Io } from "./io.ts";

export interface LoadedDefinition {
  definition: ScraperDefinition;
  /** Where it came from, for messages: a path, a URL, `stdin`, `inline`, or `curated:<name>`. */
  label: string;
  /** The text it was parsed from (`undefined` for curated definitions). */
  text?: string;
  format: DefinitionFormat;
}

/** The raw text of a definition argument, before parsing. */
export interface DefinitionText {
  label: string;
  text: string;
  format?: DefinitionFormat;
}

export type DefinitionSource = DefinitionText | { label: string; curated: ScraperDefinition };

const CURATED = "curated:";

function curatedNames(): string[] {
  return Object.keys(definitions).sort();
}

function curated(name: string): ScraperDefinition {
  const definition = getDefinition(name);
  if (!definition) {
    throw new UsageError(
      `No curated definition named "${name}". Run "scrapeloom definitions" to list them.`,
    );
  }
  return definition as ScraperDefinition;
}

function formatOfPath(path: string): DefinitionFormat | undefined {
  if (/\.ya?ml$/i.test(path)) return "yaml";
  if (/\.json$/i.test(path)) return "json";
  return undefined;
}

function formatOfContentType(contentType: string | null): DefinitionFormat | undefined {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (/[/+]json$/.test(type)) return "json";
  if (/[/+-]yaml$/.test(type)) return "yaml";
  return undefined;
}

async function fetchDefinition(io: Io, url: string): Promise<DefinitionText> {
  let response: Response;
  try {
    response = await io.fetch(url, {
      headers: { accept: "application/json, application/yaml, text/yaml;q=0.9, */*;q=0.1" },
    });
  } catch (error) {
    throw new UsageError(
      `Could not fetch the definition at ${url}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!response.ok) {
    throw new UsageError(`Could not fetch the definition at ${url}: HTTP ${response.status}`);
  }
  const format =
    formatOfContentType(response.headers.get("content-type")) ??
    formatOfPath(new URL(url).pathname);
  return { label: url, text: await response.text(), ...(format ? { format } : {}) };
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Reads a definition argument (and expands `curated:*`), without parsing it. */
export async function readDefinitionSources(io: Io, argument: string): Promise<DefinitionSource[]> {
  if (argument === "-") return [{ label: "stdin", text: await io.readStdin() }];
  const trimmed = argument.trimStart();
  if (trimmed.startsWith("{")) return [{ label: "inline", text: argument, format: "json" }];
  if (argument.startsWith(CURATED)) {
    const name = argument.slice(CURATED.length);
    const names = name === "*" ? curatedNames() : [name];
    return names.map((n) => ({ label: `${CURATED}${n}`, curated: curated(n) }));
  }
  if (/^https?:\/\//i.test(argument)) return [await fetchDefinition(io, argument)];
  try {
    const format = formatOfPath(argument);
    return [{ label: argument, text: await io.readFile(argument), ...(format ? { format } : {}) }];
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  if (argument.includes("\n")) return [{ label: "inline", text: argument, format: "yaml" }];
  if (getDefinition(argument)) {
    return [{ label: `${CURATED}${argument}`, curated: curated(argument) }];
  }
  throw new UsageError(
    `Definition "${argument}" is not a file, a URL, inline JSON/YAML, or a curated definition name.`,
  );
}

/** Parses and validates one definition source (throws `ScraperDefinitionError`). */
export function parseSource(source: DefinitionSource): LoadedDefinition {
  if ("curated" in source) {
    return { definition: source.curated, label: source.label, format: "json" };
  }
  const definition = parseDefinition(source.text, source.format ? { format: source.format } : {});
  const format =
    source.format ??
    (source.text
      .replace(/^\uFEFF/, "")
      .trimStart()
      .startsWith("{")
      ? "json"
      : "yaml");
  return { definition, label: source.label, text: source.text, format };
}

/** Loads exactly one definition. */
export async function loadDefinition(io: Io, argument: string): Promise<LoadedDefinition> {
  const sources = await readDefinitionSources(io, argument);
  if (sources.length !== 1) {
    throw new UsageError(
      `"${argument}" names ${sources.length} definitions; this command takes one`,
    );
  }
  return parseSource(sources[0]!);
}
