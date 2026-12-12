import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import type { ScraperDefinition } from "../src/index.ts";
import { run } from "../src/index.ts";
import {
  assertScraper,
  compareWithExample,
  loadFixtures,
  recordFetch,
  replayFetch,
  saveFixtures,
  testScraper,
} from "../src/testing/index.ts";
import { failure, fixtureFetch, html, json } from "./helpers.ts";

const product: ScraperDefinition = {
  name: "product",
  inputs: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  source: { type: "html", url: "https://shop.example/p/{id}" },
  extract: {
    fields: {
      name: { css: "h1" },
      price: { css: ".price", transform: "number" },
      tags: { css: ".tag", all: true },
    },
  },
  example: { name: "Widget", price: 5, tags: ["new"] },
  exampleInputs: { id: "1" },
};

const live = fixtureFetch({
  "https://shop.example/p/1": html(
    `<h1>Widget</h1><span class="price">$5</span><i class="tag">new</i>`,
  ),
  "https://shop.example/p/2": html(`<h1>Gadget</h1><i class="tag">a</i><i class="tag">b</i>`),
  "https://shop.example/p/3": html(`<h1>Gizmo</h1><span class="price">ten</span>`),
});

describe("compareWithExample", () => {
  test("shape mode: structure and types, not values", () => {
    expect(
      compareWithExample({ a: 1, b: ["x"], c: null }, { a: 2, b: ["y", "z"], c: { any: 1 } }),
    ).toEqual([]);
    const differences = compareWithExample({ a: 1, b: ["x"], c: "s" }, { a: "1", b: [], d: true });
    expect(differences.map((d) => [d.path, d.kind])).toEqual([
      ["/a", "type"],
      ["/b", "empty"],
      ["/c", "missing"],
      ["/d", "extra"],
    ]);
  });

  test("subset and exact modes", () => {
    expect(
      compareWithExample(
        { a: 1, list: [1] },
        { a: 1, list: [1, 2], extra: true },
        { mode: "subset" },
      ),
    ).toEqual([]);
    expect(compareWithExample({ a: 1 }, { a: 2 }, { mode: "subset" })[0]?.kind).toBe("value");
    expect(compareWithExample([1, 2], [1, 2, 3], { mode: "exact" })[0]?.kind).toBe("length");
  });

  test("ignore patterns with wildcards", () => {
    expect(
      compareWithExample(
        { items: [{ p: 1, q: 1 }] },
        { items: [{ p: "x", q: 1 }] },
        { ignore: ["/items/*/p"] },
      ),
    ).toEqual([]);
  });
});

describe("testScraper", () => {
  test("passes when the output matches the example's shape", async () => {
    const result = await testScraper(product, { fetch: live.fetch });
    expect(result.pass).toBe(true);
    expect(result.data).toEqual({ name: "Widget", price: 5, tags: ["new"] });
  });

  test("reports missing fields, type changes and empty lists", async () => {
    const missing = await testScraper(product, { fetch: live.fetch, inputs: { id: "2" } });
    expect(missing.pass).toBe(false);
    expect(missing.differences.map((d) => d.path)).toEqual(["/price"]);

    const result = await testScraper(product, { fetch: live.fetch, inputs: { id: "3" } });
    expect(result.differences.map((d) => [d.path, d.kind])).toEqual([
      ["/price", "missing"],
      ["/tags", "empty"],
    ]);
  });

  test("reports run failures and coverage", async () => {
    const failed = await testScraper(product, { fetch: live.fetch, inputs: { id: "404" } });
    expect(failed).toMatchObject({ pass: false, differences: [{ kind: "error" }] });
    expect(failed.differences[0]!.message).toMatch(/HTTP_ERROR/);

    const list: ScraperDefinition = {
      name: "list",
      source: { type: "html", url: "https://shop.example/list" },
      extract: { css: "li", all: true, fields: { name: { css: "b" }, note: { css: "i" } } },
      example: [{ name: "a", note: "x" }],
    };
    const { fetch } = fixtureFetch({
      "https://shop.example/list": html("<li><b>a</b><i>x</i></li><li><b>b</b></li>"),
    });
    const result = await testScraper(list, { fetch, minCoverage: 0.9 });
    expect(result.differences).toEqual([
      expect.objectContaining({ path: "[].note", kind: "coverage", actual: 0.5 }),
    ]);
  });

  test("assertScraper throws a readable error", async () => {
    const error = await failure(assertScraper(product, { fetch: live.fetch, inputs: { id: "3" } }));
    expect(error.name).toBe("ScraperTestError");
    expect(error.message).toBe(
      'Scraper "product" does not match its example (2 differences):\n  - /price is missing (expected 5)\n  - /tags is empty, expected items like "new"',
    );
  });
});

