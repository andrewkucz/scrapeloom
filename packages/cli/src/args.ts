/**
 * Command and option specs, parsed with `node:util` `parseArgs`, and the
 * help text generated from them.
 */
import { parseArgs } from "node:util";
import type { Io } from "./io.ts";

export class UsageError extends Error {
  constructor(
    message: string,
    readonly command?: string,
  ) {
    super(message);
    this.name = "UsageError";
  }
}

export interface OptionSpec {
  type: "string" | "boolean";
  short?: string;
  multiple?: boolean;
  /** Shown in help as `--name <value>`. */
  value?: string;
  /** For booleans that default to true: documented as `--no-<name>`, and `help` describes that. */
  default?: boolean;
  help: string;
}

export type Options = Record<string, OptionSpec>;

export type Values = Record<string, string | boolean | string[] | undefined>;

export interface Parsed {
  values: Values;
  positionals: string[];
}

export interface Command {
  name: string;
  /** One line, for the command list. */
  summary: string;
  /** e.g. `<definition> [options]`. */
  usage: string;
  /** Paragraphs shown under the usage line. */
  description?: string;
  /** Option groups, in help order. */
  options: [group: string, options: Options][];
  examples?: string[];
  run(context: Context, args: Parsed): Promise<number>;
}

export interface Context {
  io: Io;
  /** Prints a line to stderr unless `--quiet`. */
  info(message: string): void;
  /** Prints a warning to stderr unless `--quiet`. */
  warn(message: string): void;
  color: Colors;
}

export interface Colors {
  bold: (text: string) => string;
  dim: (text: string) => string;
  red: (text: string) => string;
  green: (text: string) => string;
  yellow: (text: string) => string;
  cyan: (text: string) => string;
}

export const GLOBAL_OPTIONS: Options = {
  help: { type: "boolean", short: "h", help: "Show help for the command." },
  quiet: { type: "boolean", short: "q", help: "Print only results: no warnings or progress." },
  color: {
    type: "boolean",
    default: true,
    help: "Never color the output. Colors are on when stdout is a terminal and NO_COLOR is unset (FORCE_COLOR forces them).",
  },
};

export function parse(command: Command, argv: string[]): Parsed {
  const specs: Options = Object.assign({}, GLOBAL_OPTIONS, ...command.options.map(([, o]) => o));
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: Object.fromEntries(
        Object.entries(specs).map(([name, spec]) => [
          name,
          {
            type: spec.type,
            ...(spec.short ? { short: spec.short } : {}),
            ...(spec.multiple ? { multiple: true } : {}),
          },
        ]),
      ),
      allowPositionals: true,
      allowNegative: true,
      strict: true,
    });
    return { values: values as Values, positionals };
  } catch (error) {
    throw new UsageError(
      (error instanceof Error ? error.message : String(error))
        .replace(/^\w+: /, "")
        // Node's hint about "--" is noise for a typo'd option.
        .replace(/\. To specify a positional argument[\s\S]*$/, ""),
      command.name,
    );
  }
}

// ---------------------------------------------------------------------------
// Typed accessors
// ---------------------------------------------------------------------------

export const flag = (values: Values, name: string, fallback = false): boolean =>
  typeof values[name] === "boolean" ? (values[name] as boolean) : fallback;

export const text = (values: Values, name: string): string | undefined =>
  typeof values[name] === "string" ? (values[name] as string) : undefined;

export const list = (values: Values, name: string): string[] => {
  const value = values[name];
  return Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
};

export function integer(
  values: Values,
  name: string,
  bounds: { min?: number; max?: number } = {},
): number | undefined {
  const raw = text(values, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (
    !Number.isInteger(value) ||
    (bounds.min !== undefined && value < bounds.min) ||
    (bounds.max !== undefined && value > bounds.max)
  ) {
    const range = bounds.max !== undefined ? ` between ${bounds.min ?? 0} and ${bounds.max}` : "";
    throw new UsageError(`--${name} must be an integer${range}, got "${raw}"`);
  }
  return value;
}

export function number(values: Values, name: string, min: number, max: number): number | undefined {
  const raw = text(values, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new UsageError(`--${name} must be a number between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

export function choice<T extends string>(
  values: Values,
  name: string,
  choices: readonly T[],
): T | undefined {
  const raw = text(values, name);
  if (raw === undefined) return undefined;
  if (!(choices as readonly string[]).includes(raw)) {
    throw new UsageError(`--${name} must be one of ${choices.join(", ")}, got "${raw}"`);
  }
  return raw as T;
}

export function positional(args: Parsed, index: number, name: string): string {
  const value = args.positionals[index];
  if (value === undefined) throw new UsageError(`Missing ${name}`);
  return value;
}

export function noMorePositionals(args: Parsed, count: number): void {
  if (args.positionals.length > count) {
    throw new UsageError(`Unexpected argument "${args.positionals[count]}"`);
  }
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

function optionLabel(name: string, spec: OptionSpec): string {
  const long = spec.type === "boolean" && spec.default === true ? `--no-${name}` : `--${name}`;
  const value = spec.type === "string" ? ` <${spec.value ?? "value"}>` : "";
  return `${spec.short ? `-${spec.short}, ` : "    "}${long}${value}`;
}

function wrap(text: string, width: number, indent: string): string {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.join(`\n${indent}`);
}

function optionLines(options: Options, width: number): string[] {
  const entries = Object.entries(options);
  const labels = entries.map(([name, spec]) => optionLabel(name, spec));
  const indent = " ".repeat(width + 2);
  return entries.map(([, spec], i) => {
    const label = labels[i]!;
    const help = `${spec.help}${spec.multiple ? " Repeatable." : ""}`;
    return label.length + 2 > width
      ? `  ${label}\n${indent}${wrap(help, 72, indent)}`
      : `  ${label.padEnd(width)}${wrap(help, 72, indent)}`;
  });
}

export function commandHelp(command: Command): string {
  const sections = [`Usage: scrapeloom ${command.name} ${command.usage}`, command.summary];
  if (command.description) sections.push(wrap(command.description, 88, ""));
  const groups: [string, Options][] = [...command.options, ["Global options", GLOBAL_OPTIONS]];
  const labels = groups.flatMap(([, options]) =>
    Object.entries(options).map(([name, spec]) => optionLabel(name, spec).length),
  );
  // Labels longer than this go on their own line.
  const width = Math.min(30, Math.max(...labels) + 2);
  for (const [group, options] of groups) {
    sections.push(`${group}:\n${optionLines(options, width).join("\n")}`);
  }
  if (command.examples?.length) {
    sections.push(`Examples:\n${command.examples.map((example) => `  ${example}`).join("\n")}`);
  }
  return `${sections.join("\n\n")}\n`;
}
