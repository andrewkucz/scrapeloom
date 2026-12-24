/**
 * Writing results: pretty JSON by default, or compact JSON, NDJSON, or YAML,
 * to stdout or a file.
 */
import { stringify as stringifyYaml } from "yaml";
import { choice, type Context, type Options, text, type Values } from "./args.ts";

export type OutputFormat = "json" | "compact" | "ndjson" | "yaml";

export const OUTPUT_OPTIONS: Options = {
  output: {
    type: "string",
    short: "o",
    value: "file",
    help: "Write the result to a file instead of stdout.",
  },
  format: {
    type: "string",
    short: "f",
    value: "json|compact|ndjson|yaml",
    help: "Result format: indented JSON (default), one-line JSON, one line per array item, or YAML.",
  },
};

const FORMATS = ["json", "compact", "ndjson", "yaml"] as const;

export function serialize(value: unknown, format: OutputFormat): string {
  switch (format) {
    case "compact":
      return `${JSON.stringify(value) ?? "null"}\n`;
    case "ndjson":
      return Array.isArray(value)
        ? value.map((item) => `${JSON.stringify(item) ?? "null"}\n`).join("")
        : `${JSON.stringify(value) ?? "null"}\n`;
    case "yaml":
      return stringifyYaml(value, { lineWidth: 0 });
    default:
      return `${JSON.stringify(value, null, 2) ?? "null"}\n`;
  }
}

export function outputFormat(values: Values, fallback: OutputFormat = "json"): OutputFormat {
  return choice(values, "format", FORMATS) ?? fallback;
}

/** Writes a result as `--format` to `--output` or stdout. */
export async function emit(
  context: Context,
  values: Values,
  value: unknown,
  fallback: OutputFormat = "json",
): Promise<void> {
  await write(context, values, serialize(value, outputFormat(values, fallback)));
}

/** Writes text to `--output` or stdout. */
export async function write(context: Context, values: Values, content: string): Promise<void> {
  const path = text(values, "output");
  if (path === undefined) {
    context.io.stdout(content);
    return;
  }
  await context.io.writeFile(path, content);
  context.info(context.color.dim(`Wrote ${path}`));
}

/** Whether a human-readable report is wanted (no --json, and no --format). */
export const human = (values: Values) => values.json !== true && values.format === undefined;

export const JSON_OPTION: Options = {
  json: {
    type: "boolean",
    help: "Print the full result as JSON instead of a human-readable summary.",
  },
};
