import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { z } from "zod";
import {
  DEFINITION_FORMAT_VERSION,
  DEFINITION_SCHEMA_URL,
  definitionFormatVersion,
  defineScraper,
  inspect,
  type JsonSchema,
  type OutputIssue,
  run,
  runWithReport,
  type ScraperDefinition,
  ScraperDefinitionError,
  ScraperOutputValidationError,
  validateDefinition,
} from "../src/index.ts";
import { testScraper } from "../src/testing/index.ts";
import { failure, fixtureFetch, json } from "./helpers.ts";

const products = fixtureFetch({
  "https://api.example/products": json({
    items: [
      { name: "Widget", price: 5, tags: ["a"] },
      { name: "Gadget", price: "7", tags: [] },
    ],
  }),
});

const itemSchema: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1 },
    price: { type: "number", minimum: 0 },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["name", "price"],
  additionalProperties: false,
};
const outputSchema: JsonSchema = { type: "array", items: itemSchema };

const scraper = defineScraper({
  name: "products",
  source: { type: "json", url: "https://api.example/products" },
  extract: { path: "/items" },
  output: outputSchema,
  example: [{ name: "Widget", price: 5, tags: ["a"] }],
});

describe("definition output schema", () => {
  test("a valid result passes, unchanged", async () => {
    const definition: ScraperDefinition = {
      ...scraper,
      extract: { path: "/items/0" },
      output: itemSchema,
    };
    expect(await run(definition, { fetch: products.fetch })).toEqual({
      name: "Widget",
      price: 5,
      tags: ["a"],
    });
  });

  test("an invalid result throws ScraperOutputValidationError with JSON Pointer issues", async () => {
    const error = await failure(run(scraper, { fetch: products.fetch }));
    expect(error).toBeInstanceOf(ScraperOutputValidationError);
    expect(error.code).toBe("INVALID_OUTPUT");
    expect(error.origin).toBe("definition");
    expect(error.scraper).toBe("products");
    expect(error.issues).toEqual([
      {
        instancePath: "/1/price",
        schemaPath: "/items/properties/price/type",
        keyword: "type",
        message: 'Instance type "string" is invalid. Expected "number".',
        path: [1, "price"],
      },
    ] satisfies OutputIssue[]);
    expect(error.output).toEqual([
      { name: "Widget", price: 5, tags: ["a"] },
      { name: "Gadget", price: "7", tags: [] },
    ]);
    expect(error.message).toBe(
      'Output of "products" does not match the definition\'s "output" schema: /1/price: Instance type "string" is invalid. Expected "number".',
    );
  });

  test("runWithReport() validates too", async () => {
    const error = await failure(runWithReport(scraper, { fetch: products.fetch }));
    expect(error).toBeInstanceOf(ScraperOutputValidationError);
  });

  test("validateOutput: false skips the definition schema", async () => {
    const data = await run(scraper, { fetch: products.fetch, validateOutput: false });
    expect(data).toHaveLength(2);
  });

  test("a missing root result (null) is validated", async () => {
    const definition: ScraperDefinition = {
      ...scraper,
      extract: { path: "/nothing" },
      output: { type: "array" },
    };
    const error = await failure(run(definition, { fetch: products.fetch }));
    expect(error.issues[0]).toMatchObject({ instancePath: "", keyword: "type", path: [] });
    const nullable = { ...definition, output: { type: ["array", "null"] } } as ScraperDefinition;
    expect(await run(nullable, { fetch: products.fetch })).toBeNull();
  });

  test("defaults are annotations only: nothing is added or coerced", async () => {
    const definition: ScraperDefinition = {
      ...scraper,
      extract: { fields: { name: { path: "/items/0/name" } } },
      output: {
        type: "object",
        properties: { name: { type: "string" }, currency: { type: "string", default: "USD" } },
      },
    };
    expect(await run(definition, { fetch: products.fetch })).toEqual({ name: "Widget" });
  });

  test("keys with special characters map to Standard Schema paths", async () => {
    const definition: ScraperDefinition = {
      ...scraper,
      extract: { const: { "a/b": { "c~d": [1, "x"] } } },
      output: {
        type: "object",
        properties: {
          "a/b": {
            type: "object",
            properties: { "c~d": { type: "array", items: { type: "number" } } },
          },
        },
      },
      example: null,
    };
    const error = await failure(run(definition, { fetch: products.fetch }));
    expect(error.issues[0]).toMatchObject({
      instancePath: "/a~1b/c~0d/1",
      path: ["a/b", "c~d", 1],
    });
  });

  test("format, $defs, and $ref are supported", async () => {
    const definition: ScraperDefinition = {
      ...scraper,
      extract: { const: { link: "not a uri", items: [{ id: 1 }] } },
      output: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $defs: { item: { type: "object", required: ["id"] } },
        type: "object",
        properties: {
          link: { type: "string", format: "uri" },
          items: { type: "array", items: { $ref: "#/$defs/item" } },
        },
      },
      example: null,
    };
    const error = await failure(run(definition, { fetch: products.fetch }));
    expect(error.issues.map((issue: OutputIssue) => issue.keyword)).toEqual(["format"]);
  });

  test("the definition schema runs first, then options.schema on the same value", async () => {
    const { output: _output, ...withoutOutput } = scraper;
    const definition: ScraperDefinition = { ...withoutOutput, extract: { path: "/items/0" } };
    const strictObject: ScraperDefinition = { ...definition, output: itemSchema };
    const schema = z.object({ name: z.string(), price: z.number() }).transform((p) => p.price);
    const price = await run(strictObject, { fetch: products.fetch, schema });
    expectTypeOf(price).toEqualTypeOf<number>();
    expect(price).toBe(5);

    // The definition's schema fails first: the Standard Schema is not reached.
    let called = false;
    const spy = z.unknown().transform((value) => {
      called = true;
      return value;
    });
    const error = await failure(run(scraper, { fetch: products.fetch, schema: spy }));
    expect(error.origin).toBe("definition");
    expect(called).toBe(false);

    // A Standard Schema failure reports the runtime origin.
    const runtime = await failure(
      run(definition, { fetch: products.fetch, schema: z.object({ name: z.number() }) }),
    );
    expect(runtime).toBeInstanceOf(ScraperOutputValidationError);
    expect(runtime.origin).toBe("runtime");
    expect(runtime.issues[0].instancePath).toBeUndefined();
  });
});

