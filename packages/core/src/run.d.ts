import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { ScraperDefinition } from "./types/definition.ts";
import type { RunOptions, RunReport } from "./types/options.ts";
/** Options without an output schema. */
export type UnvalidatedRunOptions = Omit<RunOptions, "schema"> & {
  schema?: undefined;
};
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
 * @throws ScraperDefinitionError | ScraperInputError | ScraperTemplateError |
 *   ScraperFetchError | ScraperSourceError | ScraperExtractionError |
 *   ScraperOutputValidationError
 */
export declare function run<TSchema extends StandardSchemaV1>(
  definition: ScraperDefinition,
  options: ValidatedRunOptions<TSchema>,
): Promise<StandardSchemaV1.InferOutput<TSchema>>;
export declare function run<T = unknown>(
  definition: ScraperDefinition,
  options?: UnvalidatedRunOptions,
): Promise<T>;
/** Forwarding arbitrary `RunOptions` (schema possibly undefined): the result is `unknown`. */
export declare function run(definition: ScraperDefinition, options?: RunOptions): Promise<unknown>;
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
export declare function runWithReport<TSchema extends StandardSchemaV1>(
  definition: ScraperDefinition,
  options: ValidatedRunOptions<TSchema>,
): Promise<RunReport<StandardSchemaV1.InferOutput<TSchema>>>;
export declare function runWithReport<T = unknown>(
  definition: ScraperDefinition,
  options?: UnvalidatedRunOptions,
): Promise<RunReport<T>>;
export declare function runWithReport(
  definition: ScraperDefinition,
  options?: RunOptions,
): Promise<RunReport<unknown>>;
/**
 * Identity helper that gives definitions written in TypeScript full
 * autocomplete and type checking while preserving literal types.
 */
export declare function defineScraper<const T extends ScraperDefinition>(definition: T): T;
