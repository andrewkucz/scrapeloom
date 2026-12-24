import {
  checkScraper,
  checkScrapers,
  type CompareMode,
  type Diagnostic,
  type ScraperCheckResult,
  type ScraperDefinition,
} from "@scrapeloom/core";
import { testScraper } from "@scrapeloom/core/testing";
import { parseDocument } from "yaml";
import {
  choice,
  type Command,
  type Context,
  flag,
  integer,
  list,
  noMorePositionals,
  number,
  type Options,
  positional,
  UsageError,
} from "../args.ts";
import { loadDefinition, parseSource, readDefinitionSources } from "../definition.ts";
import { EXIT } from "../errors.ts";
import { INPUT_OPTIONS, selectInputs } from "../inputs.ts";
import { JSON_OPTION, serialize } from "../output.ts";
import { network, REQUEST_OPTIONS } from "../request.ts";

const MODES = ["shape", "subset", "exact"] as const;

const COMPARE_OPTIONS: Options = {
  mode: {
    type: "string",
    short: "m",
    value: "shape|subset|exact",
    help: "How the output is compared with the example: same structure and types (shape), the example's values present (subset), or equal (exact).",
  },
  "min-coverage": {
    type: "string",
    value: "0-1",
    help: "Fail when a field is found in less than this share of evaluations (e.g. 0.9).",
  },
  ignore: {
    type: "string",
    multiple: true,
    value: "pointer",
    help: "An output path the comparison skips, as a JSON Pointer (/items/*/price).",
  },
};

function compareOptions(values: Parameters<Command["run"]>[1]["values"], defaultMode: CompareMode) {
  const ignore = list(values, "ignore");
  const minCoverage = number(values, "min-coverage", 0, 1);
  return {
    mode: choice(values, "mode", MODES) ?? defaultMode,
    ...(ignore.length > 0 ? { ignore } : {}),
    ...(minCoverage !== undefined ? { minCoverage } : {}),
  };
}

const STATUS_COLOR = {
  ok: "green",
  degraded: "yellow",
  broken: "red",
  blocked: "yellow",
  unreachable: "red",
  invalid: "red",
} as const;

function printCheck(context: Context, label: string, result: ScraperCheckResult): void {
  const { color } = context;
  const paint = color[STATUS_COLOR[result.status]];
  const name = result.scraper ?? label;
  context.io.stdout(
    `${paint(result.status.padEnd(11))} ${color.bold(name)} ${color.dim(`${result.durationMs} ms`)}\n`,
  );
  context.io.stdout(`            ${result.message}\n`);
  for (const difference of result.differences.slice(0, 8)) {
    context.io.stdout(`            ${color.dim(`- ${difference.message}`)}\n`);
  }
  if (result.differences.length > 8) {
    context.io.stdout(`            ${color.dim(`… ${result.differences.length - 8} more`)}\n`);
  }
}

export const checkCommand: Command = {
  name: "check",
  summary: "Health-check definitions against the live site.",
  usage: "<definition...> [options]",
  description:
    "Runs each definition with its exampleInputs (or the given inputs, for a single definition) and compares the output with its example. Reports ok, degraded (warnings or low coverage), broken (the output no longer matches), blocked (bot protection or refused), unreachable (network), or invalid (the definition or inputs). Never stops at the first failure. Exits 1 unless every check is ok. curated:* checks the whole curated catalog.",
  options: [
    ["Inputs (a single definition)", INPUT_OPTIONS],
    ["Comparison", COMPARE_OPTIONS],
    [
      "Checks",
      {
        header: REQUEST_OPTIONS.header!,
        timeout: {
          type: "string",
          value: "ms",
          help: "Time limit for each check; a check that runs out is unreachable. Default: none (each request still has its own timeout).",
        },
        fixtures: REQUEST_OPTIONS.fixtures!,
        concurrency: {
          type: "string",
          value: "n",
          help: "How many checks run at once. Default 4.",
        },
        "ignore-diagnostic": {
          type: "string",
          multiple: true,
          value: "code",
          help: "A diagnostic code that does not degrade a check (e.g. RETRY, FALLBACK_USED).",
        },
        "allow-degraded": {
          type: "boolean",
          help: "Exit 0 when checks are ok or degraded.",
        },
        "include-data": {
          type: "boolean",
          help: "Include each check's output in the --json result.",
        },
      },
    ],
    ["Output", JSON_OPTION],
  ],
  examples: [
    "scrapeloom check product.yaml",
    "scrapeloom check definitions/*.json --mode subset --min-coverage 0.8",
    "scrapeloom check curated:* --concurrency 8 --json > health.json",
    "scrapeloom check product.json --url https://shop.example/p/2",
  ],
  async run(context, args) {
    if (args.positionals.length === 0) throw new UsageError("Missing definition");
    const loaded: { label: string; definition: ScraperDefinition }[] = [];
    for (const argument of args.positionals) {
      for (const source of await readDefinitionSources(context.io, argument)) {
        loaded.push(parseSource(source));
      }
    }
    const usesInputs = ["input", "inputs", "url", "example"].some(
      (name) => args.values[name] !== undefined,
    );
    if (usesInputs && loaded.length !== 1) {
      throw new UsageError("--input, --inputs, --url, and --example need exactly one definition");
    }
    const net = await network(context.io, { ...args.values, timeout: undefined });
    const timeout = integer(args.values, "timeout", { min: 1 });
    const ignoreDiagnostics = list(args.values, "ignore-diagnostic") as Diagnostic["code"][];
    const options = {
      ...compareOptions(args.values, "shape"),
      fetch: net.fetch,
      fetchOptions: net.fetchOptions,
      ...(timeout !== undefined ? { timeout } : {}),
      ...(ignoreDiagnostics.length > 0 ? { ignoreDiagnostics } : {}),
      includeData: flag(args.values, "include-data"),
    };

    let results: ScraperCheckResult[];
    if (loaded.length === 1) {
      const selection = usesInputs
        ? await selectInputs(context.io, args.values, loaded[0]!.definition)
        : {};
      results = [await checkScraper(loaded[0]!.definition, { ...options, ...selection })];
    } else {
      const concurrency = integer(args.values, "concurrency", { min: 1, max: 64 });
      results = await checkScrapers(
        loaded.map((entry) => entry.definition),
        { ...options, ...(concurrency !== undefined ? { concurrency } : {}) },
      );
    }

    if (flag(args.values, "json")) {
      context.io.stdout(serialize(loaded.length === 1 ? results[0] : results, "json"));
    } else {
      results.forEach((result, i) => printCheck(context, loaded[i]!.label, result));
      if (results.length > 1) {
        const counts = new Map<string, number>();
        for (const result of results)
          counts.set(result.status, (counts.get(result.status) ?? 0) + 1);
        context.info(
          context.color.dim([...counts].map(([status, n]) => `${n} ${status}`).join(" · ")),
        );
      }
    }
    const allowDegraded = flag(args.values, "allow-degraded");
    return results.every(
      (result) => result.status === "ok" || (allowDegraded && result.status === "degraded"),
    )
      ? EXIT.ok
      : EXIT.failure;
  },
};

