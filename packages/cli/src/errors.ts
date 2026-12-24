import {
  isScraperError,
  ScraperDefinitionError,
  ScraperFetchError,
  ScraperInputError,
  ScraperOutputValidationError,
} from "@scrapeloom/core";
import type { Colors } from "./args.ts";

/** Exit codes. */
export const EXIT = {
  ok: 0,
  /** The scrape, validation, check, or test failed. */
  failure: 1,
  /** The command line was wrong. */
  usage: 2,
} as const;

/** A definition issue as `label:line:column /pointer message`. */
export function issueLine(
  label: string,
  issue: { pointer?: string; message: string; line?: number; column?: number },
): string {
  const where = issue.line !== undefined ? `${label}:${issue.line}:${issue.column ?? 1}` : label;
  return `${where} ${issue.pointer ? `${issue.pointer} ` : ""}${issue.message}`;
}

/** Describes any thrown value for stderr, with ScrapeLoom's structured details. */
export function describeError(error: unknown, color: Colors, label = "definition"): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return `${color.red("✗ TIMEOUT")} ${error.message}`;
  }
  if (!isScraperError(error)) {
    return `${color.red("✗")} ${error instanceof Error ? error.message : String(error)}`;
  }
  // Input errors summarize their issues in the message; list them once, below.
  const message =
    error instanceof ScraperInputError && error.issues.length > 0
      ? `Invalid inputs for "${error.scraper ?? "the definition"}"`
      : error.message;
  const lines = [`${color.red(`✗ ${error.code}`)} ${message}`];
  if (error instanceof ScraperDefinitionError) {
    for (const issue of error.issues) lines.push(`  ${issueLine(label, issue)}`);
  } else if (error instanceof ScraperInputError) {
    for (const issue of error.issues) {
      lines.push(`  input ${issue.instancePath || "/"}: ${issue.message}`);
    }
    if (error.issues.some((issue) => issue.keyword === "required")) {
      lines.push(
        color.dim(
          "  Pass inputs with -i key=value, --inputs, or --url (--example uses the definition's own).",
        ),
      );
    }
  } else if (error instanceof ScraperOutputValidationError) {
    for (const issue of error.issues.slice(0, 20)) {
      lines.push(
        `  output ${(issue as { instancePath?: string }).instancePath || "/"}: ${issue.message}`,
      );
    }
  }
  if (error instanceof ScraperFetchError && error.provider) {
    lines.push(
      color.dim(`  bot protection: ${error.provider}${error.reason ? ` (${error.reason})` : ""}`),
    );
  }
  if (error.url) lines.push(color.dim(`  url: ${error.url}`));
  if (error.path) lines.push(color.dim(`  path: ${error.path}`));
  return lines.join("\n");
}
