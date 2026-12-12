import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { stringify } from "yaml";
import { run, ScraperDefinitionError } from "../src/index.ts";
import { parseDefinition } from "../src/yaml/index.ts";
import { fixtureFetch, json } from "./helpers.ts";

const product = `# yaml-language-server: $schema=https://unpkg.com/@scrapeloom/core/schema/scraper-definition.schema.json
name: product
inputs:
  type: object
  properties:
    id: { type: string }
  required: [id]
source:
  type: json
  url: https://api.example/products/{id}
extract:
  fields:
    title: { path: /title }
    price: { path: /price, transform: number }
    released: { path: /released }
example:
  title: Widget
  price: 9.99
  released: 2024-05-01
exampleInputs: { id: "1" }
`;

/** Catches the error thrown by `parseDefinition`. */
const parseError = (text: string, options?: Parameters<typeof parseDefinition>[1]) => {
  try {
    parseDefinition(text, options);
  } catch (error) {
    expect(error).toBeInstanceOf(ScraperDefinitionError);
    return error as ScraperDefinitionError;
  }
  throw new Error("expected parseDefinition to throw");
};

const minimal = (extract: string) =>
  `name: t\nsource: { type: json, url: "https://api.example/" }\nextract: ${extract}\nexample: 1\n`;

describe("parseDefinition (YAML)", () => {
  test("parses and validates a YAML definition that runs like JSON", async () => {
    const definition = parseDefinition(product);
    expect(definition.name).toBe("product");
    expect(definition.example).toEqual({ title: "Widget", price: 9.99, released: "2024-05-01" });

    const { fetch } = fixtureFetch({
      "https://api.example/products/1": json({
        title: "Widget",
        price: "9.99",
        released: "2024-05-01",
      }),
    });
    expect(await run(definition, { inputs: { id: "1" }, fetch })).toEqual(definition.example);
  });

  test("uses the YAML 1.2 core schema: dates, yes/no, and on/off stay strings", () => {
    const definition = parseDefinition(
      minimal(
        "{ const: { date: 2024-01-01, time: 2024-01-01T10:00:00Z, yes: yes, off: off, octal: 012, nil: ~, flag: true } }",
      ),
    );
    expect(definition.extract).toEqual({
      const: {
        date: "2024-01-01",
        time: "2024-01-01T10:00:00Z",
        yes: "yes",
        off: "off",
        octal: 12,
        nil: null,
        flag: true,
      },
    });
  });

  test("rejects explicit YAML 1.1 and custom tags", () => {
    for (const value of ["!!timestamp 2024-01-01", "!!binary aGk=", "!env HOME"]) {
      const error = parseError(minimal(`{ const: ${value} }`));
      expect(error.code).toBe("INVALID_DEFINITION");
      expect(error.issues[0]).toMatchObject({ pointer: "", line: 3 });
      expect(error.issues[0]!.message).toMatch(/Unresolved tag/);
    }
    // Core schema tags are fine.
    expect(parseDefinition(minimal("{ const: !!str 2024 }")).extract).toEqual({ const: "2024" });
  });

  test("expands anchors, aliases and merge keys into independent copies", () => {
    const definition = parseDefinition(`name: t
x-defaults: &defaults
  type: json
  request: { headers: { accept: application/json } }
source:
  <<: *defaults
  url: https://api.example/a
sources:
  b:
    <<: *defaults
    url: https://api.example/b
extract: &title { path: /title }
fragments:
  title: *title
example: Widget
`);
    expect(definition.source).toEqual({
      type: "json",
      request: { headers: { accept: "application/json" } },
      url: "https://api.example/a",
    });
    expect(definition.sources!.b).toMatchObject({ type: "json", url: "https://api.example/b" });
    expect(definition.fragments!.title).toEqual(definition.extract);
    expect(definition.fragments!.title).not.toBe(definition.extract);
  });

  test("reports YAML syntax errors with line and column", () => {
    const error = parseError("name: t\nsource: [1, 2\nextract: x\n");
    expect(error.message).toMatch(
      /^Invalid YAML in scraper definition: .*\(line \d+, column \d+\)/,
    );
    expect(error.issues[0]).toMatchObject({ pointer: "", line: expect.any(Number) });
  });

  test("rejects duplicate keys, multiple documents, recursive aliases and alias bombs", () => {
    expect(parseError("name: a\nname: b\n").issues).toEqual([
      { pointer: "", message: "Map keys must be unique", line: 2, column: 1 },
    ]);
    expect(parseError(`${minimal("{ const: 1 }")}---\nname: b\n`).issues[0]!.message).toMatch(
      /multiple documents/,
    );
    expect(parseError(minimal("&a { fields: { self: *a } }")).issues).toEqual([
      expect.objectContaining({
        pointer: "/extract/fields/self",
        message: "A recursive alias cannot be represented as JSON",
        line: 3,
      }),
    ]);
    const bomb = ["a: &a [x, x, x, x, x, x, x, x, x, x]"];
    for (let level = 1; level < 6; level++) {
      const previous = String.fromCharCode(96 + level);
      bomb.push(
        `${String.fromCharCode(97 + level)}: &${String.fromCharCode(97 + level)} [${Array(10).fill(`*${previous}`).join(", ")}]`,
      );
    }
    expect(parseError(bomb.join("\n")).message).toMatch(/alias/i);
  });

  test("reports invalid definitions with JSON Pointers and positions", () => {
    const error = parseError(product.replace("transform: number", "transform: nubmer"));
    expect(error.code).toBe("INVALID_DEFINITION");
    expect(error.scraper).toBe("product");
    expect(error.issues).toEqual([
      expect.objectContaining({ pointer: "/extract/fields/price/transform", line: 14, column: 28 }),
    ]);
    expect(error.message).toMatch(
      /^Invalid scraper definition "product" \(YAML\): \/extract\/fields\/price\/transform \(line 14, column 28\): /,
    );
  });

  test("locates issues inside merged mappings", () => {
    const error = parseError(`name: t
x-base: &base
  type: json
  urll: https://api.example/
source:
  <<: *base
extract: { const: 1 }
example: 1
`);
    expect(error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pointer: "/source/urll", line: 4, column: 3 }),
      ]),
    );
  });

  test("rejects empty documents and non-object definitions", () => {
    expect(parseError("").issues[0]!.message).toMatch(/must be an object/);
    expect(parseError("- a\n- b\n").issues[0]!.message).toMatch(/must be an object/);
  });
});