export const testCommand: Command = {
  name: "test",
  summary: "Test a definition's output against its example, offline with recorded fixtures.",
  usage: "<definition> [options]",
  description:
    'Runs the definition (with its exampleInputs, or the given inputs) and compares the output with its example, exactly by default. With --fixtures the run replays recorded responses, so the test is deterministic; record them with "scrapeloom run <definition> --example --record <file>". --update writes the output into the definition file\'s example instead. Exits 1 when the output differs.',
  options: [
    ["Inputs", INPUT_OPTIONS],
    [
      "Comparison",
      {
        ...COMPARE_OPTIONS,
        mode: { ...COMPARE_OPTIONS.mode!, help: `${COMPARE_OPTIONS.mode!.help} Default exact.` },
      },
    ],
    [
      "Test",
      {
        ...REQUEST_OPTIONS,
        update: {
          type: "boolean",
          help: "Write the output into the definition file's example (keeps YAML comments).",
        },
      },
    ],
    ["Output", JSON_OPTION],
  ],
  examples: [
    "scrapeloom run product.yaml --example --record tests/product.fixtures.json",
    "scrapeloom test product.yaml --fixtures tests/product.fixtures.json",
    "scrapeloom test product.yaml --fixtures tests/product.fixtures.json --update",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const argument = positional(args, 0, "definition");
    const loaded = await loadDefinition(context.io, argument);
    const selection = await selectInputs(context.io, args.values, loaded.definition);
    const net = await network(context.io, args.values);
    const update = flag(args.values, "update");
    if (update && loaded.text === undefined) {
      throw new UsageError(`--update needs a definition file; ${loaded.label} is not one`);
    }
    if (update && (loaded.label === "stdin" || loaded.label === "inline")) {
      throw new UsageError("--update needs a definition file, not stdin or inline text");
    }
    try {
      const result = await net.guard(() =>
        testScraper(loaded.definition, {
          ...compareOptions(args.values, "exact"),
          ...selection,
          fetch: net.fetch,
          fetchOptions: net.fetchOptions,
        }),
      );

      if (update && result.data !== undefined) {
        await context.io.writeFile(
          loaded.label,
          withExample(loaded.text!, loaded.format, result.data),
        );
        context.info(`${context.color.green("✓")} Updated the example in ${loaded.label}`);
        return EXIT.ok;
      }
      if (flag(args.values, "json")) {
        const { report: _report, error, ...rest } = result;
        context.io.stdout(
          serialize({ ...rest, ...(error ? { error: error.message } : {}) }, "json"),
        );
      } else if (result.pass) {
        context.io.stdout(
          `${context.color.green("✓")} ${loaded.definition.name} matches its example\n`,
        );
      } else {
        context.io.stdout(
          `${context.color.red("✗")} ${loaded.definition.name} differs from its example\n`,
        );
        for (const difference of result.differences) {
          context.io.stdout(`  - ${difference.message}\n`);
        }
      }
      return result.pass ? EXIT.ok : EXIT.failure;
    } finally {
      await net.finish();
    }
  },
};

/** The definition text with `example` replaced (YAML comments and layout kept). */
function withExample(source: string, format: "json" | "yaml", example: unknown): string {
  if (format === "yaml") {
    const document = parseDocument(source);
    document.set("example", document.createNode(example));
    return document.toString({ lineWidth: 0 });
  }
  const definition = JSON.parse(source) as Record<string, unknown>;
  return `${JSON.stringify({ ...definition, example }, null, 2)}\n`;
}
