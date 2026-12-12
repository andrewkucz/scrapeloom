// Definitions use JSON Schema-style `if`/`then`/`else`; `then` is data, never a function.
// oxlint-disable unicorn/no-thenable

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Validator } from "@cfworker/json-schema";
import { describe, expect, test } from "vite-plus/test";

const schemaUrl = new URL("../schema/scraper-definition.schema.json", import.meta.url);
const schema = JSON.parse(readFileSync(schemaUrl, "utf8"));
const validator = new Validator(schema, "7", false);

const valid = [
  {
    $schema: "https://unpkg.com/@scrapeloom/core@1/schema/scraper-definition.schema.json",
    name: "products",
    inputs: { type: "object", properties: { q: { type: "string" } } },
    source: {
      type: "html",
      url: "https://shop.test/search{?q,page}",
      request: { headers: { "X-Token": { jsonata: "$inputs.token" } }, retry: 2 },
      pagination: { type: "increment", variable: "page", maxPages: 3 },
    },
    sources: { reviews: { type: "json", url: "https://api.shop.test/reviews" } },
    fragments: { price: { css: ".price", transform: ["trim", "number"] } },
    extract: {
      css: ".product",
      all: true,
      fields: {
        name: { css: "h2", missing: "error" },
        price: { $ref: "#/fragments/price" },
        image: { css: "img", attr: "src" },
        stars: { from: { source: "reviews" }, jsonata: "$average(stars)" },
        ld: { from: { embedded: { kind: "json-ld", match: "`@type`='Product'" } }, path: "/sku" },
        state: {
          if: { css: ".sold-out", value: "exists" },
          then: { const: "sold out" },
          else: { const: "available" },
        },
        detail: {
          follow: { type: "rsc", url: { css: "a", attr: "href" }, match: "$exists(product)" },
          extract: { jsonata: "product" },
        },
        api: {
          follow: {
            type: "json",
            url: "https://api.shop.test/items/{id}{?cursor}",
            variables: { id: { css: ":scope", attr: "data-id" } },
            request: { method: "POST", body: { type: "json", value: { a: 1 } }, timeout: 5000 },
            pagination: { type: "cursor", variable: "cursor", cursor: { jsonata: "next" } },
          },
          extract: { jsonata: "items" },
        },
        "x-note": { const: 1 },
      },
    },
    example: [{ name: "Widget" }],
    "x-owner": "team",
  },
];

describe("published definition JSON Schema", () => {
  test.each(valid.map((definition, index) => ({ index, definition })))(
    "accepts valid definition #$index",
    ({ definition }) => {
      const result = validator.validate(definition);
      expect(
        result.errors.filter((e) => e.keyword !== "$ref" && e.keyword !== "anyOf").slice(0, 3),
      ).toEqual([]);
      expect(result.valid).toBe(true);
    },
  );

  test.each([
    [
      "unknown key",
      {
        name: "x",
        source: { type: "html", url: "u" },
        extract: { css: "a", selector: "b" },
        example: null,
      },
    ],
    [
      "bad source type",
      { name: "x", source: { type: "pdf", url: "u" }, extract: {}, example: null },
    ],
    [
      "two kinds",
      {
        name: "x",
        source: { type: "html", url: "u" },
        extract: { css: "a", jsonata: "b" },
        example: null,
      },
    ],
    ["missing example", { name: "x", source: { type: "html", url: "u" }, extract: {} }],
  ])("rejects %s", (_name, definition) => {
    expect(validator.validate(definition).valid).toBe(false);
  });

  test("is up to date with the TypeScript types", () => {
    const script = new URL("../scripts/generate-schema.mjs", import.meta.url).pathname;
    expect(() => execFileSync("node", [script, "--check"], { stdio: "pipe" })).not.toThrow();
  }, 60_000);
});
