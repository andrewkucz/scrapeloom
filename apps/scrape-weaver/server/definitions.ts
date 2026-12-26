import { checkScraper, runWithReport, ScraperDefinitionError } from "@scrapeloom/core";
import { parseDefinition } from "@scrapeloom/core/yaml";
import { catalog, getDefinition } from "@scrapeloom/definitions";
import { egressFetch } from "./egress.ts";
import type {
  CatalogDefinition,
  CheckRequest,
  CheckResult,
  DefinitionText,
  RunRequest,
  RunResult,
  ValidateResult,
} from "./types.ts";

/** Parses and validates; issues carry line and column in the text. */
export function validate({ text, format }: DefinitionText): ValidateResult {
  try {
    const definition = parseDefinition(text, { format });
    return { issues: [], name: definition.name };
  } catch (error) {
    if (error instanceof ScraperDefinitionError) return { issues: [...error.issues], name: null };
    throw error;
  }
}

/** Header values the user typed, sent with every request of a run. */
function fetchOptions(headers: Record<string, string>, signal: AbortSignal): RequestInit {
  return Object.keys(headers).length > 0 ? { headers, signal } : { signal };
}

export async function runDefinition(request: RunRequest, signal: AbortSignal): Promise<RunResult> {
  const definition = parseDefinition(request.text, { format: request.format });
  const report = await runWithReport(definition, {
    ...(request.inputs ? { inputs: request.inputs } : {}),
    ...(request.url ? { url: request.url } : {}),
    trace: request.trace,
    fetch: egressFetch({ signal }),
    fetchOptions: fetchOptions(request.headers, signal),
  });
  return { report };
}

/** A live health check against the definition's own example inputs. */
export async function checkDefinition(
  request: CheckRequest,
  signal: AbortSignal,
): Promise<CheckResult> {
  const definition = parseDefinition(request.text, { format: request.format });
  const result = await checkScraper(definition, {
    mode: request.mode,
    ...(request.minCoverage !== undefined ? { minCoverage: request.minCoverage } : {}),
    timeout: 45_000,
    signal,
    includeData: true,
    fetch: egressFetch({ signal }),
    fetchOptions: Object.keys(request.headers).length > 0 ? { headers: request.headers } : {},
  });
  return { result };
}

export function listCatalog(): CatalogDefinition[] {
  return catalog.map((entry) => ({
    ...entry,
    inputs: [...entry.inputs],
    definition: getDefinition(entry.name),
  }));
}
