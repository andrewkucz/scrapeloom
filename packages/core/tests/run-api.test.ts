import { type } from "arktype";
import * as v from "valibot";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { z } from "zod";
import {
  defineScraper,
  run,
  runWithReport,
  ScraperDefinitionError,
  ScraperFetchError,
  ScraperInputError,
  ScraperOutputValidationError,
  type StandardSchemaV1,
} from "../src/index.ts";
import { fixtureFetch, json, failure } from "./helpers.ts";

const productApi = fixtureFetch({
  "https://api.example.com/products/123": json({
    id: 123,
    title: "Widget",
    price: "9.50",
    tags: ["a", "b"],
  }),
  "https://api.example.com/products/123?currency=EUR": json({
    id: 123,
    title: "Widget",
    price: "8.75",
    tags: [],
  }),
});

const scraper = defineScraper({
  name: "product",
  inputs: {
    type: "object",
    properties: {
      productId: { type: "string", pattern: "^\\d+$" },
      currency: { type: "string", enum: ["EUR", "USD"] },
    },
    required: ["productId"],
    additionalProperties: false,
  },
  source: { type: "json", url: "https://api.example.com/products/{productId}{?currency}" },
  extract: {
    fields: {
      id: { path: "/id" },
      name: { jsonata: "title" },
      price: { jsonata: "price", transform: "number" },
    },
  },
  example: { id: 123, name: "Widget", price: 9.5 },
});

interface Product {
  id: number;
  name: string;
  price: number;
}