describe("recording and replaying fixtures", () => {
  test("records responses with secrets redacted and replays them", async () => {
    const upstream = fixtureFetch({
      "https://api.example/items?api_key=SECRET&page=1": json(
        { items: [1, 2] },
        { headers: { "set-cookie": "session=abc" } },
      ),
      "https://api.example/graphql": (_url, init) =>
        json({ data: { echo: JSON.parse(init?.body as string).variables.n } }),
    });
    const definition: ScraperDefinition = {
      name: "rec",
      inputs: { type: "object", properties: { key: { type: "string" } } },
      source: { type: "json", url: "https://api.example/items?api_key={key}&page=1" },
      sources: {
        one: {
          type: "graphql",
          url: "https://api.example/graphql",
          query: "q",
          queryVariables: { n: 1 },
        },
        two: {
          type: "graphql",
          url: "https://api.example/graphql",
          query: "q",
          queryVariables: { n: 2 },
        },
      },
      extract: {
        fields: {
          items: { path: "/items" },
          one: { from: { source: "one" }, path: "/echo" },
          two: { from: { source: "two" }, path: "/echo" },
        },
      },
      example: { items: [1], one: 1, two: 2 },
    };

    const recorder = recordFetch(upstream.fetch);
    const live = await run(definition, { fetch: recorder.fetch, inputs: { key: "SECRET" } });
    const fixtures = recorder.fixtures();
    expect(JSON.stringify(fixtures)).not.toContain("SECRET");
    expect(JSON.stringify(fixtures)).not.toContain("session=abc");
    expect(fixtures[0]!.request.url).toBe("https://api.example/items?api_key=REDACTED&page=1");
    expect(fixtures.filter((fixture) => fixture.request.bodySha256)).toHaveLength(2);

    const directory = mkdtempSync(join(tmpdir(), "scrapeloom-fixtures-"));
    const file = join(directory, "nested", "rec.json");
    await saveFixtures(file, fixtures);
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1);
    const loaded = await loadFixtures(file);

    // Replaying with a different secret still matches: URLs are compared redacted.
    const replayed = await run(definition, {
      fetch: replayFetch(loaded),
      inputs: { key: "OTHER" },
    });
    expect(replayed).toEqual(live);
    expect(await testScraper(definition, { fixtures: loaded, inputs: { key: "x" } })).toMatchObject(
      { pass: true },
    );
  });

  test("unmatched requests fail clearly, or 404 when asked", async () => {
    const fetch = replayFetch([]);
    await expect(fetch("https://x.example/?token=abc")).rejects.toThrow(
      "No fixture for GET https://x.example/?token=REDACTED",
    );
    expect((await replayFetch([], { unmatched: "404" })("https://x.example/")).status).toBe(404);
  });

  test("binary bodies round-trip as base64", async () => {
    const bytes = new Uint8Array([0xff, 0x00, 0xfe]);
    const recorder = recordFetch(
      async () => new Response(bytes, { headers: { "content-type": "image/png" } }),
    );
    await recorder.fetch("https://x.example/a.png");
    const [fixture] = recorder.fixtures();
    expect(fixture!.response.bodyBase64).toBe("/wD+");
    const replayed = await replayFetch(recorder.fixtures())("https://x.example/a.png");
    expect(new Uint8Array(await replayed.arrayBuffer())).toEqual(bytes);
  });
});
