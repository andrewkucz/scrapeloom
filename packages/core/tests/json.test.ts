import { describe, expect, test } from "vite-plus/test";
import { type Extractor, run, ScraperSourceError, validateDefinition } from "../src/index.ts";
import { fixtureFetch, html, json, text, failure } from "./helpers.ts";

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

describe("devalue responses", () => {
  // Nuxt `_payload.json`: reactivity wrappers around Date, Map, Set and refs.
  const nuxtPayload = JSON.stringify([
    ["Reactive", 1],
    { data: 2, state: 3 },
    ["ShallowReactive", 4],
    { tags: 5, stock: 6, cleared: 7 },
    { product: 8 },
    ["Set", 9, 10],
    ["Map", 11, 12],
    ["EmptyRef", -1],
    { name: 13, added: 14, rating: 15 },
    "new",
    "sale",
    "warehouse",
    3,
    "Widget",
    ["Date", "2024-03-04T05:06:07.000Z"],
    ["Ref", 16],
    4.5,
  ]);
  const svelteKitEnvelope = JSON.stringify({
    type: "data",
    nodes: [
      { type: "data", data: [{ user: 1 }, { name: 2 }, "Ada"], uses: {} },
      { type: "skip" },
      null,
      {
        type: "data",
        data: [
          { post: 1, user: 4 },
          { title: 2, published: 3 },
          "Hello",
          ["Date", "2024-01-02T00:00:00.000Z"],
          { name: 5, admin: 6 },
          "Grace",
          true,
        ],
        uses: { params: ["slug"] },
      },
    ],
  });
  // Streamed `text/sveltekit-data`: promises are `["Promise", id]` settled by later chunks,
  // in completion order; chunk 1 holds a nested promise (3), promise 4 never settles.
  const streamed = [
    {
      type: "data",
      nodes: [
        {
          type: "data",
          data: [
            { title: 1, comments: 2, related: 3, slow: 6 },
            "Post",
            ["Promise", 4],
            ["Promise", 5],
            1,
            2,
            ["Promise", 7],
            4,
          ],
          uses: {},
        },
      ],
    },
    { type: "chunk", id: 3, data: ["later"] },
    { type: "chunk", id: 2, error: [{ message: 1, status: 2 }, "Not found", 404] },
    {
      type: "chunk",
      id: 1,
      data: [
        { items: 1, more: 4 },
        [2, 3],
        { text: 5 },
        { text: 6 },
        ["Promise", 7],
        "Nice",
        "Thanks",
        3,
      ],
    },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");

  const sources = fixtureFetch({
    "https://nuxt.test/products/_payload.json": text(nuxtPayload, "application/json"),
    "https://nuxt.test/products": html(
      `<script type="application/json" id="__NUXT_DATA__" data-ssr="true">${nuxtPayload}</script>`,
    ),
    "https://kit.test/blog/hello/__data.json": text(svelteKitEnvelope, "application/json"),
    "https://kit.test/blog/hello": html(
      `<script>{ __sveltekit_x = {}; const data = [{type:"data",data:{user:{name:"Ada"}},uses:{}},null,null,{type:"data",data:{post:{title:"Hello",published:new Date("2024-01-02T00:00:00.000Z")},user:{name:"Grace",admin:true}},uses:{}}]; }</script>`,
    ),
    "https://kit.test/streamed/__data.json": text(`${streamed}\n`, "text/sveltekit-data"),
    "https://kit.test/redirect/__data.json": text(
      '{"type":"redirect","location":"/login"}',
      "application/json",
    ),
    "https://kit.test/denied/__data.json": text(
      '{"type":"data","nodes":[null,{"type":"error","error":{"message":"Forbidden"},"status":403}]}',
      "application/json",
    ),
    "https://kit.test/bad-chunk/__data.json": text(
      '{"type":"data","nodes":[]}\n{"type":"oops"}\n',
      "text/sveltekit-data",
    ),
    "https://f.test/object": text('{"hello":"world"}', "application/json"),
    "https://f.test/empty": text("[]", "application/json"),
    "https://f.test/dangling": text('[{"a":9}]', "application/json"),
    "https://f.test/lines": text("[1]\n[2]\n", "application/json"),
  });
  const load = (url: string, format?: "devalue") =>
    run(
      {
        name: "devalue",
        source: { type: "json", url, ...(format ? { format } : {}) },
        extract: { jsonata: "$" },
        example: null,
      },
      { fetch: sources.fetch },
    );
  const embedded = (url: string, kind: "nuxt" | "sveltekit") =>
    run(
      {
        name: "embedded",
        source: { type: "embedded-json", url, kind },
        extract: { jsonata: "$" },
        example: null,
      },
      { fetch: sources.fetch },
    );

  test("decodes a Nuxt _payload.json like the nuxt embedded kind", async () => {
    const decoded = await load("https://nuxt.test/products/_payload.json", "devalue");
    expect(decoded).toEqual({
      data: { product: { name: "Widget", added: "2024-03-04T05:06:07.000Z", rating: 4.5 } },
      state: { tags: ["new", "sale"], stock: { warehouse: 3 } },
    });
    expect(decoded).toEqual(await embedded("https://nuxt.test/products", "nuxt"));
  });

  test("decodes a SvelteKit __data.json envelope like the sveltekit embedded kind", async () => {
    const decoded = await load("https://kit.test/blog/hello/__data.json", "devalue");
    expect(decoded).toEqual({
      nodes: [
        { user: { name: "Ada" } },
        null,
        null,
        {
          post: { title: "Hello", published: "2024-01-02T00:00:00.000Z" },
          user: { name: "Grace", admin: true },
        },
      ],
      data: {
        user: { name: "Grace", admin: true },
        post: { title: "Hello", published: "2024-01-02T00:00:00.000Z" },
      },
    });
    expect(decoded).toEqual(await embedded("https://kit.test/blog/hello", "sveltekit"));
  });

  test("settles streamed SvelteKit promises from chunk lines (auto-detected)", async () => {
    const decoded = (await load("https://kit.test/streamed/__data.json")) as {
      data: Record<string, unknown>;
    };
    expect(decoded.data).toEqual({
      title: "Post",
      comments: { items: [{ text: "Nice" }, { text: "Thanks" }], more: "later" },
      related: { name: "Error", message: "Not found", status: 404 },
      slow: undefined,
    });
  });

  test("auto leaves plain JSON devalue arrays undecoded", async () => {
    expect(await load("https://nuxt.test/products/_payload.json")).toEqual(JSON.parse(nuxtPayload));
    expect(await load("https://kit.test/redirect/__data.json")).toEqual({
      type: "redirect",
      location: "/login",
    });
  });

  test("redirects, failed loads and malformed payloads are parse errors", async () => {
    const cases: [string, string][] = [
      ["https://kit.test/redirect/__data.json", "redirected to /login"],
      ["https://kit.test/denied/__data.json", "node 1 (403): Forbidden"],
      ["https://kit.test/bad-chunk/__data.json", "Invalid SvelteKit data chunk"],
      ["https://f.test/object", "Expected a devalue array or a SvelteKit data envelope"],
      ["https://f.test/empty", "Invalid devalue payload"],
      ["https://f.test/dangling", "Invalid devalue reference 9"],
      ["https://f.test/lines", "Expected a devalue array or a SvelteKit data envelope"],
    ];
    for (const [url, message] of cases) {
      const error = await failure(load(url, "devalue"));
      expect(error).toBeInstanceOf(ScraperSourceError);
      expect(error.code).toBe("PARSE_FAILED");
      expect(error.message).toContain("Failed to parse devalue response");
      expect(error.message).toContain(message);
    }
  });

  test("validates the format value", () => {
    const definition = (format: string) => ({
      name: "d",
      source: { type: "json", url: "https://x.test/_payload.json", format },
      extract: { jsonata: "$" },
      example: null,
    });
    expect(validateDefinition(definition("devalue"))).toEqual([]);
    expect(validateDefinition(definition("svelte")).map((issue) => issue.pointer)).toEqual([
      "/source/format",
    ]);
  });
});
