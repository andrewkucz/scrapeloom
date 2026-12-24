import { runWithReport } from "@scrapeloom/core";
import { type Command, flag, noMorePositionals, positional } from "../args.ts";
import { loadDefinition } from "../definition.ts";
import { EXIT } from "../errors.ts";
import { INPUT_OPTIONS, selectInputs } from "../inputs.ts";
import { emit, OUTPUT_OPTIONS } from "../output.ts";
import { network, REQUEST_OPTIONS } from "../request.ts";

export const runCommand: Command = {
  name: "run",
  summary: "Run a definition and print its output.",
  usage: "<definition> [options]",
  description:
    "The definition is a file (.json, .yaml), inline JSON or YAML, - for stdin, or a curated definition name (npm-package, curated:feed). Inputs are validated against its inputs schema, and the output against its output schema. Warnings (fallbacks, missing values, retries) go to stderr; the data goes to stdout.",
  options: [
    ["Inputs", INPUT_OPTIONS],
    ["Requests", REQUEST_OPTIONS],
    [
      "Run",
      {
        report: {
          type: "boolean",
          help: "Print the whole run report (data, diagnostics, requests, per-field coverage) instead of the data.",
        },
        trace: {
          type: "boolean",
          help: "Include the per-field trace in the report (implies --report).",
        },
        stats: {
          type: "boolean",
          help: "Print a summary (requests, time, field coverage) to stderr.",
        },
        "validate-output": {
          type: "boolean",
          default: true,
          help: "Skip validating the result against the definition's output schema.",
        },
      },
    ],
    ["Output", OUTPUT_OPTIONS],
  ],
  examples: [
    "scrapeloom run product.yaml --url https://shop.example/p/1",
    "scrapeloom run npm-package -i name=left-pad",
    'scrapeloom run github-repository -i owner=cli -i repo=cli -H "Authorization: Bearer $GITHUB_TOKEN"',
    "scrapeloom run feed.json --example --format ndjson | jq .title",
    'scrapeloom run \'{"name":"t","source":{"type":"html","url":"{+url}"},"extract":{"css":"title"},"example":null}\' -i url=https://example.com',
    "cat definition.yaml | scrapeloom run - --inputs @inputs.json --report",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const { definition } = await loadDefinition(context.io, positional(args, 0, "definition"));
    const selection = await selectInputs(context.io, args.values, definition);
    const net = await network(context.io, args.values);
    const trace = flag(args.values, "trace");
    try {
      const report = await net.guard(() =>
        runWithReport(definition, {
          ...selection,
          fetch: net.fetch,
          fetchOptions: net.fetchOptions,
          validateOutput: flag(args.values, "validate-output", true),
          trace,
        }),
      );
      for (const diagnostic of report.diagnostics) {
        if (diagnostic.level === "warning") {
          context.warn(
            `${diagnostic.code}: ${diagnostic.message}${diagnostic.path ? ` (${diagnostic.path})` : ""}`,
          );
        }
      }
      if (flag(args.values, "stats")) {
        const covered = report.fields.filter((field) => field.found > 0).length;
        context.info(
          context.color.dim(
            `${report.requests.length} request(s) · ${report.durationMs} ms · ${covered}/${report.fields.length} fields found`,
          ),
        );
      }
      await emit(context, args.values, trace || flag(args.values, "report") ? report : report.data);
      return EXIT.ok;
    } finally {
      await net.finish();
    }
  },
};