describe("validating the output schema", () => {
  const issuesOf = (output: unknown) =>
    validateDefinition({ ...scraper, output, example: null } as unknown as ScraperDefinition);

  test("accepts well-formed schemas", () => {
    expect(issuesOf(outputSchema)).toEqual([]);
    expect(
      issuesOf({
        $id: "https://example.com/product",
        $defs: { price: { $anchor: "price", type: "number" } },
        type: "object",
        properties: {
          a: { $ref: "#/$defs/price" },
          b: { $ref: "#price" },
          c: { $ref: "https://example.com/product#/$defs/price" },
          d: { prefixItems: [{ type: "string" }], items: false },
          e: { patternProperties: { "^x-": true }, "x-custom-annotation": 1 },
        },
      }),
    ).toEqual([]);
  });

  test("rejects malformed schemas with JSON Pointers", () => {
    expect(issuesOf(true)).toEqual([
      { pointer: "/output", message: '"output" must be a JSON Schema object' },
    ]);
    expect(
      issuesOf({
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        properties: {
          a: { type: "text" },
          b: { pattern: "(" },
          c: { items: [{ type: "string" }] },
          d: { required: "name" },
          e: { minLength: -1 },
          f: "string",
          g: { anyOf: [] },
          "h/i": { multipleOf: 0 },
        },
        patternProperties: { "[": {} },
        definitions: {},
      }).map((issue) => issue.pointer),
    ).toEqual([
      "/output/$schema",
      "/output/properties/a/type",
      "/output/properties/b/pattern",
      "/output/properties/c/items",
      "/output/properties/d/required",
      "/output/properties/e/minLength",
      "/output/properties/f",
      "/output/properties/g/anyOf",
      "/output/properties/h~1i/multipleOf",
      "/output/patternProperties/[",
      "/output/definitions",
    ]);
  });

  test("rejects unresolvable and remote $refs", () => {
    expect(
      issuesOf({
        type: "object",
        properties: {
          a: { $ref: "#/$defs/missing" },
          b: { $ref: "https://json-schema.org/draft/2020-12/schema" },
        },
      }),
    ).toEqual([
      {
        pointer: "/output/properties/a/$ref",
        message: expect.stringContaining('Unresolved "$ref" "#/$defs/missing"'),
      },
      {
        pointer: "/output/properties/b/$ref",
        message: expect.stringContaining("remote schemas are not fetched"),
      },
    ]);
  });

  test("run() rejects a malformed output schema before any request", async () => {
    const { fetch, calls } = fixtureFetch({});
    const definition = { ...scraper, output: { type: "list" } } as unknown as ScraperDefinition;
    const error = await failure(run(definition, { fetch }));
    expect(error).toBeInstanceOf(ScraperDefinitionError);
    expect(error.issues[0].pointer).toBe("/output/type");
    expect(calls).toHaveLength(0);
  });
});

