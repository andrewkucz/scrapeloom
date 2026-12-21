import type { StandardSchemaV1 } from "@standard-schema/spec";
import { compileDefinition } from "./definition/compile.ts";
import type { SourceDocument } from "./engine/document.ts";
import { sourceVariables, withSourcePages } from "./engine/sources.ts";
import type { RunState } from "./engine/state.ts";
import { materialize, OMIT } from "./extract/context.ts";
import { evaluate, finalize, withoutMissingPolicy } from "./extract/evaluate.ts";
import type { Scope } from "./extract/scope.ts";
import { inputsFromUrl } from "./inputs/url.ts";
import { validateInputs } from "./inputs/validate.ts";
import type { ScraperDefinition } from "./types/definition.ts";
import type { RunOptions, RunReport } from "./types/options.ts";
import { validateDefinitionOutput } from "./validation/output.ts";
import { validateOutput } from "./validation/standard-schema.ts";

/** Options without an output schema. */
export type UnvalidatedRunOptions = Omit<RunOptions, "schema"> & { schema?: undefined };

/** Options with a Standard Schema; the result type is inferred from it. */
export type ValidatedRunOptions<TSchema extends StandardSchemaV1> = RunOptions<TSchema> & {
  schema: TSchema;
};

/**
 * Executes a scraper definition and returns the extracted data.
 *
 * @example
 * ```ts
 * const data = await run(definition);                          // unknown
 * const data = await run<Product>(definition, { inputs });     // Product (unvalidated)
 * const data = await run(definition, { schema: ProductSchema }); // inferred & validated
 * const data = await run(definition, { url: "https://shop.example/p/123" }); // inputs from the URL
 * ```
 *
 * The result is validated against the definition's `output` JSON Schema
 * (when present, unless `validateOutput: false`) and then against
 * `options.schema` (when given).
 *
 * @throws ScraperDefinitionError | ScraperInputError | ScraperTemplateError |
 *   ScraperFetchError | ScraperSourceError | ScraperExtractionError |
 *   ScraperOutputValidationError
 */
export function run<TSchema extends StandardSchemaV1>(
  definition: ScraperDefinition,
  options: ValidatedRunOptions<TSchema>,
): Promise<StandardSchemaV1.InferOutput<TSchema>>;
export function run<T = unknown>(
  definition: ScraperDefinition,
  options?: UnvalidatedRunOptions,
): Promise<T>;
/** Forwarding arbitrary `RunOptions` (schema possibly undefined): the result is `unknown`. */
export function run(definition: ScraperDefinition, options?: RunOptions): Promise<unknown>;
export async function run(
  definition: ScraperDefinition,
  options: RunOptions = {},
): Promise<unknown> {
  const report = await execute(definition, options, false);
  return report.data;
}

/**
 * Like {@link run}, but also returns diagnostics (missing values, fallbacks,
 * skipped payloads, pagination, retries), a log of the requests made, and
 * per-field coverage. Pass `trace: true` for a per-field evaluation log.
 *
 * @example
 * ```ts
 * const report = await runWithReport(definition, { inputs, trace: true });
 * for (const field of report.fields) {
 *   if (field.coverage < 1) console.warn(`${field.path}: ${field.missing}/${field.total} missing`);
 * }
 * ```
 */
export function runWithReport<TSchema extends StandardSchemaV1>(
  definition: ScraperDefinition,
  options: ValidatedRunOptions<TSchema>,
): Promise<RunReport<StandardSchemaV1.InferOutput<TSchema>>>;
export function runWithReport<T = unknown>(
  definition: ScraperDefinition,
  options?: UnvalidatedRunOptions,
): Promise<RunReport<T>>;
export function runWithReport(
  definition: ScraperDefinition,
  options?: RunOptions,
): Promise<RunReport<unknown>>;
export async function runWithReport(
  definition: ScraperDefinition,
  options: RunOptions = {},
): Promise<RunReport<unknown>> {
  return execute(definition, options, true);
}

/**
 * Identity helper that gives definitions written in TypeScript full
 * autocomplete and type checking while preserving literal types.
 */
export function defineScraper<const T extends ScraperDefinition>(definition: T): T {
  return definition;
}

async function execute(
  definition: ScraperDefinition,
  options: RunOptions,
  collect: boolean,
): Promise<RunReport<unknown>> {
  const started = Date.now();
  const compiled = compileDefinition(definition);
  const def = compiled.definition;
  const provided =
    options.url !== undefined
      ? { ...inputsFromUrl(def, options.url), ...options.inputs }
      : options.inputs;
  const inputs = validateInputs(def.inputs, provided, def.name);

  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new TypeError("No fetch implementation available; pass options.fetch");
  }

  const controller = new AbortController();
  const state: RunState = {
    scraper: def.name,
    definition: compiled,
    inputs,
    fetch: fetchImpl,
    fetchOptions: options.fetchOptions ?? {},
    limits: compiled.limits,
    diagnostics: [],
    requests: [],
    namedSources: new Map(),
    responses: new Map(),
    runSignal: controller.signal,
    requestCount: 0,
    nextRequestAt: 0,
    ...(collect
      ? {
          collector: {
            fields: new Map(),
            ...(options.trace ? { trace: [] } : {}),
            truncated: false,
          },
        }
      : {}),
  };

  const rootScope: Scope = {
    state,
    doc: placeholderDocument(),
    bindings: {},
    path: "$",
    depth: 0,
    page: 1,
  };

  let extracted: unknown;
  try {
    const variables = await sourceVariables(def.source.variables, inputs, { ...inputs }, rootScope);
    // With pagination, `default`/`missing` apply to the combined result, so that
    // empty pages are still recognised as empty and stop pagination.
    const paginated = def.source.pagination !== undefined;
    const pageExtractor = paginated ? withoutMissingPolicy(def.extract) : def.extract;
    extracted = await withSourcePages(def.source, variables, rootScope, async (doc, page) => {
      const value = await evaluate(pageExtractor, doc.root, { ...rootScope, doc, page });
      return value === OMIT ? undefined : materialize(value);
    });
    if (paginated) extracted = finalize(def.extract, extracted, rootScope);
  } catch (error) {
    // Cancel requests still in flight (e.g. concurrent follows) before rejecting.
    controller.abort(error);
    throw error;
  }

  const output = extracted === undefined || extracted === OMIT ? null : extracted;
  // The definition's own contract first, then the caller's (possibly transforming) Standard Schema.
  if (def.output !== undefined && options.validateOutput !== false)
    validateDefinitionOutput(def.output, output, def.name);
  const data = options.schema ? await validateOutput(options.schema, output, def.name) : output;

  const collector = state.collector;
  return {
    data,
    diagnostics: state.diagnostics,
    requests: state.requests,
    fields: collector ? [...collector.fields.values()] : [],
    ...(collector?.trace ? { trace: collector.trace } : {}),
    ...(collector?.truncated ? { traceTruncated: true } : {}),
    durationMs: Date.now() - started,
  };
}

function placeholderDocument(): SourceDocument {
  return {
    sourceType: "json",
    url: "",
    safeUrl: "",
    baseUrl: "",
    response: { url: "", status: 0, headers: {}, contentType: null, links: [] },
    text: "",
    root: undefined,
    cache: new Map(),
  };
}