describe("run()", () => {
  test("works without options for definitions without inputs", async () => {
    const { fetch } = fixtureFetch({ "https://api.example.com/status": json({ ok: true }) });
    const status = defineScraper({
      name: "status",
      source: { type: "json", url: "https://api.example.com/status" },
      extract: { jsonata: "ok" },
      example: true,
    });
    globalThis.fetch = fetch as typeof globalThis.fetch;
    const result = await run(status);
    expectTypeOf(result).toEqualTypeOf<unknown>();
    expect(result).toBe(true);
  });

  test("expands inputs into the URL template", async () => {
    const result = await run(scraper, { inputs: { productId: "123" }, fetch: productApi.fetch });
    expect(result).toEqual({ id: 123, name: "Widget", price: 9.5 });
    const eur = await run(scraper, {
      inputs: { productId: "123", currency: "EUR" },
      fetch: productApi.fetch,
    });
    expect(eur).toMatchObject({ price: 8.75 });
  });

  test("supports explicit, unvalidated generic typing", async () => {
    const product = await run<Product>(scraper, {
      inputs: { productId: "123" },
      fetch: productApi.fetch,
    });
    expectTypeOf(product).toEqualTypeOf<Product>();
    expect(product.name).toBe("Widget");
  });

  test("infers the output type from Zod, including transforms", async () => {
    const schema = z
      .object({ id: z.number(), name: z.string(), price: z.number() })
      .transform((p) => ({ ...p, label: `${p.name} (${p.price})` }));
    const product = await run(scraper, {
      inputs: { productId: "123" },
      schema,
      fetch: productApi.fetch,
    });
    expectTypeOf(product).toEqualTypeOf<{
      id: number;
      name: string;
      price: number;
      label: string;
    }>();
    expect(product.label).toBe("Widget (9.5)");
  });

  test("works with Valibot and ArkType", async () => {
    const valibot = v.object({ id: v.number(), name: v.string() });
    const fromValibot = await run(scraper, {
      inputs: { productId: "123" },
      schema: valibot,
      fetch: productApi.fetch,
    });
    expectTypeOf(fromValibot).toEqualTypeOf<{ id: number; name: string }>();
    expect(fromValibot).toEqual({ id: 123, name: "Widget" });

    const ark = type({ id: "number", name: "string", price: "number" });
    const fromArk = await run(scraper, {
      inputs: { productId: "123" },
      schema: ark,
      fetch: productApi.fetch,
    });
    expect(fromArk.price).toBe(9.5);
  });

  test("supports async Standard Schema validators", async () => {
    const schema: StandardSchemaV1<unknown, { name: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: async (value) => {
          await new Promise((resolve) => setTimeout(resolve, 1));
          return { value: { name: String((value as { name: unknown }).name).toUpperCase() } };
        },
      },
    };
    const result = await run(scraper, {
      inputs: { productId: "123" },
      schema,
      fetch: productApi.fetch,
    });
    expectTypeOf(result).toEqualTypeOf<{ name: string }>();
    expect(result).toEqual({ name: "WIDGET" });
  });

  test("throws ScraperOutputValidationError with structured issues", async () => {
    const schema = z.object({ id: z.string() });
    const error = await failure(
      run(scraper, { inputs: { productId: "123" }, schema, fetch: productApi.fetch }),
    );
    expect(error).toBeInstanceOf(ScraperOutputValidationError);
    expect(error.code).toBe("INVALID_OUTPUT");
    expect(error.issues[0].path).toEqual(["id"]);
    expect(error.output).toMatchObject({ id: 123 });
  });

  test("validates inputs before making any request", async () => {
    const { fetch, calls } = fixtureFetch({});
    const missing = await failure(run(scraper, { fetch }));
    expect(missing).toBeInstanceOf(ScraperInputError);
    expect(missing.issues).toContainEqual(expect.objectContaining({ keyword: "required" }));

    const wrong = await failure(run(scraper, { inputs: { productId: 123 }, fetch }));
    expect(wrong).toBeInstanceOf(ScraperInputError);
    expect(wrong.issues).toContainEqual(
      expect.objectContaining({ instancePath: "/productId", keyword: "type" }),
    );

    const extra = await failure(run(scraper, { inputs: { productId: "1", nope: true }, fetch }));
    expect(
      extra.issues.some(
        (issue: { keyword: string }) =>
          issue.keyword === "false" || issue.keyword === "additionalProperties",
      ),
    ).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test("applies schema defaults and does not coerce", async () => {
    const { fetch, calls } = fixtureFetch({ "https://x.test/search*": json([]) });
    const search = defineScraper({
      name: "search",
      inputs: {
        type: "object",
        properties: {
          q: { type: "string" },
          page: { type: "integer", default: 1, minimum: 1 },
          filters: {
            type: "object",
            properties: { sort: { type: "string", default: "relevance" } },
            default: {},
          },
        },
      },
      source: { type: "json", url: "https://x.test/search{?q,page}{&filters*}" },
      extract: { jsonata: "$" },
      example: [],
    });
    await run(search, { inputs: { q: "shoes" }, fetch });
    expect(calls[0]!.url).toBe("https://x.test/search?q=shoes&page=1&sort=relevance");
    await expect(run(search, { inputs: { page: "2" }, fetch })).rejects.toBeInstanceOf(
      ScraperInputError,
    );
  });

  test("rejects invalid definitions before running", async () => {
    const error = await failure(
      run({
        name: "bad",
        source: { type: "json", url: "{oops" },
        extract: { css: "a", jsonata: "b" },
      } as never),
    );
    expect(error).toBeInstanceOf(ScraperDefinitionError);
    expect(error.issues.map((issue: { pointer: string }) => issue.pointer)).toEqual(
      expect.arrayContaining(["/example", "/source/url", "/extract"]),
    );
  });

  test("merges runtime fetchOptions over definition request settings", async () => {
    const { fetch, calls } = fixtureFetch({ "https://x.test/*": json({ ok: 1 }) });
    const def = defineScraper({
      name: "headers",
      source: {
        type: "json",
        url: "https://x.test/data",
        request: {
          method: "POST",
          headers: {
            "X-Client": "definition",
            Accept: "application/vnd.api+json",
            "X-Computed": { jsonata: "'v' & $string(version)" },
          },
          body: { type: "json", jsonata: "{ 'query': q }" },
          cache: "no-store",
        },
        variables: { version: { const: 2 }, q: { const: "hello" } },
      },
      extract: { jsonata: "ok" },
      example: 1,
    });
    const controller = new AbortController();
    await run(def, {
      fetch,
      fetchOptions: {
        headers: { "x-client": "runtime", Authorization: "Bearer secret" },
        signal: controller.signal,
        cache: "reload",
      },
    });
    const call = calls[0]!;
    expect(call.init?.method).toBe("POST");
    expect(call.headers.get("x-client")).toBe("runtime");
    expect(call.headers.get("authorization")).toBe("Bearer secret");
    expect(call.headers.get("accept")).toBe("application/vnd.api+json");
    expect(call.headers.get("x-computed")).toBe("v2");
    expect(call.headers.get("content-type")).toBe("application/json");
    expect(call.body).toBe('{"query":"hello"}');
    expect(call.init?.cache).toBe("reload");
    expect(call.init?.signal).toBeInstanceOf(AbortSignal);
  });

  test("honours the caller's abort signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await failure(
      run(scraper, {
        inputs: { productId: "123" },
        fetch: productApi.fetch,
        fetchOptions: { signal: controller.signal },
      }),
    );
    expect(error).toBeInstanceOf(ScraperFetchError);
    expect(error.code).toBe("ABORTED");
  });

  test("runWithReport returns diagnostics and a request log", async () => {
    const report = await runWithReport<Product>(scraper, {
      inputs: { productId: "123" },
      fetch: productApi.fetch,
    });
    expectTypeOf(report.data).toEqualTypeOf<Product>();
    expect(report.requests).toEqual([
      expect.objectContaining({
        method: "GET",
        url: "https://api.example.com/products/123",
        status: 200,
        attempts: 1,
      }),
    ]);
    expect(report.durationMs).toBeGreaterThanOrEqual(0);
  });
});
