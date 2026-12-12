import { describe, expect, test } from "vite-plus/test";
import { type Extractor, run, ScraperSourceError } from "../src/index.ts";
import { fixtureFetch, json, text, failure } from "./helpers.ts";

const data = {
  store: { name: "Acme", currency: "USD" },
  items: [
    {
      id: 1,
      title: "Alpha",
      price: 10,
      tags: ["new"],
      descriptionHtml: "<p>Great <b>value</b></p>",
    },
    { id: 2, title: "Beta", price: 25, tags: [] },
    { id: 3, title: "Gamma", price: 5, tags: ["sale", "new"] },
  ],
  "weird/key": { "~tilde": 1 },
};

const { fetch } = fixtureFetch({ "https://api.example/data": json(data) });
const scrape = (extract: Extractor) =>
  run(
    {
      name: "json",
      source: { type: "json", url: "https://api.example/data" },
      extract,
      example: null,
    },
    { fetch, inputs: { minPrice: 8 } },
  );

describe("JSONata extraction", () => {
  test("queries, filters, maps, and aggregates", async () => {
    expect(await scrape({ jsonata: "items[price > 8].title" })).toEqual(["Alpha", "Beta"]);
    expect(await scrape({ jsonata: "$sum(items.price)" })).toBe(40);
    expect(await scrape({ jsonata: "items{ title: price }" })).toEqual({
      Alpha: 10,
      Beta: 25,
      Gamma: 5,
    });
  });

  test("single matches are normalized to arrays with all: true", async () => {
    expect(await scrape({ jsonata: "items[id = 2].title" })).toBe("Beta");
    expect(await scrape({ jsonata: "items[id = 2].title", all: true })).toEqual(["Beta"]);
    expect(await scrape({ jsonata: "items[id = 99].title", all: true })).toEqual([]);
  });

  test("binds $inputs, $url, $response, and let variables", async () => {
    const result = await scrape({
      let: { currency: { jsonata: "store.currency" } },
      fields: {
        cheap: { jsonata: "items[price < $inputs.minPrice].title" },
        url: { jsonata: "$url" },
        status: { jsonata: "$response.status" },
        priced: { jsonata: "items[0].{ 'amount': price, 'currency': $currency }" },
        currencyVar: { from: { var: "currency" } },
      },
    });
    expect(result).toEqual({
      cheap: "Gamma",
      url: "https://api.example/data",
      status: 200,
      priced: { amount: 10, currency: "USD" },
      currencyVar: "USD",
    });
  });

  test("helper functions", async () => {
    expect(
      await scrape({
        fields: {
          resolved: { jsonata: "$resolveUrl('/x?y=1')" },
          number: { jsonata: "$parseNumber('1.234,5 €')" },
          date: { jsonata: "$parseDate('2024-02-03')" },
          ws: { jsonata: "$collapseWhitespace('  a \\n b ')" },
        },
      }),
    ).toEqual({
      resolved: "https://api.example/x?y=1",
      number: 1234.5,
      date: "2024-02-03T00:00:00.000Z",
      ws: "a b",
    });
  });

  test("maps fields over items with all", async () => {
    const result = await scrape({
      jsonata: "items",
      all: true,
      fields: {
        id: { path: "/id" },
        name: { jsonata: "$uppercase(title)" },
        firstTag: { jsonata: "tags[0]", default: "none" },
        description: { jsonata: "descriptionHtml", transform: "stripTags" },
      },
    });
    expect(result).toEqual([
      { id: 1, name: "ALPHA", firstTag: "new", description: "Great value" },
      { id: 2, name: "BETA", firstTag: "none", description: null },
      { id: 3, name: "GAMMA", firstTag: "sale", description: null },
    ]);
  });

  test("CSS over HTML strings inside JSON", async () => {
    expect(await scrape({ jsonata: "items[0].descriptionHtml", extract: { css: "b" } })).toBe(
      "value",
    );
  });

  test("JSON Pointer (RFC 6901) including escaped tokens", async () => {
    expect(await scrape({ path: "/items/1/title" })).toBe("Beta");
    expect(await scrape({ path: "/weird~1key/~0tilde" })).toBe(1);
    expect(await scrape({ path: "/items/9/title" })).toBeNull();
  });

  test("merge and first combine results", async () => {
    expect(
      await scrape({
        merge: [{ jsonata: "store" }, { jsonata: "{ 'count': $count(items), 'currency': null }" }],
      }),
    ).toEqual({ name: "Acme", currency: "USD", count: 3 });
    expect(
      await scrape({ merge: [{ jsonata: "items[0].tags" }, { jsonata: "items[2].tags" }] }),
    ).toEqual(["new", "sale", "new"]);
    expect(
      await scrape({
        first: [{ jsonata: "nope" }, { jsonata: "items[1].tags" }, { jsonata: "store.name" }],
      }),
    ).toBe("Acme");
  });

  test("reports JSONata evaluation errors with the path", async () => {
    await expect(scrape({ fields: { bad: { jsonata: "$number('abc')" } } })).rejects.toMatchObject({
      code: "EXPRESSION_FAILED",
      path: "$.bad",
    });
  });

  test("guards against runaway expressions", async () => {
    const error = await failure(
      run(
        {
          name: "loop",
          source: { type: "json", url: "https://api.example/data" },
          extract: { jsonata: "($f := function($n) { $f($n + 1) }; $f(0))" },
          limits: { expressionTimeout: 200 },
          example: null,
        },
        { fetch },
      ),
    );
    expect(error.code).toBe("EXPRESSION_FAILED");
  });
});

