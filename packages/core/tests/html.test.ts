// Definitions use JSON Schema-style `if`/`then`/`else`; `then` is data, never a function.
// oxlint-disable unicorn/no-thenable

import { describe, expect, test } from "vite-plus/test";
import {
  type Extractor,
  run,
  runWithReport,
  ScraperExtractionError,
  type ScraperDefinition,
} from "../src/index.ts";
import { fixtureFetch, html, text, failure } from "./helpers.ts";

const page = `<!doctype html>
<html lang="en"><head><title>Catalog</title><base href="https://cdn.example.com/assets/"></head>
<body>
  <h1 id="title">  Spring   <em>Sale</em>  </h1>
  <p class="intro">Direct text <b>bold</b> tail</p>
  <ul class="products">
    <li class="product" data-sku="A1">
      <a class="name" href="/p/a1">Alpha</a>
      <img src="img/a1.png" srcset="img/a1.png 1x, img/a1@2x.png 2x">
      <span class="price">$1,299.00</span>
      <span class="badge">new</span>
    </li>
    <li class="product" data-sku="B2">
      <a class="name" href="https://other.example/p/b2">Beta</a>
      <img data-src="img/b2.png">
      <span class="sale-price">€ 12,50</span>
    </li>
    <li class="product sold-out" data-sku="C3">
      <a class="name" href="#c3">Gamma</a>
    </li>
  </ul>
  <table id="specs">
    <tr><th>Spec</th><th>Value</th></tr>
    <tr><td>Weight</td><td>1 kg</td></tr>
    <tr><td colspan="2">Note spanning</td></tr>
  </table>
  <table id="grid"><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>
  <div class="desc"><p>First</p><p>Second</p></div>
  <pre class="code">  keep   spacing  </pre>
</body></html>`;

const { fetch } = fixtureFetch({ "https://shop.example.com/catalog": html(page) });

function scrape(extract: Extractor, extra: Partial<ScraperDefinition> = {}) {
  return run(
    {
      name: "html",
      source: { type: "html", url: "https://shop.example.com/catalog" },
      extract,
      example: null,
      ...extra,
    },
    { fetch },
  );
}

