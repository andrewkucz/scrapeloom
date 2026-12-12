import { gzipSync } from "node:zlib";
import { describe, expect, test } from "vite-plus/test";
import { run, runWithReport, type ScraperDefinition, validateDefinition } from "../src/index.ts";
import { failure, fixtureFetch, html, json, text } from "./helpers.ts";

const def = (definition: Omit<ScraperDefinition, "name" | "example">): ScraperDefinition =>
  ({ name: "test", example: null, ...definition }) as ScraperDefinition;

describe("xpath extractor", () => {
  const page = html(`<html><body>
    <ul id="products">
      <li class="product"><a href="/p/1">Widget</a><span class="price">$5</span></li>
      <li class="product sale"><a href="/p/2">Gadget</a><span class="price">$7</span></li>
    </ul>
    <p>  spaced   text </p>
  </body></html>`);
  const { fetch } = fixtureFetch({ "https://shop.example/": page });
  const source = { type: "html", url: "https://shop.example/" } as const;

  test("selects text, attributes (resolved), counts and strings", async () => {
    const result = await run(
      def({
        source,
        extract: {
          fields: {
            first: { xpath: "//li/a" },
            links: { xpath: "//li/a/@href", all: true },
            count: { xpath: "count(//li)" },
            sale: { xpath: "string(//li[contains(@class, 'sale')]/a)" },
            exists: { xpath: "boolean(//ul[@id='products'])" },
            normalized: { xpath: "normalize-space(//p)" },
            raw: { xpath: "//p/text()", value: "rawText" },
          },
        },
      }),
      { fetch },
    );
    expect(result).toEqual({
      first: "Widget",
      links: ["https://shop.example/p/1", "https://shop.example/p/2"],
      count: 2,
      sale: "Gadget",
      exists: true,
      normalized: "spaced text",
      raw: "  spaced   text ",
    });
  });

  test("elements as context for fields, mixed with css", async () => {
    const result = await run(
      def({
        source,
        extract: {
          xpath: "//li[@class and contains(concat(' ', @class, ' '), ' product ')]",
          all: true,
          fields: {
            name: { xpath: "./a" },
            price: { css: ".price", transform: "number" },
          },
        },
      }),
      { fetch },
    );
    expect(result).toEqual([
      { name: "Widget", price: 5 },
      { name: "Gadget", price: 7 },
    ]);
  });

  test("fallback expressions and missing values", async () => {
    const result = await run(
      def({
        source,
        extract: {
          fields: {
            title: { xpath: ["//h1", "//li[1]/a"] },
            missing: { xpath: "//h2" },
          },
        },
      }),
      { fetch },
    );
    expect(result).toEqual({ title: "Widget", missing: null });
  });

  test("XML documents with namespaces", async () => {
    const { fetch } = fixtureFetch({
      "https://blog.example/atom": text(
        `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>One</title></entry><entry><title>Two</title></entry></feed>`,
        "application/atom+xml",
      ),
    });
    const source = { type: "xml", url: "https://blog.example/atom" } as const;
    expect(
      await run(def({ source, extract: { xpath: "//entry/title", all: true } }), { fetch }),
    ).toEqual(["One", "Two"]);
    expect(
      await run(
        def({
          source,
          extract: {
            xpath: "//a:entry/a:title",
            namespaces: { a: "http://www.w3.org/2005/Atom" },
            all: true,
          },
        }),
        { fetch },
      ),
    ).toEqual(["One", "Two"]);
  });

  test("invalid expressions are definition errors", () => {
    expect(
      validateDefinition(def({ source, extract: { xpath: "//li[" } })).map((i) => i.pointer),
    ).toEqual(["/extract/xpath"]);
    expect(
      validateDefinition(def({ source, extract: { xpath: "//li", css: "li" } as never }))[0]
        ?.message,
    ).toMatch(/only one of/);
  });
});

