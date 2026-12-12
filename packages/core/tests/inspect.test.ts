import { describe, expect, test } from "vite-plus/test";
import { inspect, run, validateDefinition } from "../src/index.ts";
import { fixtureFetch, html, json, text } from "./helpers.ts";

const productPage = `<!doctype html><html lang="en"><head>
  <title>Widgets — Shop</title>
  <meta property="og:title" content="Widgets">
  <meta property="og:image" content="/og.png">
  <link rel="alternate" type="application/rss+xml" href="/feed.xml">
  <link rel="next" href="/widgets?page=2">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"ItemList","name":"Widgets","numberOfItems":3}</script>
  <script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"category":"widgets","total":3}},"page":"/widgets"}</script>
</head><body>
  <nav><ul><li><a href="/">Home</a></li><li><a href="/a">A</a></li><li><a href="/b">B</a></li></ul></nav>
  <main><ul class="products">
    <li class="product"><a href="/p/1"><img src="/1.jpg"><h2 class="name">Small widget</h2></a><span class="price">$5.00</span></li>
    <li class="product"><a href="/p/2"><img src="/2.jpg"><h2 class="name">Medium widget</h2></a><span class="price">$7.50</span></li>
    <li class="product"><a href="/p/3"><img src="/3.jpg"><h2 class="name">Large widget</h2></a><span class="price">$9.00</span></li>
  </ul>
  <table class="specs"><tr><th>Size</th><th>Weight</th></tr><tr><td>S</td><td>1kg</td></tr><tr><td>L</td><td>3kg</td></tr></table>
  </main></body></html>`;

describe("inspect", () => {
  test("reports what a page contains and proposes verified definitions", async () => {
    const { fetch, calls } = fixtureFetch({ "https://shop.example/widgets": html(productPage) });
    const report = await inspect("https://shop.example/widgets", { fetch });

    expect(calls).toHaveLength(1);
    expect(report).toMatchObject({
      status: 200,
      format: "html",
      title: "Widgets — Shop",
      botProtection: null,
      feeds: [{ href: "https://shop.example/feed.xml" }],
      pagination: [{ url: "https://shop.example/widgets?page=2" }],
      tables: [{ rows: 2, columns: ["Size", "Weight"] }],
    });
    expect(report.embedded.map((item) => item.kind)).toEqual(["json-ld", "next-data"]);
    expect(report.lists[0]).toMatchObject({
      selector: "ul.products > li.product",
      count: 3,
      fields: {
        title: { css: "h2" },
        url: { css: "a", attr: "href" },
        image: { css: "img", attr: "src" },
        price: { css: "span", transform: "number" },
      },
    });

    const titles = report.suggestions.map((suggestion) => suggestion.title);
    expect(titles[0]).toBe("JSON-LD ItemList");
    expect(titles).toContain("Next.js __NEXT_DATA__ (__NEXT_DATA__)");
    expect(titles).toContain("Page metadata");

    const list = report.suggestions.find((suggestion) => suggestion.title.startsWith("List of 3"))!;
    expect(list.definition.example).toEqual([
      {
        title: "Small widget",
        url: "https://shop.example/p/1",
        image: "https://shop.example/1.jpg",
        price: 5,
      },
      {
        title: "Medium widget",
        url: "https://shop.example/p/2",
        image: "https://shop.example/2.jpg",
        price: 7.5,
      },
      {
        title: "Large widget",
        url: "https://shop.example/p/3",
        image: "https://shop.example/3.jpg",
        price: 9,
      },
    ]);
    expect(list.definition.source.pagination).toMatchObject({ type: "next", maxPages: 5 });

    // Every suggestion is a valid definition whose example is real output.
    for (const { definition } of report.suggestions) {
      expect(validateDefinition(definition)).toEqual([]);
      if (!definition.source.pagination) {
        const output = await run(definition, { fetch });
        expect(JSON.stringify(output)).toContain(JSON.stringify(definition.example).slice(1, 20));
      }
    }
  });

  test("analyses content without fetching", async () => {
    const report = await inspect({
      content: JSON.stringify({
        data: {
          items: [
            { id: 1, name: "a" },
            { id: 2, name: "b" },
          ],
        },
      }),
      url: "https://api.example/items",
      contentType: "application/json",
    });
    expect(report.format).toBe("json");
    expect(report.jsonArrays).toEqual([
      { pointer: "/data/items", length: 2, keys: ["id", "name"] },
    ]);
    expect(report.suggestions[0]!.definition).toMatchObject({
      source: { type: "json", url: "https://api.example/items" },
      extract: { path: "/data/items" },
      example: [
        { id: 1, name: "a" },
        { id: 2, name: "b" },
      ],
    });
  });

  test("detects feeds, sitemaps and bot protection", async () => {
    const { fetch } = fixtureFetch({
      "https://blog.example/rss": text(
        `<?xml version="1.0"?><rss version="2.0"><channel><title>B</title><item><title>P</title><link>https://blog.example/p</link></item></channel></rss>`,
        "application/rss+xml",
      ),
      "https://blog.example/sitemap.xml": text(
        `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://blog.example/p</loc></url></urlset>`,
        "application/xml",
      ),
      "https://blog.example/blocked": html(
        "<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>",
        { status: 403, headers: { "cf-mitigated": "challenge", server: "cloudflare" } },
      ),
      "https://blog.example/api": json([{ a: 1 }, { a: 2 }]),
    });
    expect(
      (await inspect("https://blog.example/rss", { fetch })).suggestions[0]!.definition,
    ).toMatchObject({
      source: { type: "feed" },
      example: [{ title: "P", link: "https://blog.example/p" }],
    });
    expect(
      (await inspect("https://blog.example/sitemap.xml", { fetch })).suggestions[0]!.definition
        .example,
    ).toEqual(["https://blog.example/p"]);
    const blocked = await inspect("https://blog.example/blocked", { fetch });
    expect(blocked.status).toBe(403);
    expect(blocked.botProtection?.provider).toBe("cloudflare");
    expect(
      (await inspect("https://blog.example/api", { fetch })).suggestions[0]!.definition.extract,
    ).toEqual({});
  });
});

test("HTML fragments without a content type are HTML", async () => {
  const report = await inspect({ content: "<h1>Widget</h1>", url: "https://shop.example/" });
  expect(report.format).toBe("html");
  expect((await inspect({ content: "plain words" })).format).toBe("text");
});
