import { createRequire } from "node:module";
import { isScraperError } from "@scrapeloom/core";
import {
  type Colors,
  type Command,
  type Context,
  commandHelp,
  flag,
  parse,
  UsageError,
} from "./args.ts";
import {
  definitionsCommand,
  findCommand,
  matchCommand,
  schemaCommand,
} from "./commands/catalog.ts";
import { checkCommand, testCommand } from "./commands/check.ts";
import { inspectCommand } from "./commands/inspect.ts";
import { runCommand } from "./commands/run.ts";
import {
  botCheckCommand,
  embeddedCommand,
  flightCommand,
  linkHeaderCommand,
  metadataCommand,
  templateCommand,
} from "./commands/utilities.ts";
import { convertCommand, validateCommand } from "./commands/validate.ts";
import { describeError, EXIT } from "./errors.ts";
import type { Io } from "./io.ts";

/** Every command, grouped as in `scrapeloom --help`. */
export const COMMAND_GROUPS: [string, Command[]][] = [
  ["Definitions", [runCommand, validateCommand, checkCommand, testCommand, convertCommand]],
  [
    "Exploring pages",
    [inspectCommand, embeddedCommand, metadataCommand, flightCommand, botCheckCommand],
  ],
  ["Catalog and URLs", [definitionsCommand, findCommand, matchCommand]],
  ["Utilities", [templateCommand, linkHeaderCommand, schemaCommand]],
];

const COMMANDS = new Map(
  COMMAND_GROUPS.flatMap(([, commands]) => commands).map((command) => [command.name, command]),
);

export const VERSION = (createRequire(import.meta.url)("../package.json") as { version: string })
  .version;

function colors(enabled: boolean): Colors {
  const paint = (open: number, close: number) => (text: string) =>
    enabled ? `\u001B[${open}m${text}\u001B[${close}m` : text;
  return {
    bold: paint(1, 22),
    dim: paint(2, 22),
    red: paint(31, 39),
    green: paint(32, 39),
    yellow: paint(33, 39),
    cyan: paint(36, 39),
  };
}

function mainHelp(): string {
  const width = Math.max(...[...COMMANDS.keys()].map((name) => name.length)) + 3;
  const groups = COMMAND_GROUPS.map(
    ([group, commands]) =>
      `${group}:\n${commands.map((c) => `  ${c.name.padEnd(width)}${c.summary}`).join("\n")}`,
  );
  return `ScrapeLoom ${VERSION}: declarative web scraping from the command line.

Usage: scrapeloom <command> [options]

${groups.join("\n\n")}

A <definition> is a file (.json, .yaml, .yml), inline JSON ('{"name": ...}') or YAML,
- for stdin, or a curated definition name (npm-package, curated:feed; curated:* for all).

Run "scrapeloom <command> --help" for a command's options.
Docs: https://github.com/andrewkucz/scrapeloom/blob/main/docs/cli.md
`;
}

/**
 * Runs the CLI with `argv` (without the node and script paths) and returns
 * the exit code: 0 success, 1 failure (the scrape, validation, check, or test
 * failed), 2 usage error.
 */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === "--help" || name === "-h") {
    io.stdout(mainHelp());
    return EXIT.ok;
  }
  if (name === "--version" || name === "-v" || name === "version") {
    io.stdout(`${VERSION}\n`);
    return EXIT.ok;
  }
  if (name === "help") {
    const command = rest[0] === undefined ? undefined : COMMANDS.get(rest[0]);
    if (rest[0] !== undefined && !command) {
      io.stderr(`Unknown command "${rest[0]}". Run "scrapeloom --help".\n`);
      return EXIT.usage;
    }
    io.stdout(command ? commandHelp(command) : mainHelp());
    return EXIT.ok;
  }

  const command = COMMANDS.get(name);
  const fallbackColors = colors(io.stderrIsTTY && !io.env.NO_COLOR);
  if (!command) {
    io.stderr(
      `${fallbackColors.red("✗")} Unknown command "${name}". Run "scrapeloom --help" for the list.\n`,
    );
    return EXIT.usage;
  }

  let context: Context | undefined;
  try {
    const args = parse(command, [...rest]);
    if (flag(args.values, "help")) {
      io.stdout(commandHelp(command));
      return EXIT.ok;
    }
    const forced = io.env.FORCE_COLOR !== undefined && io.env.FORCE_COLOR !== "0";
    const color = colors(
      flag(args.values, "color", true) && (forced || (io.stdoutIsTTY && !io.env.NO_COLOR)),
    );
    const quiet = flag(args.values, "quiet");
    context = {
      io,
      color,
      info: (message) => {
        if (!quiet) io.stderr(`${message}\n`);
      },
      warn: (message) => {
        if (!quiet) io.stderr(`${color.yellow("⚠")} ${message}\n`);
      },
    };
    return await command.run(context, args);
  } catch (error) {
    const color = context?.color ?? fallbackColors;
    if (error instanceof UsageError) {
      io.stderr(
        `${color.red("✗")} ${error.message}\n${color.dim(`Run "scrapeloom ${command.name} --help" for usage.`)}\n`,
      );
      return EXIT.usage;
    }
    io.stderr(`${describeError(error, color, labelOf(rest))}\n`);
    // SCRAPELOOM_DEBUG=1 shows where an unexpected error came from.
    if (
      io.env.SCRAPELOOM_DEBUG &&
      !isScraperError(error) &&
      error instanceof Error &&
      error.stack
    ) {
      io.stderr(`${error.stack}\n`);
    }
    return EXIT.failure;
  }
}

/** The first positional argument (the definition, usually), to label issue locations. */
function labelOf(args: string[]): string {
  const first = args.find((arg) => !arg.startsWith("-"));
  if (!first || first.trimStart().startsWith("{") || first.includes("\n")) return "definition";
  return first;
}