describe("structured markup", () => {
  const page = html(`<html prefix="og: https://ogp.me/ns#"><head>
    <meta property="og:title" content="A post">
    <meta property="og:type" content="article">
    <meta property="og:image" content="/a.jpg">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:alt" content="First">
    <meta property="og:image" content="https://cdn.example/b.jpg">
    <meta property="og:locale:alternate" content="fr_FR">
    <meta property="article:published_time" content="2024-05-01T10:00:00Z">
    <meta property="article:tag" content="news">
    <meta property="article:tag" content="tech">
  </head><body>
    <div class="h-card"><a class="p-name u-url" href="/jane">Jane Doe</a><span class="p-org">Example Co</span></div>
    <div vocab="https://schema.org/" typeof="Person" resource="#jane">
      <span property="name">Jane Doe</span>
      <a property="url" href="/jane">profile</a>
      <div property="address" typeof="PostalAddress"><span property="addressLocality">Springfield</span></div>
    </div>
  </body></html>`);
  const { fetch } = fixtureFetch({ "https://site.example/post": page });
  const source = { type: "html", url: "https://site.example/post" } as const;

  test("Open Graph objects group structured properties", async () => {
    expect(await run(def({ source, extract: { from: "openGraphObjects" } }), { fetch })).toEqual({
      title: "A post",
      type: "article",
      image: [
        { url: "https://site.example/a.jpg", width: 1200, alt: "First" },
        { url: "https://cdn.example/b.jpg" },
      ],
      locale_alternate: ["fr_FR"],
      article: { published_time: "2024-05-01T10:00:00Z", tag: ["news", "tech"] },
    });
  });

  test("microformats2", async () => {
    const result = (await run(def({ source, extract: { from: "microformats" } }), {
      fetch,
    })) as { items: unknown[] };
    expect(result.items).toEqual([
      {
        type: ["h-card"],
        properties: {
          name: ["Jane Doe"],
          url: ["https://site.example/jane"],
          org: ["Example Co"],
        },
      },
    ]);
  });

  test("RDFa Lite", async () => {
    const items = (await run(def({ source, extract: { from: "rdfa" } }), { fetch })) as unknown[];
    // The first item is the document itself (its og:* meta tags are RDFa too).
    expect(items[0]).toMatchObject({ type: [], id: "https://site.example/post" });
    expect(items.slice(1)).toEqual([
      {
        type: ["https://schema.org/Person"],
        id: "https://site.example/post#jane",
        vocabulary: "https://schema.org/",
        properties: {
          name: ["Jane Doe"],
          url: ["https://site.example/jane"],
          address: [
            {
              type: ["https://schema.org/PostalAddress"],
              vocabulary: "https://schema.org/",
              properties: { addressLocality: ["Springfield"] },
            },
          ],
        },
      },
    ]);
  });

  test("RDFa document-level properties (Open Graph in RDFa)", async () => {
    const { fetch } = fixtureFetch({
      "https://site.example/og": html(
        `<html><head><meta property="og:title" content="T"></head><body></body></html>`,
      ),
    });
    expect(
      await run(
        def({
          source: { type: "html", url: "https://site.example/og" },
          extract: { from: "rdfa" },
        }),
        {
          fetch,
        },
      ),
    ).toEqual([{ type: [], id: "https://site.example/og", properties: { "og:title": ["T"] } }]);
  });
});

describe("tables", () => {
  test("rowspan, colspan, and multi-row headers", async () => {
    const { fetch } = fixtureFetch({
      "https://t.example/": html(`<table>
        <thead>
          <tr><th rowspan="2">Model</th><th colspan="2">Price</th><th rowspan="2">Model</th></tr>
          <tr><th>Min</th><th>Max</th></tr>
        </thead>
        <tbody>
          <tr><td rowspan="2">A</td><td>1</td><td>2</td><td>x</td></tr>
          <tr><td>3</td><td>4</td><td>y</td></tr>
        </tbody></table>`),
    });
    expect(
      await run(
        def({
          source: { type: "html", url: "https://t.example/" },
          extract: { css: "table", value: "table" },
        }),
        { fetch },
      ),
    ).toEqual([
      { Model: "A", "Price / Min": "1", "Price / Max": "2", Model_2: "x" },
      { Model: "A", "Price / Min": "3", "Price / Max": "4", Model_2: "y" },
    ]);
  });

  test("headerless tables are arrays; th-only leading rows are headers", async () => {
    const { fetch } = fixtureFetch({
      "https://t.example/a": html(`<table><tr><td>1</td><td>2</td></tr></table>`),
      "https://t.example/b": html(
        `<table><tr><th>k</th><th>v</th></tr><tr><td>a</td><td colspan="2">b</td></tr></table>`,
      ),
    });
    const table = (url: string) =>
      run(def({ source: { type: "html", url }, extract: { css: "table", value: "table" } }), {
        fetch,
      });
    expect(await table("https://t.example/a")).toEqual([["1", "2"]]);
    expect(await table("https://t.example/b")).toEqual([{ k: "a", v: "b", column3: "b" }]);
  });
});