describe("testScraper() and the output schema", () => {
  test("reports an example that does not match output", async () => {
    const definition: ScraperDefinition = {
      ...scraper,
      extract: { path: "/items/0" },
      output: itemSchema,
      example: { name: "Widget", price: "5", tags: ["a"] },
    };
    const result = await testScraper(definition, { fetch: products.fetch, mode: "shape" });
    expect(result.pass).toBe(false);
    expect(result.differences).toContainEqual({
      path: "/price",
      kind: "schema",
      message:
        'The example does not match "output" at /price: Instance type "string" is invalid. Expected "number".',
    });
    const skipped = await testScraper(definition, {
      fetch: products.fetch,
      mode: "shape",
      validateOutput: false,
    });
    expect(skipped.differences.some((difference) => difference.kind === "schema")).toBe(false);
  });

  test("reports a run whose output fails the schema as an error", async () => {
    const result = await testScraper(scraper, { fetch: products.fetch });
    expect(result.pass).toBe(false);
    expect(result.error).toBeInstanceOf(ScraperOutputValidationError);
    expect(result.differences).toEqual([
      expect.objectContaining({
        kind: "error",
        message: expect.stringContaining("INVALID_OUTPUT"),
      }),
    ]);
  });

  test("passes when the example and the output satisfy it", async () => {
    const definition: ScraperDefinition = {
      ...scraper,
      extract: { path: "/items/0" },
      output: itemSchema,
      example: { name: "Widget", price: 5, tags: ["a"] },
    };
    expect((await testScraper(definition, { fetch: products.fetch, mode: "exact" })).pass).toBe(
      true,
    );
  });
});

describe("definition format version", () => {
  const unpkg = (version: string) =>
    `https://unpkg.com/@scrapeloom/core@${version}/schema/scraper-definition.schema.json`;

  const published = (version: number) =>
    `https://andrewkucz.github.io/scrapeloom/schema/v${version}/definition.json`;

  test("the schema URL names the current version, and is the published schema's $id", () => {
    expect(DEFINITION_SCHEMA_URL).toBe(published(DEFINITION_FORMAT_VERSION));
    expect(definitionFormatVersion({ $schema: DEFINITION_SCHEMA_URL })).toBe(
      DEFINITION_FORMAT_VERSION,
    );
    const schema = JSON.parse(
      readFileSync(new URL("../schema/scraper-definition.schema.json", import.meta.url), "utf8"),
    );
    expect(schema.$id).toBe(DEFINITION_SCHEMA_URL);
  });

  test.each([
    [published(2), 2],
    [published(10), 10],
    ["https://example.com/scrapeloom/schema/v9/definition.json", undefined],
    [unpkg("1"), 1],
    [unpkg("1.4.0"), 1],
    [unpkg("^1.2"), 1],
    [unpkg("1.x"), 1],
    [unpkg("2.0.0-beta.1"), 2],
    ["https://cdn.jsdelivr.net/npm/@scrapeloom/core@3/schema/scraper-definition.schema.json", 3],
    ["https://unpkg.com/@scrapeloom/core/schema/scraper-definition.schema.json", undefined],
    [unpkg("latest"), undefined],
    ["./node_modules/@scrapeloom/core/schema/scraper-definition.schema.json", undefined],
    ["https://example.com/my-schema.json", undefined],
  ])("definitionFormatVersion(%s) = %s", (url, version) => {
    expect(definitionFormatVersion({ $schema: url })).toBe(version);
  });

  test("no $schema declares no version", () => {
    expect(definitionFormatVersion({ name: "x" })).toBeUndefined();
    expect(definitionFormatVersion(null)).toBeUndefined();
  });

  test("current, npm, unversioned, and foreign $schema URLs are valid", () => {
    for (const $schema of [
      DEFINITION_SCHEMA_URL,
      unpkg("1.0.0"),
      unpkg("2"),
      "https://unpkg.com/@scrapeloom/core/schema/scraper-definition.schema.json",
      "./schema.json",
    ]) {
      expect(validateDefinition({ ...scraper, $schema })).toEqual([]);
    }
  });

  test("newer and older format versions are rejected with a clear issue", async () => {
    for (const $schema of [published(3), unpkg("3")]) {
      const newer = validateDefinition({ ...scraper, $schema });
      expect(newer).toEqual([{ pointer: "/$schema", message: expect.any(String) }]);
      expect(newer[0]!.message).toContain("format version 3");
      expect(newer[0]!.message).toContain("Upgrade @scrapeloom/core");
    }

    const older = validateDefinition({ ...scraper, $schema: unpkg("0.3.0") });
    expect(older[0]!.message).toContain("no longer supported");
    expect(older[0]!.message).toContain(DEFINITION_SCHEMA_URL);

    const { fetch, calls } = fixtureFetch({});
    const error = await failure(run({ ...scraper, $schema: published(3) }, { fetch }));
    expect(error).toBeInstanceOf(ScraperDefinitionError);
    expect(calls).toHaveLength(0);
  });

  test("inspect() suggestions declare the current format", async () => {
    const report = await inspect({
      url: "https://shop.example/",
      content:
        "<ul><li><a href=/a>A</a></li><li><a href=/b>B</a></li><li><a href=/c>C</a></li></ul>",
    });
    expect(report.suggestions.length).toBeGreaterThan(0);
    for (const { definition } of report.suggestions) {
      expect(definition.$schema).toBe(DEFINITION_SCHEMA_URL);
      expect(validateDefinition(definition)).toEqual([]);
    }
  });
});
