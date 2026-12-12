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
import { isScraperError, type ScraperError } from "../errors/index.ts";
import { runWithReport } from "../run.ts";
import type { ScraperDefinition } from "../types/definition.ts";
import type { RunOptions, RunReport } from "../types/options.ts";
import { outputIssues } from "../validation/output.ts";
import {
  type CompareMode,
  compareWithExample,
  type Difference,
  formatDifferences,
} from "./compare.ts";
import { type Fixture, replayFetch } from "./fixtures.ts";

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
 * Runs a definition and compares its output with its `example`. When the
 * definition has an `output` schema, the `example` must also satisfy it
 * (`schema` differences), and the run validates its result against it.
 * Never throws for scraping failures: they are reported as an `error` difference.
 */
export async function testScraper(
  definition: ScraperDefinition,
  options: TestScraperOptions = {},
): Promise<ScraperTestResult> {
  const { fixtures, mode, ignore, minCoverage, inputs, ...runOptions } = options;
  // The example documents the output, so it must satisfy the definition's own output contract.
  const schemaDifferences: Difference[] =
    definition.output !== undefined && runOptions.validateOutput !== false
      ? exampleSchemaDifferences(definition)
      : [];
  const fetch = fixtures ? replayFetch(fixtures) : runOptions.fetch;
  // Without explicit inputs or url, run the definition's own example (exampleUrl and/or exampleInputs).
  const useExample = inputs === undefined && runOptions.url === undefined;
  const runInputs = useExample
    ? (definition.exampleInputs as Record<string, unknown> | undefined)
    : inputs;
  const runUrl = useExample ? definition.exampleUrl : runOptions.url;

  let report: RunReport<unknown>;
  try {
    report = await runWithReport(definition, {
      ...runOptions,
      ...(fetch ? { fetch } : {}),
      ...(runInputs ? { inputs: runInputs } : {}),
      ...(runUrl !== undefined ? { url: runUrl } : {}),
    });
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    return {
      pass: false,
      data: undefined,
      error,
      differences: [
        ...schemaDifferences,
        {
          path: "",
          kind: "error",
          message: `The run failed${isScraperError(error) ? ` (${error.code})` : ""}: ${error.message}`,
        },
      ],
    };
  }

  const differences = [
    ...schemaDifferences,
    ...compareWithExample(definition.example, report.data, {
      ...(mode ? { mode } : {}),
      ...(ignore ? { ignore } : {}),
    }),
  ];
  if (minCoverage !== undefined) {
    for (const field of report.fields) {
      if (field.coverage < minCoverage && field.omitted < field.total) {
        differences.push({
          path: field.path,
          kind: "coverage",
          expected: minCoverage,
          actual: field.coverage,
          message: `Field ${field.path} was found in ${field.found}/${field.total} evaluations (coverage ${field.coverage} < ${minCoverage})`,
        });
      }
    }
  }
  return { pass: differences.length === 0, differences, data: report.data, report };
}

/**
 * Like {@link testScraper}, but throws an `Error` listing every difference
 * when the output does not match the example. Returns the result otherwise.
 */
export async function assertScraper(
  definition: ScraperDefinition,
  options: TestScraperOptions = {},
): Promise<ScraperTestResult> {
  const result = await testScraper(definition, options);
  if (!result.pass) {
    const error = new Error(
      `Scraper "${definition.name}" does not match its example (${result.differences.length} difference${result.differences.length === 1 ? "" : "s"}):\n${formatDifferences(result.differences)}`,
      result.error ? { cause: result.error } : undefined,
    );
    error.name = "ScraperTestError";
    throw error;
  }
  return result;
}

function exampleSchemaDifferences(definition: ScraperDefinition): Difference[] {
  let issues;
  try {
    issues = outputIssues(definition.output!, definition.example);
  } catch {
    // An invalid `output` schema: the run reports it as a definition error.
    return [];
  }
  return issues.map((issue) => ({
    path: issue.instancePath ?? "",
    kind: "schema",
    message: `The example does not match "output" at ${issue.instancePath || "/"}: ${issue.message}`,
  }));
}