describe("csv sources", () => {
  test("RFC 4180 with headers, quotes, and embedded newlines", async () => {
    const { fetch } = fixtureFetch({
      "https://d.example/data.csv": text(
        '﻿name,notes,qty\r\n"Widget, large","Says ""hi""\nsecond line",3\r\nGadget,,1\r\n',
        "text/csv",
      ),
    });
    expect(
      await run(def({ source: { type: "csv", url: "https://d.example/data.csv" }, extract: {} }), {
        fetch,
      }),
    ).toEqual([
      { name: "Widget, large", notes: 'Says "hi"\nsecond line', qty: "3" },
      { name: "Gadget", notes: "", qty: "1" },
    ]);
  });

  test("TSV detection, explicit columns, and header: false", async () => {
    const { fetch } = fixtureFetch({
      "https://d.example/data.tsv": text("a\tb\n1\t2\n", "text/plain"),
      "https://d.example/semi": text("x;y\n1;2\n", "text/csv"),
    });
    expect(
      await run(def({ source: { type: "csv", url: "https://d.example/data.tsv" }, extract: {} }), {
        fetch,
      }),
    ).toEqual([{ a: "1", b: "2" }]);
    expect(
      await run(
        def({ source: { type: "csv", url: "https://d.example/semi", header: false }, extract: {} }),
        {
          fetch,
        },
      ),
    ).toEqual([
      ["x", "y"],
      ["1", "2"],
    ]);
    expect(
      await run(
        def({
          source: { type: "csv", url: "https://d.example/semi", columns: ["first", "second"] },
          extract: {},
        }),
        { fetch },
      ),
    ).toEqual([
      { first: "x", second: "y" },
      { first: "1", second: "2" },
    ]);
  });
});