describe("JSON response formats", () => {
  const sources = fixtureFetch({
    "https://f.test/xssi": text(')]}\'\n{"ok":true}', "application/json"),
    "https://f.test/while": text('while(1);{"ok":true}', "application/json"),
    "https://f.test/jsonp": text('/**/cb({"ok":true});', "application/javascript"),
    "https://f.test/ndjson": text('{"n":1}\n{"n":2}\n\n{"n":3}\n', "application/x-ndjson"),
    "https://f.test/data.data": text(
      '[{"_1":2},"routes/item",{"_3":4},"data",{"_5":6},"title","Hello"]\n',
      "text/x-script",
    ),
    "https://f.test/deferred": text(
      '{"a":1,"slow":"__deferred_promise:slow","bad":"__deferred_promise:bad"}\n\ndata:{"slow":{"x":2}}\n\nerror:{"bad":{"message":"boom"}}\n\n',
      "text/remix-deferred",
    ),
    "https://f.test/broken": text("{not json", "application/json"),
  });
  const load = (url: string, format?: "jsonp") =>
    run(
      {
        name: "fmt",
        source: { type: "json", url, ...(format ? { format } : {}) },
        extract: { jsonata: "$" },
        example: null,
      },
      { fetch: sources.fetch },
    );

  test("strips anti-hijacking prefixes", async () => {
    expect(await load("https://f.test/xssi")).toEqual({ ok: true });
    expect(await load("https://f.test/while")).toEqual({ ok: true });
  });

  test("decodes JSONP, NDJSON, turbo-stream and remix-deferred", async () => {
    expect(await load("https://f.test/jsonp")).toEqual({ ok: true });
    expect(await load("https://f.test/ndjson")).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(await load("https://f.test/data.data")).toEqual({
      "routes/item": { data: { title: "Hello" } },
    });
    expect(await load("https://f.test/deferred")).toEqual({
      a: 1,
      slow: { x: 2 },
      bad: { name: "Error", message: "boom" },
    });
  });

  test("malformed JSON is a ScraperSourceError", async () => {
    const error = await failure(load("https://f.test/broken"));
    expect(error).toBeInstanceOf(ScraperSourceError);
    expect(error.code).toBe("PARSE_FAILED");
    expect(error.sourceType).toBe("json");
  });
});
