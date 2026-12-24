import {
  type DefinitionIssue,
  definitionFormatVersion,
  ScraperDefinitionError,
} from "@scrapeloom/core";
import { stringify as stringifyYaml } from "yaml";
import { choice, type Command, flag, noMorePositionals, positional, UsageError } from "../args.ts";
import { loadDefinition, parseSource, readDefinitionSources } from "../definition.ts";
import { EXIT, issueLine } from "../errors.ts";
import { JSON_OPTION, OUTPUT_OPTIONS, serialize, write } from "../output.ts";

interface ValidationResult {
  source: string;
  valid: boolean;
  name: string | null;
  formatVersion: number | null;
  issues: DefinitionIssue[];
}

export const validateCommand: Command = {
  name: "validate",
  summary: "Validate definitions, reporting every problem with its line and column.",
  usage: "<definition...> [options]",
  description:
    "Checks each definition against the definition format (the same rules run() applies): structure, JSONata and JSON Schema syntax, URI templates, URL patterns, and the format version. Exits 1 if any definition is invalid. curated:* validates the whole curated catalog.",
  options: [["Output", JSON_OPTION]],
  examples: [
    "scrapeloom validate definitions/*.json definitions/*.yaml",
    "scrapeloom validate - < product.yaml",
    "scrapeloom validate product.yaml --json",
  ],
  async run(context, args) {
    if (args.positionals.length === 0) throw new UsageError("Missing definition");
    const results: ValidationResult[] = [];
    for (const argument of args.positionals) {
      for (const source of await readDefinitionSources(context.io, argument)) {
        try {
          const { definition } = parseSource(source);
          results.push({
            source: source.label,
            valid: true,
            name: definition.name,
            formatVersion: definitionFormatVersion(definition) ?? null,
            issues: [],
          });
        } catch (error) {
          if (!(error instanceof ScraperDefinitionError)) throw error;
          results.push({
            source: source.label,
            valid: false,
            name: null,
            formatVersion: null,
            issues: [...error.issues],
          });
        }
      }
    }
    if (flag(args.values, "json")) {
      context.io.stdout(serialize(results, "json"));
    } else {
      const { green, red, dim } = context.color;
      for (const result of results) {
        if (result.valid) {
          context.io.stdout(
            `${green("✓")} ${result.source} ${dim(`${result.name}${result.formatVersion ? ` · format v${result.formatVersion}` : ""}`)}\n`,
          );
        } else {
          context.io.stdout(`${red("✗")} ${result.source}\n`);
          for (const issue of result.issues) {
            context.io.stdout(`  ${issueLine(result.source, issue)}\n`);
          }
        }
      }
      const invalid = results.filter((result) => !result.valid).length;
      if (results.length > 1) {
        context.info(dim(`${results.length - invalid} valid, ${invalid} invalid`));
      }
    }
    return results.every((result) => result.valid) ? EXIT.ok : EXIT.failure;
  },
};

export const convertCommand: Command = {
  name: "convert",
  summary: "Convert a definition between JSON and YAML (validating it).",
  usage: "<definition> [options]",
  description:
    "Writes the definition in the other format: YAML becomes JSON, and JSON becomes YAML. Comments in YAML sources are not carried over.",
  options: [
    [
      "Conversion",
      {
        to: {
          type: "string",
          short: "t",
          value: "json|yaml",
          help: "The target format. Default: the other one.",
        },
        output: OUTPUT_OPTIONS.output!,
      },
    ],
  ],
  examples: [
    "scrapeloom convert product.json > product.yaml",
    "scrapeloom convert product.yaml --to json -o product.json",
    "scrapeloom convert curated:recipe --to yaml",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const loaded = await loadDefinition(context.io, positional(args, 0, "definition"));
    const target =
      choice(args.values, "to", ["json", "yaml"] as const) ??
      (loaded.format === "json" ? "yaml" : "json");
    const content =
      target === "yaml"
        ? stringifyYaml(loaded.definition, { lineWidth: 0 })
        : `${JSON.stringify(loaded.definition, null, 2)}\n`;
    await write(context, args.values, content);
    return EXIT.ok;
  },
};