describe("feed sources", () => {
  test("RSS 2.0 with extensions", async () => {
    const { fetch } = fixtureFetch({
      "https://blog.example/rss": text(
        `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>Blog</title><link>https://blog.example/</link><description>Posts</description>
  <atom:link rel="self" href="https://blog.example/rss"/>
  <language>en</language><lastBuildDate>Mon, 06 May 2024 10:00:00 GMT</lastBuildDate>
  <item>
    <title>Hello</title><link>/hello</link><guid isPermaLink="false">post-1</guid>
    <description>Summary</description><content:encoded><![CDATA[<p>Full</p>]]></content:encoded>
    <pubDate>Sun, 05 May 2024 09:30:00 +0000</pubDate><dc:creator>Jane</dc:creator>
    <category>news</category>
    <enclosure url="https://cdn.example/a.mp3" type="audio/mpeg" length="123"/>
    <media:thumbnail url="https://cdn.example/t.jpg"/>
  </item>
</channel></rss>`,
        "application/rss+xml",
      ),
    });
    expect(
      await run(def({ source: { type: "feed", url: "https://blog.example/rss" }, extract: {} }), {
        fetch,
      }),
    ).toEqual({
      format: "rss",
      version: "2.0",
      title: "Blog",
      link: "https://blog.example/",
      feedUrl: "https://blog.example/rss",
      description: "Posts",
      language: "en",
      updated: "2024-05-06T10:00:00.000Z",
      image: null,
      authors: [],
      items: [
        {
          id: "post-1",
          title: "Hello",
          link: "https://blog.example/hello",
          summary: "Summary",
          content: "<p>Full</p>",
          published: "2024-05-05T09:30:00.000Z",
          updated: null,
          authors: [{ name: "Jane", email: null, url: null }],
          categories: ["news"],
          enclosures: [{ url: "https://cdn.example/a.mp3", type: "audio/mpeg", length: 123 }],
          image: "https://cdn.example/t.jpg",
        },
      ],
    });
  });

  test("Atom and JSON Feed", async () => {
    const { fetch } = fixtureFetch({
      "https://blog.example/atom": text(
        `<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><link href="https://blog.example/"/><link rel="self" href="/atom"/>
        <updated>2024-01-02T00:00:00Z</updated><author><name>Ann</name></author>
        <entry><id>urn:1</id><title type="html">One &amp;amp; two</title><link rel="alternate" href="/one"/>
        <published>2024-01-01T00:00:00Z</published><summary>S</summary><category term="t" label="Tag"/>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Hi</p></div></content></entry></feed>`,
        "application/atom+xml",
      ),
      "https://blog.example/feed.json": json({
        version: "https://jsonfeed.org/version/1.1",
        title: "J",
        home_page_url: "https://blog.example/",
        items: [
          {
            id: 7,
            url: "https://blog.example/7",
            content_html: "<p>x</p>",
            tags: ["a"],
            authors: [{ name: "Jo" }],
          },
        ],
      }),
    });
    const atom = (await run(
      def({ source: { type: "feed", url: "https://blog.example/atom" }, extract: {} }),
      {
        fetch,
      },
    )) as Record<string, unknown>;
    expect(atom).toMatchObject({
      format: "atom",
      title: "A",
      link: "https://blog.example/",
      feedUrl: "https://blog.example/atom",
      authors: [{ name: "Ann", email: null, url: null }],
      items: [
        {
          id: "urn:1",
          title: "One &amp; two",
          link: "https://blog.example/one",
          content: "<p>Hi</p>",
          categories: ["Tag"],
          published: "2024-01-01T00:00:00.000Z",
        },
      ],
    });
    const feed = await run(
      def({
        source: { type: "feed", url: "https://blog.example/feed.json" },
        extract: { jsonata: "items[0]" },
      }),
      { fetch },
    );
    expect(feed).toMatchObject({
      id: "7",
      link: "https://blog.example/7",
      content: "<p>x</p>",
      categories: ["a"],
      authors: [{ name: "Jo" }],
    });
  });

  test("non-feeds fail with PARSE_FAILED", async () => {
    const { fetch } = fixtureFetch({ "https://x.example/": html("<p>nope</p>") });
    const error = await failure(
      run(def({ source: { type: "feed", url: "https://x.example/" }, extract: {} }), { fetch }),
    );
    expect(error.code).toBe("PARSE_FAILED");
  });
});

