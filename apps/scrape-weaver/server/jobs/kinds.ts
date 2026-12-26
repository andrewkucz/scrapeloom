/**
 * The interactive job kinds: their inputs (validated at the API) and what
 * runs when the queue starts them.
 */
import { z } from "zod";
import { checkDefinition, runDefinition } from "../definitions.ts";
import { withHostSlot } from "../egress.ts";
import { inspectPage, normalizeUrl } from "../inspect.ts";
import { captureNetwork } from "../network.ts";
import type { JobKind } from "../types.ts";
import type { JobHandler } from "./queue.ts";

export const headers = z.record(z.string().min(1), z.string()).default({});
export const pageRequest = z
  .object({
    method: z
      .string()
      .trim()
      .regex(/^[A-Za-z]+$/)
      .transform((method) => method.toUpperCase())
      .default("GET"),
    body: z.string().max(1_000_000).optional(),
    contentType: z.string().trim().max(200).optional(),
  })
  .optional();
export const target = {
  url: z.string().trim().min(1).max(8_000),
  headers,
  request: pageRequest,
  fetchEndpoints: z.boolean().default(false),
  limit: z.number().int().min(1).max(30).default(12),
};
export const definitionText = {
  text: z.string().max(1_000_000),
  format: z.enum(["json", "yaml"]).default("json"),
};

export const inspectInput = z.object(target);
export const networkInput = z.object({
  ...target,
  scroll: z.boolean().default(true),
  blockTrackers: z.boolean().default(true),
  /** Also render the fetched HTML with JavaScript off, to compare. */
  compareStatic: z.boolean().default(true),
});
export const runInput = z.object({
  ...definitionText,
  inputs: z.record(z.string(), z.unknown()).optional(),
  url: z.string().trim().min(1).optional(),
  headers,
  trace: z.boolean().default(true),
});
export const generateInput = z.object({
  url: z.string().trim().min(1).max(8_000),
  /** What the user wants from the page, in their words. */
  intent: z.string().trim().max(1_000).default(""),
  headers,
  request: pageRequest,
});
export const checkInput = z.object({
  ...definitionText,
  mode: z.enum(["shape", "subset", "exact"]).default("shape"),
  minCoverage: z.number().min(0).max(1).optional(),
  headers,
});

/** Time limits per kind, once a job has started. */
const SCRAPE_MS = 60_000;
const BROWSER_MS = 75_000;

export const inspectJob: JobHandler<z.output<typeof inspectInput>> = {
  pool: "fetch",
  timeoutMs: SCRAPE_MS,
  run: (input, { signal }) => inspectPage(input, signal),
};

export const networkJob: JobHandler<z.output<typeof networkInput>> = {
  pool: "browser",
  timeoutMs: BROWSER_MS,
  run: (input, { signal }) => {
    const url = normalizeUrl(input.url);
    return withHostSlot(url, signal, () => captureNetwork({ ...input, url }, signal));
  },
};

export const runJob: JobHandler<z.output<typeof runInput>> = {
  pool: "fetch",
  timeoutMs: SCRAPE_MS,
  run: (input, { signal }) => runDefinition(input, signal),
};

export const checkJob: JobHandler<z.output<typeof checkInput>> = {
  pool: "fetch",
  timeoutMs: SCRAPE_MS,
  run: (input, { signal }) => checkDefinition(input, signal),
};

/** Inputs the API accepts per kind; kinds missing here can't be submitted by clients. */
export const clientJobInputs: Partial<Record<JobKind, z.ZodType>> = {
  inspect: inspectInput,
  network: networkInput,
  run: runInput,
  check: checkInput,
  generate: generateInput,
};

/** A short label for lists of jobs: the URL, or the definition's name. */
export function labelFor(kind: JobKind, input: Record<string, unknown>): string {
  if (
    typeof input.url === "string" &&
    (kind === "inspect" || kind === "network" || kind === "generate")
  ) {
    return input.url;
  }
  if (typeof input.text === "string") {
    const name = /"name"\s*:\s*"([^"]{1,80})"|^name:\s*(\S{1,80})/m.exec(input.text);
    if (name) return name[1] ?? name[2]!;
  }
  return kind;
}
