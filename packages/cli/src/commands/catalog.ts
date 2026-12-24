import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { matchDefinitionUrl } from "@scrapeloom/core";
import { catalog, findDefinitions, getDefinition } from "@scrapeloom/definitions";
import { type Command, flag, noMorePositionals, positional, text, UsageError } from "../args.ts";
import { loadDefinition } from "../definition.ts";
import { EXIT } from "../errors.ts";
import { emit, JSON_OPTION, OUTPUT_OPTIONS } from "../output.ts";

export const definitionsCommand: Command = {
  name: "definitions",
  summary: "List the curated definitions, or print one.",
  usage: "[list | show <name>] [options]",
  description:
    'The curated catalog from @scrapeloom/definitions: tested definitions for page metadata, articles, products, recipes, events, jobs, feeds, sitemaps, calendars, oEmbed, manifests, llms.txt, Shopify, WordPress, JSON:API, ActivityPub, GitHub, npm, Hacker News, and Wikipedia. Any command that takes a definition accepts a curated name ("npm-package") or "curated:<name>".',
  options: [
    [
      "List",
      {
        category: {
          type: "string",
          short: "c",
          value: "category",
          help: "Only definitions in this category (api, commerce, content, jobs, media, social, web).",
        },
        ...JSON_OPTION,
      },
    ],
    ["Show", OUTPUT_OPTIONS],
  ],
  examples: [
    "scrapeloom definitions",
    "scrapeloom definitions --category commerce",
    "scrapeloom definitions show recipe --format yaml > recipe.yaml",
  ],
  async run(context, args) {
    const [action = "list", name] = args.positionals;
    if (action === "show") {
      noMorePositionals(args, 2);
      if (!name) throw new UsageError("Missing definition name");
      const definition = getDefinition(name);
      if (!definition) throw new UsageError(`No curated definition named "${name}"`);
      await emit(context, args.values, definition);
      return EXIT.ok;
    }
    if (action !== "list") throw new UsageError(`Unknown action "${action}": use list or show`);
    noMorePositionals(args, 1);
    const category = text(args.values, "category");
    const entries = catalog.filter((entry) => !category || entry.category === category);
    if (flag(args.values, "json")) {
      await emit(context, args.values, entries);
      return EXIT.ok;
    }
    const { bold, dim } = context.color;
    const width = Math.max(...entries.map((entry) => entry.name.length)) + 2;
    for (const entry of entries) {
      const inputs = entry.inputs.map((input) => (input.required ? input.name : `${input.name}?`));
      context.io.stdout(
        `${bold(entry.name.padEnd(width))}${dim(entry.category.padEnd(10))}${inputs.join(" ")}\n`,
      );
    }
    context.info(dim(`${entries.length} definitions · scrapeloom definitions show <name>`));
    return EXIT.ok;
  },
};

export const findCommand: Command = {
  name: "find",
  summary: "Find the curated definitions that accept a URL.",
  usage: "<url> [options]",
  description:
    "Site-specific definitions match by urlPattern or source URL template; generic ones (any page URL) are listed after them. Prints each with the inputs it would run with.",
  options: [
    [
      "Find",
      {
        all: {
          type: "boolean",
          short: "a",
          help: "Also list the generic definitions that take any page URL (always included with --json).",
        },
        ...JSON_OPTION,
      },
    ],
  ],
  examples: [
    "scrapeloom find https://github.com/cli/cli",
    "scrapeloom run $(scrapeloom find https://www.npmjs.com/package/yaml --json | jq -r '.[0].name') --url https://www.npmjs.com/package/yaml",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const url = positional(args, 0, "URL");
    const matches = findDefinitions(url).map(({ name, match, inputs }) => ({
      name,
      match,
      inputs,
    }));
    if (flag(args.values, "json")) {
      await emit(context, args.values, matches);
    } else {
      const { bold, dim } = context.color;
      const all = flag(args.values, "all");
      const shown = all ? matches : matches.filter((match) => match.match !== "input");
      for (const match of shown) {
        context.io.stdout(
          `${bold(match.name)} ${dim(`(${match.match})`)} ${JSON.stringify(match.inputs)}\n`,
        );
      }
      const generic = matches.length - shown.length;
      if (generic > 0) {
        context.info(
          dim(`and ${generic} generic definitions that take any page URL (--all lists them)`),
        );
      } else if (matches.length === 0) {
        context.info(dim("No curated definition accepts this URL."));
      }
    }
    return matches.length > 0 ? EXIT.ok : EXIT.failure;
  },
};

export const matchCommand: Command = {
  name: "match",
  summary: "Show the inputs a definition takes from a URL.",
  usage: "<definition> <url> [options]",
  description:
    "Turns a page URL into inputs the way run --url does: through the definition's urlPattern, its url input, or by matching its source URL template. Prints { match, inputs }; exits 1 when the URL does not match.",
  options: [["Output", OUTPUT_OPTIONS]],
  examples: ["scrapeloom match github-repository https://github.com/cli/cli/tree/trunk"],
  async run(context, args) {
    noMorePositionals(args, 2);
    const { definition } = await loadDefinition(context.io, positional(args, 0, "definition"));
    const url = positional(args, 1, "URL");
    const match = matchDefinitionUrl(definition, url);
    if (!match) {
      context.warn(`"${definition.name}" does not accept ${url}`);
      return EXIT.failure;
    }
    await emit(context, args.values, match);
    return EXIT.ok;
  },
};

export const schemaCommand: Command = {
  name: "schema",
  summary: "Print the JSON Schema of the definition format.",
  usage: "[options]",
  description:
    "The published, generated JSON Schema for scraper definitions, for editors and validators. Definitions reference it with $schema.",
  options: [["Output", { output: OUTPUT_OPTIONS.output! }]],
  examples: ["scrapeloom schema -o scraper-definition.schema.json"],
  async run(context, args) {
    noMorePositionals(args, 0);
    const path = createRequire(import.meta.url).resolve("@scrapeloom/core/schema.json");
    const content = await readFile(path, "utf8");
    const target = text(args.values, "output");
    if (target === undefined) context.io.stdout(content);
    else await context.io.writeFile(target, content);
    return EXIT.ok;
  },
};
