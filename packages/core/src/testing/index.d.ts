/**
 * `@scrapeloom/core/testing` — snapshot tests for definitions.
 *
 * A definition's required `example` doubles as a snapshot: `testScraper()`
 * runs the definition (usually against recorded fixtures) and compares the
 * output with `example`, so a site change or a definition edit that breaks
 * the output shape fails a test instead of production.
 *
 * ```ts
 * import { assertScraper, loadFixtures } from "@scrapeloom/core/testing";
 *
 * test("product definition", async () => {
 *   await assertScraper(product, { fixtures: await loadFixtures("fixtures/product.json") });
 * });
 * ```
 */
import { type ScraperError } from "../errors/index.ts";
import type { ScraperDefinition } from "../types/definition.ts";
import type { RunOptions, RunReport } from "../types/options.ts";
import { type CompareMode, type Difference } from "./compare.ts";
import { type Fixture } from "./fixtures.ts";
export { compareWithExample, formatDifferences } from "./compare.ts";
export type { CompareMode, CompareOptions, Difference } from "./compare.ts";
export { loadFixtures, recordFetch, replayFetch, saveFixtures } from "./fixtures.ts";
export type { Fixture, FixtureFile, Recorder, ReplayOptions } from "./fixtures.ts";
export interface TestScraperOptions extends Omit<RunOptions, "schema" | "trace"> {
  /** Recorded responses to replay (instead of `fetch`). Unmatched requests fail. */
  fixtures?: readonly Fixture[];
  /** Run inputs. Default (when neither `inputs` nor `url` is given): the definition's `exampleInputs` and `exampleUrl`. */
  inputs?: Record<string, unknown>;
  /** How strictly the output must match `example`. Default `shape`. */
  mode?: CompareMode;
  /** JSON Pointers (with `*` wildcards) excluded from the comparison. */
  ignore?: readonly string[];
  /** Fail when any field's coverage (see `RunReport.fields`) is below this ratio (0–1). */
  minCoverage?: number;
}
export interface ScraperTestResult {
  pass: boolean;
  differences: Difference[];
  /** The run's output (`undefined` when it failed). */
  data: unknown;
  /** The run report (`undefined` when it failed). */
  report?: RunReport<unknown>;
  /** The error, when the run failed. */
  error?: ScraperError | Error;
}
/**
 * Runs a definition and compares its output with its `example`.
 * Never throws for scraping failures: they are reported as an `error` difference.
 */
export declare function testScraper(
  definition: ScraperDefinition,
  options?: TestScraperOptions,
): Promise<ScraperTestResult>;
/**
 * Like {@link testScraper}, but throws an `Error` listing every difference
 * when the output does not match the example. Returns the result otherwise.
 */
export declare function assertScraper(
  definition: ScraperDefinition,
  options?: TestScraperOptions,
): Promise<ScraperTestResult>;