describe("parseDefinition (JSON)", () => {
  const text = JSON.stringify(parseDefinition(product), null, 2);

  test("detects JSON, or follows the format option", () => {
    expect(parseDefinition(text)).toEqual(parseDefinition(product));
    expect(parseDefinition(`\uFEFF  ${text}`)).toEqual(parseDefinition(product));
    // JSON is YAML, so it also parses as YAML.
    expect(parseDefinition(text, { format: "yaml" })).toEqual(parseDefinition(product));
    // YAML is not JSON.
    expect(parseError(product, { format: "json" }).message).toMatch(/^Invalid JSON/);
  });

  test("reports JSON syntax errors and invalid definitions with positions", () => {
    const syntax = parseError('{\n  "name": "t",\n  "source": {"type": "json" "url": 1}\n}');
    expect(syntax.issues).toEqual([
      expect.objectContaining({ pointer: "", line: 3, column: expect.any(Number) }),
    ]);
    expect(syntax.issues[0]!.message).not.toMatch(/position/);

    const invalid = parseError(text.replace('"number"', '"nubmer"'));
    expect(invalid.message).toMatch(/^Invalid scraper definition "product" \(JSON\): /);
    expect(invalid.issues).toEqual([
      expect.objectContaining({ pointer: "/extract/fields/price/transform", line: 25 }),
    ]);
  });
});

describe("curated definitions", () => {
  const directory = new URL("../../definitions/definitions/", import.meta.url);
  const files = readdirSync(directory).filter((file) => file.endsWith(".json"));

  test("exist", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  test.each(files)("%s round-trips through YAML", (file) => {
    const original = JSON.parse(readFileSync(new URL(file, directory), "utf8"));
    const yaml = stringify(original);
    expect(parseDefinition(yaml, { format: "yaml" })).toEqual(original);
    expect(parseDefinition(yaml)).toEqual(original);
  });
});