describe("CSS extraction", () => {
  test("text is trimmed and whitespace-collapsed by default", async () => {
    expect(await scrape({ css: "h1" })).toBe("Spring Sale");
    expect(await scrape({ css: "pre.code", value: "rawText" })).toBe("  keep   spacing  ");
  });

  test("value modes", async () => {
    const result = await scrape({
      fields: {
        own: { css: ".intro", value: "ownText" },
        html: { css: ".intro", value: "html" },
        outer: { css: "h1 em", value: "outerHtml" },
        tag: { css: "#title", value: "tag" },
        attrs: { css: ".product", value: "attrs" },
        exists: { css: ".sold-out", value: "exists" },
        notExists: { css: ".nothing", value: "exists" },
        count: { css: ".product", value: "count" },
        none: { css: ".nothing", value: "count" },
      },
    });
    expect(result).toEqual({
      own: "Direct text tail",
      html: "Direct text <b>bold</b> tail",
      outer: "<em>Sale</em>",
      tag: "h1",
      attrs: { class: "product", "data-sku": "A1" },
      exists: true,
      notExists: false,
      count: 3,
      none: 0,
    });
  });

  test("lists with nested fields, scoped selectors, and :scope", async () => {
    const result = await scrape({
      css: ".product",
      all: true,
      fields: {
        sku: { css: ":scope", attr: "data-sku" },
        name: { css: ".name" },
        url: { css: ".name", attr: "href" },
        price: { css: [".sale-price", ".price"], transform: "number" },
        soldOut: { css: ":scope.sold-out", value: "exists" },
        badge: { css: ".badge", missing: "omit" },
      },
    });
    expect(result).toEqual([
      {
        sku: "A1",
        name: "Alpha",
        url: "https://cdn.example.com/p/a1",
        price: 1299,
        soldOut: false,
        badge: "new",
      },
      { sku: "B2", name: "Beta", url: "https://other.example/p/b2", price: 12.5, soldOut: false },
      {
        sku: "C3",
        name: "Gamma",
        url: "https://cdn.example.com/assets/#c3",
        price: null,
        soldOut: true,
      },
    ]);
  });

  test("resolves URL attributes against <base href>, including srcset and data-src", async () => {
    const result = await scrape({
      fields: {
        src: { css: "img", attr: "src" },
        srcset: { css: "img", attr: "srcset" },
        lazy: { css: "img[data-src]", attr: "data-src" },
        raw: { css: "img", attr: "src", resolveUrls: false },
      },
    });
    expect(result).toEqual({
      src: "https://cdn.example.com/assets/img/a1.png",
      srcset:
        "https://cdn.example.com/assets/img/a1.png 1x, https://cdn.example.com/assets/img/a1@2x.png 2x",
      lazy: "https://cdn.example.com/assets/img/b2.png",
      raw: "img/a1.png",
    });
  });

  test("fallback selectors use the first selector that matches anything", async () => {
    expect(await scrape({ css: [".missing", ".product .name"], all: true })).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
  });

  test("tables become row objects (or arrays without headers)", async () => {
    expect(await scrape({ css: "#specs", value: "table" })).toEqual([
      { Spec: "Weight", Value: "1 kg" },
      { Spec: "Note spanning", Value: "Note spanning" },
    ]);
    expect(await scrape({ css: "#grid", value: "table" })).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  test("missing values: null, [] with all, defaults, omit, and error", async () => {
    const result = await scrape({
      fields: {
        missing: { css: ".none" },
        list: { css: ".none", all: true },
        withDefault: { css: ".none", default: "n/a" },
        omitted: { css: ".none", missing: "omit" },
        emptyObject: { css: ".none", fields: { x: { css: "a" } } },
      },
    });
    expect(result).toEqual({ missing: null, list: [], withDefault: "n/a", emptyObject: null });

    const error = await failure(
      scrape({ fields: { required: { css: ".none", missing: "error" } } }),
    );
    expect(error).toBeInstanceOf(ScraperExtractionError);
    expect(error.code).toBe("MISSING_VALUE");
    expect(error.path).toBe("$.required");
  });

  test("parses HTML strings as fragments (pipe and embedded HTML)", async () => {
    const result = await scrape({
      pipe: [
        { css: ".desc", value: "html" },
        { css: "p", all: true },
      ],
    });
    expect(result).toEqual(["First", "Second"]);
  });

  test("element contexts survive pipes", async () => {
    expect(
      await scrape({
        pipe: [
          { css: ".products", value: "element" },
          { css: ".name", all: true },
        ],
      }),
    ).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  test("filter keeps items matching a JSONata predicate", async () => {
    const result = await scrape({
      css: ".product",
      all: true,
      fields: {
        name: { css: ".name" },
        price: { css: [".price", ".sale-price"], transform: "number" },
      },
      // Missing fields are JSON null, and JSONata rejects `null > 100`, so guard the type.
      filter: "$type(price) = 'number' and price > 100",
    });
    expect(result).toEqual([{ name: "Alpha", price: 1299 }]);
  });

  test("conditional extraction", async () => {
    const result = await scrape({
      css: ".product",
      all: true,
      extract: {
        if: { css: ":scope.sold-out", value: "exists" },
        then: { const: "unavailable" },
        else: { css: ".name" },
      },
    });
    expect(result).toEqual(["Alpha", "Beta", "unavailable"]);
  });

  test("throws a helpful error for invalid selectors and contexts", async () => {
    await expect(scrape({ jsonata: "$" })).rejects.toMatchObject({ code: "INVALID_CONTEXT" });
    await expect(scrape({ path: "/a" })).rejects.toMatchObject({ code: "INVALID_CONTEXT" });
  });

  test("reports missing values as diagnostics", async () => {
    const report = await runWithReport(
      {
        name: "diag",
        source: { type: "html", url: "https://shop.example.com/catalog" },
        extract: { fields: { x: { css: ".none" } } },
        example: {},
      },
      { fetch },
    );
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: "MISSING_VALUE", path: "$.x" }),
    );
  });
});

describe("XML sources", () => {
  const feed = `<?xml version="1.0"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>News</title>
<item><title><![CDATA[First & foremost]]></title><link>https://news.example/1</link><dc:creator>Ann</dc:creator><pubDate>Tue, 10 Jun 2025 04:00:00 GMT</pubDate></item>
<item><title>Second</title><link>https://news.example/2</link><dc:creator>Bob</dc:creator><pubDate>Wed, 11 Jun 2025 04:00:00 GMT</pubDate></item>
</channel></rss>`;

  test("queries RSS with CSS selectors, namespaces, and CDATA", async () => {
    const { fetch } = fixtureFetch({
      "https://news.example/rss": text(feed, "application/rss+xml"),
    });
    const result = await run(
      {
        name: "rss",
        source: { type: "xml", url: "https://news.example/rss" },
        extract: {
          css: "item",
          all: true,
          fields: {
            title: { css: "title" },
            link: { css: "link" },
            author: { css: "dc\\:creator" },
            published: { css: "pubDate", transform: "date" },
          },
        },
        example: [],
      },
      { fetch },
    );
    expect(result).toEqual([
      {
        title: "First & foremost",
        link: "https://news.example/1",
        author: "Ann",
        published: "2025-06-10T04:00:00.000Z",
      },
      {
        title: "Second",
        link: "https://news.example/2",
        author: "Bob",
        published: "2025-06-11T04:00:00.000Z",
      },
    ]);
  });
});

describe("text sources and charsets", () => {
  test("decodes legacy charsets from Content-Type and <meta charset>", async () => {
    const latin1 = new Uint8Array([
      ...new TextEncoder().encode("<p>Caf"),
      0xe9,
      ...new TextEncoder().encode("</p>"),
    ]);
    const { fetch } = fixtureFetch({
      "https://x.test/header": {
        body: latin1,
        headers: { "content-type": "text/html; charset=ISO-8859-1" },
      },
      "https://x.test/meta": {
        body: new Uint8Array([
          ...new TextEncoder().encode('<meta charset="windows-1252"><p>Caf'),
          0xe9,
          ...new TextEncoder().encode("</p>"),
        ]),
        headers: { "content-type": "text/html" },
      },
    });
    for (const url of ["https://x.test/header", "https://x.test/meta"]) {
      expect(
        await run(
          { name: "cs", source: { type: "html", url }, extract: { css: "p" }, example: "" },
          { fetch },
        ),
      ).toBe("Café");
    }
  });

  test("text sources expose the body string", async () => {
    const { fetch } = fixtureFetch({
      "https://x.test/robots.txt": text(
        "User-agent: *\nDisallow: /admin\nDisallow: /tmp",
        "text/plain",
      ),
    });
    const result = await run(
      {
        name: "robots",
        source: { type: "text", url: "https://x.test/robots.txt" },
        extract: { transform: { regex: "Disallow: (\\S+)", all: true } },
        example: [],
      },
      { fetch },
    );
    expect(result).toEqual(["/admin", "/tmp"]);
  });
});
