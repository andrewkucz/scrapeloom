// Definitions use JSON Schema-style `if`/`then`/`else`; `then` is data, never a function.
// oxlint-disable unicorn/no-thenable

import { describe, expect, test } from "vite-plus/test";
import { validateDefinition } from "../src/index.ts";

const base = {
  name: "d",
  source: { type: "html", url: "https://x.test/{id}" },
  extract: { css: "h1" },
  example: "Title",
};

const pointers = (definition: unknown) =>
  validateDefinition(definition).map((issue) => issue.pointer);
const messages = (definition: unknown) =>
  validateDefinition(definition).map((issue) => `${issue.pointer} ${issue.message}`);

describe("validateDefinition", () => {
  test("accepts a minimal valid definition", () => {
    expect(validateDefinition(base)).toEqual([]);
  });

  test("requires name, source, extract and example", () => {
    expect(pointers({})).toEqual(
      expect.arrayContaining(["/name", "/source", "/extract", "/example"]),
    );
    expect(pointers({ ...base, example: undefined })).toEqual(["/example"]);
    expect(validateDefinition({ ...base, example: null })).toEqual([]);
  });

  test("reports unknown properties (typos) but allows x- extensions", () => {
    expect(messages({ ...base, extract: { css: "h1", atr: "href" } })).toEqual([
      '/extract/atr Unknown property "atr"',
    ]);
    expect(
      validateDefinition({ ...base, "x-owner": "team", extract: { css: "h1", "x-note": 1 } }),
    ).toEqual([]);
  });

  test("rejects multiple kinds and string shorthands", () => {
    expect(messages({ ...base, extract: { css: "a", jsonata: "b" } })[0]).toContain("only one of");
    expect(messages({ ...base, extract: { fields: { title: "h1" } } })[0]).toContain(
      'did you mean { "css": "h1" }',
    );
  });

  test("validates CSS selectors, JSONata, regexes, JSON Pointers, and URI templates", () => {
    const issues = pointers({
      ...base,
      source: { type: "html", url: "https://x.test/{bad var}" },
      extract: {
        fields: {
          css: { css: "a[" },
          jsonata: { jsonata: "items[" },
          regex: { css: "a", transform: { regex: "(" } },
          pointer: { path: "no-slash" },
          filter: { css: "a", all: true, filter: "((" },
        },
      },
    });
    expect(issues).toEqual(
      expect.arrayContaining([
        "/source/url",
        "/extract/fields/css/css",
        "/extract/fields/jsonata/jsonata",
        "/extract/fields/regex/transform/regex",
        "/extract/fields/pointer/path",
        "/extract/fields/filter/filter",
      ]),
    );
  });

  test("validates transforms, enums, and conditional structure", () => {
    expect(
      pointers({
        ...base,
        extract: {
          fields: {
            a: { css: "a", transform: "shout" },
            b: { css: "a", value: "inner" },
            c: { css: "a", missing: "maybe" },
            d: { if: { css: "a" } },
            e: { css: "a", then: { const: 1 } },
            f: { css: "a", fields: {}, extract: { css: "b" } },
          },
        },
      }),
    ).toEqual([
      "/extract/fields/a/transform",
      "/extract/fields/b/value",
      "/extract/fields/c/missing",
      "/extract/fields/d",
      "/extract/fields/e",
      "/extract/fields/f",
    ]);
  });

  test("validates $ref targets, named sources, and from references", () => {
    expect(
      pointers({
        ...base,
        sources: { reviews: { type: "json", url: "https://x.test/r" } },
        fragments: { ok: { css: "a" } },
        extract: {
          fields: {
            good: { $ref: "#/fragments/ok" },
            bad: { $ref: "#/fragments/nope" },
            remote: { $ref: "https://example.com/schema" },
            source: { from: { source: "reviewz" } },
            fromBad: { from: "everything" },
          },
        },
      }),
    ).toEqual([
      "/extract/fields/bad/$ref",
      "/extract/fields/remote/$ref",
      "/extract/fields/source/from/source",
      "/extract/fields/fromBad/from",
    ]);
  });

  test("validates pagination against the URL template", () => {
    expect(
      messages({
        ...base,
        source: {
          type: "json",
          url: "https://x.test/items",
          pagination: { type: "increment", variable: "page" },
        },
      }),
    ).toEqual([
      '/source/pagination/variable The URL template does not use the pagination variable "page"',
    ]);
    expect(
      pointers({
        ...base,
        source: { type: "json", url: "https://x.test/{?page}", pagination: { type: "pages" } },
      }),
    ).toEqual(["/source/pagination/type"]);
  });

  test("validates request settings", () => {
    expect(
      pointers({
        ...base,
        source: {
          type: "json",
          url: "https://x.test/",
          request: {
            method: "GET /x",
            headers: { "bad header": "x", ok: 1 },
            body: { type: "yaml" },
            timeout: -1,
            fetch: true,
          },
        },
      }),
    ).toEqual(
      expect.arrayContaining([
        "/source/request/method",
        "/source/request/headers/bad header",
        "/source/request/headers/ok",
        "/source/request/body",
        "/source/request/timeout",
        "/source/request/fetch",
      ]),
    );
  });

  test("requires JSON-serializable definitions", () => {
    expect(messages({ ...base, example: () => 1 })[0]).toContain("JSON-serializable");
    expect(messages({ ...base, example: new Date() })[0]).toContain("Date instance");
    const cyclic: Record<string, unknown> = { ...base };
    cyclic.metadata = { self: cyclic };
    expect(messages(cyclic)[0]).toContain("circular");
  });

  test("validates the inputs JSON Schema shape", () => {
    expect(pointers({ ...base, inputs: { type: "array" } })).toEqual(["/inputs/type"]);
    expect(pointers({ ...base, inputs: "string" })).toEqual(["/inputs"]);
  });

  test("checks embedded and RSC selectors", () => {
    expect(
      pointers({
        ...base,
        source: {
          type: "embedded-json",
          url: "https://x.test/",
          kind: ["json-ld", "yaml"],
          match: "(",
        },
      }),
    ).toEqual(["/source/kind", "/source/match"]);
    expect(
      pointers({ ...base, source: { type: "rsc", url: "https://x.test/", select: "everything" } }),
    ).toEqual(["/source/select"]);
  });
});
