/**
 * Inputs from the command line: `--inputs <json|@file>`, then each
 * `--input key=value` (typed by the definition's inputs schema) or
 * `--input key:=<json>` (always JSON).
 */
import type { JsonSchema, ScraperDefinition } from "@scrapeloom/core";
import { type Options, text, list, flag, UsageError, type Values } from "./args.ts";
import type { Io } from "./io.ts";

export const INPUT_OPTIONS: Options = {
  input: {
    type: "string",
    short: "i",
    multiple: true,
    value: "key=value",
    help: 'An input value. Typed by the inputs schema (numbers, booleans, arrays and objects are parsed as JSON); "key:=<json>" always parses JSON.',
  },
  inputs: {
    type: "string",
    value: "json|@file",
    help: "All inputs as a JSON object, inline or from a file (@inputs.json). --input values override it.",
  },
  url: {
    type: "string",
    short: "u",
    value: "url",
    help: "A page URL turned into inputs (urlPattern, a url input, or the source URL template).",
  },
  example: {
    type: "boolean",
    help: "Use the definition's exampleInputs (or exampleUrl), as health checks do.",
  },
};

/** Reads `@file` arguments; anything else is returned as is. */
export async function readArgument(io: Io, value: string): Promise<string> {
  if (value === "@-") return io.readStdin();
  return value.startsWith("@") ? io.readFile(value.slice(1)) : value;
}

function parseJson(raw: string, what: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new UsageError(`${what} is not valid JSON: ${(error as Error).message}`);
  }
}

/** Whether the schema wants a non-string JSON value for this property. */
function wantsJson(schema: JsonSchema | boolean | undefined): boolean {
  if (!schema || typeof schema !== "object") return false;
  const types = ([] as unknown[]).concat(schema.type ?? []);
  if (types.length > 0) return !types.includes("string");
  return schema.enum !== undefined && schema.enum.some((value) => typeof value !== "string");
}

export interface InputSelection {
  inputs?: Record<string, unknown>;
  url?: string;
}

export async function selectInputs(
  io: Io,
  values: Values,
  definition: ScraperDefinition,
): Promise<InputSelection> {
  const pairs = list(values, "input");
  const raw = text(values, "inputs");
  const url = text(values, "url");
  const example = flag(values, "example");

  if (example && (pairs.length > 0 || raw !== undefined || url !== undefined)) {
    throw new UsageError("--example cannot be combined with --input, --inputs, or --url");
  }
  if (example) {
    if (definition.exampleInputs) return { inputs: definition.exampleInputs };
    if (definition.exampleUrl) return { url: definition.exampleUrl };
    throw new UsageError(`"${definition.name}" has no exampleInputs or exampleUrl`);
  }

  let inputs: Record<string, unknown> | undefined;
  if (raw !== undefined) {
    const value = parseJson(await readArgument(io, raw), "--inputs");
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new UsageError("--inputs must be a JSON object");
    }
    inputs = value as Record<string, unknown>;
  }
  const properties =
    typeof definition.inputs === "object" ? (definition.inputs.properties ?? {}) : {};
  for (const pair of pairs) {
    const json = /^([^=:]+):=([\s\S]*)$/.exec(pair);
    const plain = json ? null : /^([^=]+)=([\s\S]*)$/.exec(pair);
    if (!json && !plain) throw new UsageError(`--input "${pair}" must be key=value or key:=json`);
    const [, key, value] = (json ?? plain)!;
    inputs ??= {};
    inputs[key!] =
      json || wantsJson(properties[key!]) ? parseJson(value!, `--input ${key}`) : value;
  }
  return { ...(inputs ? { inputs } : {}), ...(url !== undefined ? { url } : {}) };
}