describe("sitemap sources", () => {
  const urlset = (...locs: string[]) =>
    `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:xhtml="http://www.w3.org/1999/xhtml">${locs
      .map(
        (loc) =>
          `<url><loc>${loc}</loc><lastmod>2024-01-01</lastmod><priority>0.5</priority></url>`,
      )
      .join("")}</urlset>`;

  test("sitemap index recursion, gzip, and skipped children", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://s.example/sitemap.xml": text(
        `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <sitemap><loc>https://s.example/a.xml</loc></sitemap>
          <sitemap><loc>https://s.example/b.xml.gz</loc></sitemap>
          <sitemap><loc>https://s.example/missing.xml</loc></sitemap>
        </sitemapindex>`,
        "application/xml",
      ),
      "https://s.example/a.xml": text(urlset("https://s.example/1"), "application/xml"),
      "https://s.example/b.xml.gz": {
        body: new Uint8Array(gzipSync(urlset("https://s.example/2", "https://s.example/3"))),
        headers: { "content-type": "application/x-gzip" },
      },
    });
    const report = await runWithReport(
      def({
        source: { type: "sitemap", url: "https://s.example/sitemap.xml" },
        extract: { jsonata: "loc" },
      }),
      { fetch },
    );
    expect(report.data).toEqual([
      "https://s.example/1",
      "https://s.example/2",
      "https://s.example/3",
    ]);
    expect(calls).toHaveLength(4);
    expect(report.diagnostics.map((d) => d.code)).toContain("SITEMAP_SKIPPED");
  });

  test("entry fields, robots.txt, text sitemaps, and maxSitemaps", async () => {
    const { fetch } = fixtureFetch({
      "https://s.example/robots.txt": text(
        "User-agent: *\nDisallow: /admin\nSitemap: https://s.example/s1.xml\nSitemap: https://s.example/s2.txt\n",
        "text/plain",
      ),
      "https://s.example/s1.xml": text(
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:xhtml="http://www.w3.org/1999/xhtml">
        <url><loc>https://s.example/p</loc><changefreq>daily</changefreq><priority>0.8</priority>
        <image:image><image:loc>https://s.example/i.jpg</image:loc></image:image>
        <xhtml:link rel="alternate" hreflang="de" href="https://s.example/de/p"/></url></urlset>`,
        "application/xml",
      ),
      "https://s.example/s2.txt": text("https://s.example/q\nnot a url\n", "text/plain"),
    });
    const entries = (await run(
      def({ source: { type: "sitemap", url: "https://s.example/robots.txt" }, extract: {} }),
      { fetch },
    )) as Record<string, unknown>[];
    expect(entries.map((entry) => entry.loc)).toEqual([
      "https://s.example/p",
      "https://s.example/q",
    ]);
    expect(entries[0]).toMatchObject({
      changefreq: "daily",
      priority: 0.8,
      images: [{ loc: "https://s.example/i.jpg", title: null, caption: null }],
      alternates: [{ hreflang: "de", href: "https://s.example/de/p" }],
      sitemap: "https://s.example/s1.xml",
    });

    const limited = await runWithReport(
      def({
        source: { type: "sitemap", url: "https://s.example/robots.txt", maxSitemaps: 2 },
        extract: { jsonata: "loc" },
      }),
      { fetch },
    );
    expect(limited.data).toEqual("https://s.example/p");
    expect(limited.diagnostics.map((d) => d.code)).toContain("LIMIT_REACHED");
  });
});

describe("graphql sources", () => {
  const endpoint = "https://api.example/graphql";

  test("POST with JSONata variables and headers", async () => {
    const { fetch, calls } = fixtureFetch({
      [endpoint]: json({ data: { product: { name: "Widget" } } }),
    });
    const result = await run(
      def({
        inputs: { type: "object", properties: { id: { type: "string" } } },
        source: {
          type: "graphql",
          url: endpoint,
          query: "query Product($id: ID!) { product(id: $id) { name } }",
          operationName: "Product",
          queryVariables: { jsonata: "{ 'id': id }" },
        },
        extract: { path: "/product/name" },
      }),
      { fetch, inputs: { id: "42" } },
    );
    expect(result).toBe("Widget");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      query: "query Product($id: ID!) { product(id: $id) { name } }",
      operationName: "Product",
      variables: { id: "42" },
    });
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    expect(calls[0]!.headers.get("accept")).toMatch(/graphql-response\+json/);
  });

  test("GET with a persisted query", async () => {
    const hash = "a".repeat(64);
    const { fetch, calls } = fixtureFetch({ [`${endpoint}*`]: json({ data: { ok: true } }) });
    await run(
      def({
        source: {
          type: "graphql",
          url: endpoint,
          persistedQuery: { sha256Hash: hash },
          queryVariables: { first: 2 },
          request: { method: "GET" },
        },
        extract: {},
      }),
      { fetch },
    );
    const url = new URL(calls[0]!.url);
    expect(JSON.parse(url.searchParams.get("variables")!)).toEqual({ first: 2 });
    expect(JSON.parse(url.searchParams.get("extensions")!)).toEqual({
      persistedQuery: { version: 1, sha256Hash: hash },
    });
  });

  test("errors without data fail; partial data warns", async () => {
    const { fetch } = fixtureFetch({
      "https://api.example/fail": json({ errors: [{ message: "Not authorized" }] }),
      "https://api.example/partial": json({ data: { a: 1 }, errors: [{ message: "b failed" }] }),
    });
    const source = (url: string) => ({ type: "graphql", url, query: "{ a b }" }) as const;
    const error = await failure(
      run(def({ source: source("https://api.example/fail"), extract: {} }), { fetch }),
    );
    expect(error.code).toBe("GRAPHQL_ERROR");
    expect(error.message).toMatch(/Not authorized/);
    const report = await runWithReport(
      def({ source: source("https://api.example/partial"), extract: {} }),
      { fetch },
    );
    expect(report.data).toEqual({ a: 1 });
    expect(report.diagnostics.map((d) => d.code)).toContain("GRAPHQL_ERRORS");
  });

  test("cursor pagination through queryVariables", async () => {
    const { fetch } = fixtureFetch({
      [endpoint]: (_url, init) => {
        const { variables } = JSON.parse(init?.body as string) as { variables: { after?: string } };
        return variables.after === "c1"
          ? json({ data: { items: { nodes: [2], next: null } } })
          : json({ data: { items: { nodes: [1], next: "c1" } } });
      },
    });
    const result = await run(
      def({
        source: {
          type: "graphql",
          url: endpoint,
          query: "query($after: String) { items(after: $after) { nodes next } }",
          queryVariables: { jsonata: "{ 'after': cursor }" },
          pagination: { type: "cursor", variable: "cursor", cursor: { path: "/items/next" } },
        },
        extract: { path: "/items/nodes" },
      }),
      { fetch },
    );
    expect(result).toEqual([1, 2]);
  });

  test("validation", () => {
    const issues = validateDefinition(
      def({
        source: {
          type: "graphql",
          url: endpoint,
          persistedQuery: { sha256Hash: "nope" },
          request: { body: { type: "json", value: {} } },
        } as never,
        extract: {},
      }),
    ).map((issue) => issue.pointer);
    expect(issues).toEqual(["/source/persistedQuery", "/source/request/body"]);
  });
});

describe("definition-level request defaults", () => {
  test("apply to every request; sources override per header name", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://a.example/list": json({ items: [{ id: 1 }] }),
      "https://a.example/items/1": json({ name: "one" }),
      "https://a.example/meta": json({ total: 1 }),
    });
    const result = await run(
      def({
        request: {
          headers: {
            "User-Agent": "test-bot/1.0",
            "X-Team": "data",
            Authorization: { jsonata: "'Bearer ' & token" },
          },
          timeout: 5000,
        },
        inputs: { type: "object", properties: { token: { type: "string" } } },
        source: {
          type: "json",
          url: "https://a.example/list",
          request: { headers: { "x-team": "override" } },
        },
        sources: { meta: { type: "json", url: "https://a.example/meta" } },
        extract: {
          fields: {
            total: { from: { source: "meta" }, path: "/total" },
            names: {
              path: "/items",
              all: true,
              extract: {
                follow: {
                  type: "json",
                  url: "https://a.example/items/{id}",
                  variables: { id: { path: "/id" } },
                },
                extract: { path: "/name" },
              },
              transform: "flatten",
            },
          },
        },
      }),
      { fetch, inputs: { token: "s3cret" } },
    );
    expect(result).toEqual({ total: 1, names: ["one"] });
    expect(calls.map((call) => call.headers.get("user-agent"))).toEqual([
      "test-bot/1.0",
      "test-bot/1.0",
      "test-bot/1.0",
    ]);
    expect(calls.map((call) => call.headers.get("authorization"))).toEqual([
      "Bearer s3cret",
      "Bearer s3cret",
      "Bearer s3cret",
    ]);
    const list = calls.find((call) => call.url.endsWith("/list"))!;
    expect(list.headers.get("x-team")).toBe("override");
    expect(calls.find((call) => call.url.endsWith("/meta"))!.headers.get("x-team")).toBe("data");
  });

  test("are validated", () => {
    expect(
      validateDefinition(
        def({
          request: { retry: -1, nope: 1 } as never,
          source: { type: "json", url: "https://x/" },
          extract: {},
        }),
      ).map((issue) => issue.pointer),
    ).toEqual(["/request/nope", "/request/retry"]);
  });
});

describe("exampleInputs", () => {
  test("must match the inputs schema", () => {
    const base = {
      inputs: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
      source: { type: "json", url: "https://x.example/{id}" },
      extract: {},
    } satisfies Omit<ScraperDefinition, "name" | "example">;
    expect(validateDefinition(def({ ...base, exampleInputs: { id: 1 } }))).toEqual([]);
    const issues = validateDefinition(def({ ...base, exampleInputs: { id: "one" } }));
    expect(issues.map((issue) => issue.pointer)).toEqual(["/exampleInputs"]);
  });
});
