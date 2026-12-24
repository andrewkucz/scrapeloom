import {
  inspect,
  type InspectReport,
  type InspectSuggestion,
  type RequestBody,
} from "@scrapeloom/core";
import { join } from "node:path";
import {
  type Command,
  type Context,
  flag,
  integer,
  noMorePositionals,
  positional,
  text,
  UsageError,
} from "../args.ts";
import { DOCUMENT_OPTIONS, isUrl } from "../document.ts";
import { EXIT } from "../errors.ts";
import { readArgument } from "../inputs.ts";
import { emit, JSON_OPTION, OUTPUT_OPTIONS, outputFormat, serialize } from "../output.ts";
import { network, REQUEST_OPTIONS } from "../request.ts";

/**
 * A raw body as a definition body: JSON and form bodies become structured,
 * anything else a `text` body with its content type.
 */
export function toRequestBody(body: string, contentType: string | undefined): RequestBody {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "" || type.includes("json")) {
    try {
      return { type: "json", value: JSON.parse(body) };
    } catch {
      if (type.includes("json")) return { type: "text", value: body, contentType: contentType! };
    }
  }
  if (type === "application/x-www-form-urlencoded" && !/^\s*[[{]/.test(body)) {
    const value: Record<string, string | string[]> = {};
    for (const [key, item] of new URLSearchParams(body)) {
      const existing = value[key];
      value[key] =
        existing === undefined
          ? item
          : [...(Array.isArray(existing) ? existing : [existing]), item];
    }
    return { type: "form", value };
  }
  return { type: "text", value: body, ...(contentType ? { contentType } : {}) };
}

function pickSuggestion(report: InspectReport, choice: string): InspectSuggestion {
  const index = /^\d+$/.test(choice) ? Number(choice) - 1 : -1;
  const suggestion =
    report.suggestions[index] ??
    report.suggestions.find((s) => s.definition.name === choice || s.title === choice);
  if (!suggestion) {
    throw new UsageError(
      `No suggestion "${choice}": there are ${report.suggestions.length} (use a number from 1, or a definition name)`,
    );
  }
  return suggestion;
}

function printReport(context: Context, report: InspectReport, target: string): void {
  const { bold, dim, yellow, green, red, cyan } = context.color;
  const out = (line = "") => context.io.stdout(`${line}\n`);
  const status = report.status < 400 ? green(String(report.status)) : red(String(report.status));
  out(`${status} ${cyan(report.format)} ${report.finalUrl}`);
  if (report.title) out(bold(report.title));
  out(dim(report.contentType ?? "no content type"));
  if (report.botProtection) {
    out(
      yellow(`⚠ Bot protection: ${report.botProtection.provider} (${report.botProtection.reason})`),
    );
  }

  const rows: [string, string][] = [];
  const add = (label: string, items: unknown[], describe: () => string) => {
    if (items.length > 0) rows.push([label, describe()]);
  };
  const first = <T>(items: T[], map: (item: T) => string, n = 4) =>
    items.slice(0, n).map(map).join(", ") + (items.length > n ? `, … (${items.length})` : "");
  add("embedded data", report.embedded, () =>
    first(report.embedded, (e) => (e.name ? `${e.kind} ${e.name}` : e.kind)),
  );
  add("JSON-LD", report.jsonLd, () => first(report.jsonLd, (item) => item.types.join("/") || "?"));
  add("microdata", report.microdata, () =>
    first(report.microdata, (i) => i.types.join("/") || "?"),
  );
  add("RDFa", report.rdfa, () => `${report.rdfa.length} item(s)`);
  add("microformats", report.microformats, () =>
    first(report.microformats, (i) => i.types.join("/")),
  );
  const og = Object.keys(report.openGraph);
  add("Open Graph", og, () => `${og.length} propert${og.length === 1 ? "y" : "ies"}`);
  add("lists", report.lists, () => first(report.lists, (l) => `${l.count}× ${l.selector}`, 2));
  add("tables", report.tables, () =>
    first(report.tables, (t) => `${t.rows} rows ${t.selector}`, 2),
  );
  add("pagination", report.pagination, () => first(report.pagination, (p) => p.url, 2));
  add("feeds", report.feeds, () => first(report.feeds, (f) => f.href, 2));
  if (report.rsc) rows.push(["RSC", `${report.rsc.elements} elements, ${report.rsc.props} props`]);
  add("route data", report.routeData, () =>
    first(report.routeData, (r) => `${r.framework} ${r.url}${r.status ? ` (${r.status})` : ""}`, 2),
  );
  add("linked endpoints", report.linkedEndpoints, () =>
    first(report.linkedEndpoints, (l) => `${l.kind}${l.status ? ` (${l.status})` : ""}`),
  );
  add("frameworks", report.frameworks, () => first(report.frameworks, (f) => f.framework));
  add("JSON arrays", report.jsonArrays, () =>
    first(report.jsonArrays, (a) => `${a.pointer || "/"} (${a.length})`, 3),
  );
  if (rows.length > 0) {
    out();
    out(bold("Detected"));
    const width = Math.max(...rows.map(([label]) => label.length)) + 2;
    for (const [label, value] of rows) out(`  ${label.padEnd(width)}${value}`);
  }

  out();
  out(bold(`Suggestions (${report.suggestions.length})`));
  if (report.suggestions.length === 0) out(dim("  none verified against this response"));
  report.suggestions.forEach((suggestion, i) => {
    const source = (suggestion.definition.source as { type: string }).type;
    out(
      `  ${String(i + 1).padStart(2)}. ${suggestion.title} ${dim(`[${source}] ${suggestion.definition.name}`)}`,
    );
  });
  if (report.skipped.length > 0) {
    out();
    out(dim(`Skipped: ${report.skipped.join("; ")}`));
  }
  if (report.suggestions.length > 0) {
    out();
    out(
      dim(
        `Save one with: scrapeloom inspect ${target} --suggestion 1 > definition.json (or --save <dir> for all)`,
      ),
    );
  }
}

export const inspectCommand: Command = {
  name: "inspect",
  summary: "Report what a page contains and propose definitions verified against it.",
  usage: "<url|file|-> [options]",
  description:
    "Fetches the URL once (or reads a saved file or stdin), detects embedded framework state, JSON-LD, microdata, RDFa, microformats, Open Graph, lists, tables, pagination, feeds, React Server Components, route-data and linked endpoints, and proposes definitions that were run against the response, so every example is real output. Use -X and --data for pages that answer to POST (search forms, RPC APIs): the suggestions keep the method and body.",
  options: [
    [
      "Inspect",
      {
        limit: {
          type: "string",
          short: "n",
          value: "n",
          help: "Maximum number of suggestions. Default 8.",
        },
        "fetch-endpoints": {
          type: "boolean",
          short: "e",
          help: "Also fetch route-data and linked endpoints (oEmbed, WordPress, ActivityPub, manifest; at most 5) and verify suggestions against them.",
        },
        suggestion: {
          type: "string",
          short: "s",
          value: "n|name",
          help: "Print one suggested definition (numbered from 1, or by name) instead of the report.",
        },
        save: {
          type: "string",
          value: "dir",
          help: "Write every suggested definition to <dir>/<name>.json (.yaml with --format yaml).",
        },
      },
    ],
    [
      "Request",
      {
        method: {
          type: "string",
          short: "X",
          value: "method",
          help: "The page request's method. Default GET (POST with --data).",
        },
        data: {
          type: "string",
          short: "d",
          value: "body|@file",
          help: "A request body. JSON (or form data, with -H 'Content-Type: application/x-www-form-urlencoded') becomes a structured request.body in suggestions.",
        },
        ...REQUEST_OPTIONS,
      },
    ],
    ["Files and stdin", DOCUMENT_OPTIONS],
    ["Output", { ...JSON_OPTION, ...OUTPUT_OPTIONS }],
  ],
  examples: [
    "scrapeloom inspect https://news.ycombinator.com/",
    "scrapeloom inspect https://shop.example/p/1 --fetch-endpoints --json | jq .jsonLd",
    "scrapeloom inspect https://shop.example/p/1 --suggestion 1 > product.json",
    'scrapeloom inspect https://api.example/search -d \'{"query":"lamps"}\' --save suggestions/',
    "curl -s https://example.com | scrapeloom inspect - --base-url https://example.com",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const target = positional(args, 0, "URL, file, or -");
    const net = await network(context.io, args.values);
    const data = text(args.values, "data");
    const body = data === undefined ? undefined : await readArgument(context.io, data);
    const method = (
      text(args.values, "method") ?? (body !== undefined ? "POST" : "GET")
    ).toUpperCase();
    if (body !== undefined && (method === "GET" || method === "HEAD")) {
      throw new UsageError(`A ${method} request has no body; drop --data or pass -X POST`);
    }
    const contentTypeHeader = Object.entries(net.headers).find(
      ([name]) => name.toLowerCase() === "content-type",
    )?.[1];
    const limit = integer(args.values, "limit", { min: 1, max: 100 });
    const options = {
      fetch: net.fetch,
      ...(net.signal ? { fetchOptions: { signal: net.signal } } : {}),
      request: {
        ...(Object.keys(net.headers).length > 0 ? { headers: net.headers } : {}),
        ...(method !== "GET" ? { method } : {}),
        ...(body !== undefined ? { body: toRequestBody(body, contentTypeHeader) } : {}),
      },
      ...(limit !== undefined ? { limit } : {}),
      fetchEndpoints: flag(args.values, "fetch-endpoints"),
    };

    let report: InspectReport;
    try {
      if (isUrl(target)) {
        for (const name of ["base-url", "content-type"]) {
          if (args.values[name] !== undefined) {
            throw new UsageError(`--${name} applies to files and stdin, not URLs`);
          }
        }
        report = await net.guard(() => inspect(target, options));
      } else {
        const content =
          target === "-" ? await context.io.readStdin() : await context.io.readFile(target);
        const url = text(args.values, "base-url");
        const contentType = text(args.values, "content-type");
        report = await net.guard(() =>
          inspect(
            { content, ...(url ? { url } : {}), ...(contentType ? { contentType } : {}) },
            options,
          ),
        );
      }
    } finally {
      await net.finish();
    }

    const choice = text(args.values, "suggestion");
    const dir = text(args.values, "save");
    if (choice !== undefined) {
      await emit(context, args.values, pickSuggestion(report, choice).definition);
    } else if (dir !== undefined) {
      const yaml = outputFormat(args.values) === "yaml";
      for (const suggestion of report.suggestions) {
        const path = join(dir, `${suggestion.definition.name}.${yaml ? "yaml" : "json"}`);
        await context.io.writeFile(path, serialize(suggestion.definition, yaml ? "yaml" : "json"));
        context.info(`${context.color.green("✓")} ${path} ${context.color.dim(suggestion.title)}`);
      }
      if (report.suggestions.length === 0) context.warn("No suggestions to save");
    } else if (flag(args.values, "json") || args.values.format !== undefined) {
      await emit(context, args.values, report);
    } else {
      printReport(context, report, target === "-" ? "-" : target);
    }
    return EXIT.ok;
  },
};
