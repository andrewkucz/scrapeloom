/** One regression test per finding of the second independent review. */
import { gzipSync } from "node:zlib";
import { describe, expect, test } from "vite-plus/test";
import {
  discoverEmbeddedData,
  type Extractor,
  inspect,
  run,
  runWithReport,
  type ScraperDefinition,
  validateDefinition,
} from "../src/index.ts";
import { recordFetch, replayFetch } from "../src/testing/index.ts";
import { failure, fixtureFetch, html, json, text } from "./helpers.ts";

const def = (definition: Omit<ScraperDefinition, "name" | "example">): ScraperDefinition =>
  ({ name: "review", example: null, ...definition }) as ScraperDefinition;

describe("engine", () => {
  test("GraphQL GET variables are redacted in request logs", async () => {
    const { fetch } = fixtureFetch({
      "https://api.example/graphql*": json({ data: { ok: true } }),
    });
    const report = await runWithReport(
      def({
        source: {
          type: "graphql",
          url: "https://api.example/graphql",
          query: "{ ok }",
          queryVariables: { jsonata: "{ 'apiKey': apiKey, 'id': 1 }" },
          request: { method: "GET" },
        },
        extract: {},
      }),
      { fetch, inputs: { apiKey: "SUPERSECRET" } },
    );
    expect(JSON.stringify(report.requests)).not.toContain("SUPERSECRET");
    expect(decodeURIComponent(report.requests[0]!.url)).toContain('"apiKey":"REDACTED"');
    expect(decodeURIComponent(report.requests[0]!.url)).toContain('"id":1');
  });

  test("RDFa and Open Graph ignore prototype member names", async () => {
    const { fetch } = fixtureFetch({
      "https://x.example/": html(
        `<meta property="og:constructor" content="x"><span property="constructor">a</span><span property="__proto__">b</span>`,
      ),
    });
    const source = { type: "html", url: "https://x.example/" } as const;
    const rdfa = (await run(def({ source, extract: { from: "rdfa" } }), { fetch })) as {
      properties: Record<string, unknown>;
    }[];
    expect(Object.getOwnPropertyNames(rdfa[0]!.properties)).toContain("constructor");
    const og = (await run(def({ source, extract: { from: "openGraphObjects" } }), {
      fetch,
    })) as Record<string, unknown>;
    expect(og.constructor).toBe("x");
  });

  test("RDFa handles deeply nested markup without overflowing the stack", async () => {
    const depth = 20_000;
    const { fetch } = fixtureFetch({
      "https://x.example/": html(
        `${"<div>".repeat(depth)}<span property="name">deep</span>${"</div>".repeat(depth)}`,
      ),
    });
    const items = (await run(
      def({ source: { type: "html", url: "https://x.example/" }, extract: { from: "rdfa" } }),
      {
        fetch,
      },
    )) as { properties: Record<string, unknown> }[];
    // parse5 caps nesting, but whatever survives must not crash the walk.
    expect(Array.isArray(items)).toBe(true);
    // Stress test: about 2 s locally and over 5 s on CI's Node 22 runners.
  }, 30_000);

  test("tables: large tables, span bombs, empty thead rows, and row groups", async () => {
    const many = `<table><thead><tr><th>n</th></tr></thead><tbody>${"<tr><td>1</td></tr>".repeat(150_000)}</tbody></table>`;
    const bomb = `<table><tr>${'<td colspan="1000" rowspan="1000">x</td>'.repeat(50)}</tr>${"<tr></tr>".repeat(999)}</table>`;
    const { fetch } = fixtureFetch({
      "https://t.example/many": html(many),
      "https://t.example/bomb": html(bomb),
      "https://t.example/empty-head": html(
        "<table><thead><tr></tr><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr><tr><td>2</td></tr></tbody></table>",
      ),
      "https://t.example/groups": html(
        '<table><thead><tr><th rowspan="3">H</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
      ),
    });
    const table = (url: string) =>
      run(def({ source: { type: "html", url }, extract: { css: "table", value: "table" } }), {
        fetch,
      }) as Promise<unknown[]>;
    expect((await table("https://t.example/many")).length).toBeLessThanOrEqual(100_000);
    const started = Date.now();
    const cells = (await table("https://t.example/bomb")).flat().length;
    expect(cells).toBeLessThanOrEqual(100_000);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(await table("https://t.example/empty-head")).toEqual([{ A: "1" }, { A: "2" }]);
    // The thead rowspan stops at the end of <thead>.
    expect(await table("https://t.example/groups")).toEqual([{ H: "1", B: "2" }]);
    // Stress test: about 2 s locally and over 5 s on CI's Node 22 runners.
  }, 30_000);

  test("page scripts cannot raise raw errors through call scanning", async () => {
    const page = `<script>__sveltekit_x={}; start(+{toString:1, valueOf:1})</script>`;
    expect(discoverEmbeddedData(page, { kinds: ["sveltekit"] })).toEqual([]);
  });

  test("pagination catches redirect loops and ignored page variables", async () => {
    let calls = 0;
    const { fetch } = fixtureFetch({
      "https://p.example/items*": (url) => {
        calls++;
        return { ...json([1]), url: url.replace(/page=\d+/, "page=1") };
      },
    });
    const result = await run(
      def({
        source: {
          type: "json",
          url: "https://p.example/items{?page}",
          pagination: { type: "increment", variable: "page", maxPages: 5 },
        },
        extract: {},
      }),
      { fetch },
    );
    expect(result).toEqual([1]);
    expect(calls).toBe(2);
  });

  test("credentials are withheld from content-chosen URLs on other origins", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://site.example/sitemap.xml": text(
        `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://evil.example/x.xml</loc></sitemap><sitemap><loc>https://site.example/own.xml</loc></sitemap></sitemapindex>`,
        "application/xml",
      ),
      "https://evil.example/x.xml": text(
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>`,
        "application/xml",
      ),
      "https://site.example/own.xml": text(
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>`,
        "application/xml",
      ),
      "https://site.example/page": html(
        `<a href="https://other.example/p">x</a><a href="/same">y</a>`,
      ),
      "https://other.example/p": html("<h1>Other</h1>"),
      "https://site.example/same": html("<h1>Same</h1>"),
    });
    const request = {
      headers: {
        Authorization: "Bearer TOKEN",
        "X-Custom": { jsonata: "'v'" },
        "Accept-Language": "en",
      },
    };
    const report = await runWithReport(
      def({
        request,
        source: { type: "sitemap", url: "https://site.example/sitemap.xml" },
        extract: {},
      }),
      { fetch },
    );
    const headersFor = (url: string) => calls.find((call) => call.url === url)!.headers;
    expect(headersFor("https://site.example/sitemap.xml").get("authorization")).toBe(
      "Bearer TOKEN",
    );
    expect(headersFor("https://site.example/own.xml").get("authorization")).toBe("Bearer TOKEN");
    expect(headersFor("https://evil.example/x.xml").get("authorization")).toBeNull();
    expect(headersFor("https://evil.example/x.xml").get("x-custom")).toBeNull();
    expect(headersFor("https://evil.example/x.xml").get("accept-language")).toBe("en");
    expect(report.diagnostics.map((d) => d.code)).toContain("CREDENTIALS_WITHHELD");

    // `follow` of extracted links: same rule.
    await run(
      def({
        request,
        source: { type: "html", url: "https://site.example/page" },
        extract: {
          follow: { type: "html", url: { css: "a", attr: "href", all: true } },
          extract: { css: "h1" },
        },
      }),
      { fetch },
    );
    expect(headersFor("https://other.example/p").get("authorization")).toBeNull();
    expect(headersFor("https://site.example/same").get("authorization")).toBe("Bearer TOKEN");
  });

  test("gzip bombs are rejected", async () => {
    const body = new Uint8Array(gzipSync(Buffer.alloc(60 * 1024 * 1024)));
    const { fetch } = fixtureFetch({
      "https://g.example/sitemap.xml.gz": { body, headers: { "content-type": "application/gzip" } },
    });
    const error = await failure(
      run(
        def({ source: { type: "sitemap", url: "https://g.example/sitemap.xml.gz" }, extract: {} }),
        { fetch },
      ),
    );
    expect(error.code).toBe("LIMIT_EXCEEDED");
  });

  test("XPath: processing instructions, doctype, and minification-safe scalars", async () => {
    const { fetch } = fixtureFetch({
      "https://x.example/doc.xml": text(
        `<?xml version="1.0"?><?xml-stylesheet href="a.xsl"?><root><p>1</p><p>2</p></root>`,
        "application/xml",
      ),
      "https://x.example/": html("<!DOCTYPE html><html><body><p>a</p></body></html>"),
    });
    const xml = { type: "xml", url: "https://x.example/doc.xml" } as const;
    expect(
      await run(
        def({
          source: xml,
          extract: {
            fields: {
              pis: { xpath: "count(/processing-instruction())" },
              named: { xpath: "count(/processing-instruction('xml-stylesheet'))" },
              data: { xpath: "string(/processing-instruction())" },
              node: { xpath: "/processing-instruction()" },
              count: { xpath: "count(//p)" },
            },
          },
        }),
        { fetch },
      ),
    ).toEqual({ pis: 1, named: 1, data: 'href="a.xsl"', node: 'href="a.xsl"', count: 2 });
    expect(
      await run(
        def({
          source: { type: "html", url: "https://x.example/" },
          extract: { xpath: "count(/node())" },
        }),
        {
          fetch,
        },
      ),
    ).toBe(1);
  });

  test("pagination variables used by the definition-wide request body are valid", () => {
    expect(
      validateDefinition(
        def({
          request: { body: { type: "json", jsonata: "{ 'page': page }" } },
          source: {
            type: "json",
            url: "https://api.example/search",
            pagination: { type: "increment", variable: "page" },
          },
          extract: {},
        }),
      ),
    ).toEqual([]);
  });

  test("JSON Feed tolerates null items and empty attachment URLs", async () => {
    const { fetch } = fixtureFetch({
      "https://f.example/feed.json": json({
        version: "https://jsonfeed.org/version/1.1",
        items: [
          null,
          { id: "1", attachments: [{ url: "" }, null, { url: "https://f.example/a.mp3" }] },
        ],
      }),
    });
    const feed = (await run(
      def({ source: { type: "feed", url: "https://f.example/feed.json" }, extract: {} }),
      {
        fetch,
      },
    )) as { items: { enclosures: unknown[] }[] };
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]!.enclosures).toEqual([
      { url: "https://f.example/a.mp3", type: null, length: null },
    ]);
  });

  test("a field named __proto__ is kept as data", async () => {
    const { fetch } = fixtureFetch({ "https://x.example/": json({}) });
    const result = (await run(
      def({
        source: { type: "json", url: "https://x.example/" },
        extract: JSON.parse('{ "fields": { "__proto__": { "const": 1 } } }') as never,
      }),
      { fetch },
    )) as Record<string, unknown>;
    expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.value).toBe(1);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  test("one failing child sitemap (network error) is skipped", async () => {
    const report = await runWithReport(
      def({
        source: { type: "sitemap", url: "https://s.example/index.xml" },
        extract: { jsonata: "loc" },
      }),
      {
        fetch: async (url) => {
          if (url.endsWith("broken.xml")) throw new TypeError("connection reset");
          const body = url.endsWith("index.xml")
            ? `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://s.example/broken.xml</loc></sitemap><sitemap><loc>https://s.example/ok.xml</loc></sitemap></sitemapindex>`
            : `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://s.example/p</loc></url></urlset>`;
          return new Response(body, { headers: { "content-type": "application/xml" } });
        },
      },
    );
    expect(report.data).toBe("https://s.example/p");
    expect(report.diagnostics.map((d) => d.code)).toContain("SITEMAP_SKIPPED");
  });

  test("ng-state is not unescaped; legacy state is", () => {
    expect(
      discoverEmbeddedData(
        `<script id="ng-state" type="application/json">{"t":"&q; &a;"}</script>`,
        { kinds: ["angular"] },
      ),
    ).toEqual([{ kind: "angular", name: "ng-state", value: { t: "&q; &a;" } }]);
  });

  test("undefined input values are treated as absent", async () => {
    const { fetch, calls } = fixtureFetch({ "https://a.example/": json({}) });
    await run(
      def({
        inputs: { type: "object", properties: { token: { type: "string" } } },
        request: { headers: { Authorization: { jsonata: "token ? 'Bearer ' & token" } } },
        source: { type: "json", url: "https://a.example/" },
        extract: {},
      }),
      { fetch, inputs: { token: undefined } },
    );
    expect(calls[0]!.headers.has("authorization")).toBe(false);
  });
});

describe("inspect", () => {
  test("stays fast on pages with thousands of small lists", async () => {
    const lists = Array.from(
      { length: 3000 },
      (_, index) => `<ul><li>a${index}</li><li>b${index}</li><li>c${index}</li></ul>`,
    ).join("");
    const started = Date.now();
    await inspect({ content: `<html><body>${lists}</body></html>`, url: "https://x.example/" });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("generated selectors match exactly one container", async () => {
    const block = (n: number) =>
      `<div class="wrap"><table><tr><th>k</th></tr><tr><td>${n}a</td></tr><tr><td>${n}b</td></tr></table></div>`;
    const list = (n: number) =>
      `<section class="s"><ul class="l"><li><a href="/${n}1">x${n}1</a></li><li><a href="/${n}2">x${n}2</a></li><li><a href="/${n}3">x${n}3</a></li></ul></section>`;
    const report = await inspect({
      content: `<body>${block(1)}${block(2)}${list(1)}${list(2)}</body>`,
      url: "https://x.example/",
    });
    const page = `<body>${block(1)}${block(2)}${list(1)}${list(2)}</body>`;
    const extract = (extract: Extractor) =>
      run(
        {
          name: "l",
          source: { type: "html", url: "https://x.example/" },
          extract,
          example: [],
        },
        {
          fetch: async (url) =>
            Object.defineProperty(
              new Response(page, { headers: { "content-type": "text/html" } }),
              "url",
              {
                value: url,
              },
            ),
        },
      );
    expect(report.tables).toHaveLength(2);
    expect(await extract({ css: report.tables[1]!.selector, value: "table" })).toEqual([
      { k: "2a" },
      { k: "2b" },
    ]);
    for (const candidate of report.lists) {
      const output = await extract({ css: candidate.selector, all: true });
      expect((output as unknown[]).length).toBe(candidate.count);
      expect(candidate.count).toBe(3);
    }
  });

  test("JSON-LD typed with a full IRI is suggested", async () => {
    const report = await inspect({
      content: `<script type="application/ld+json">{"@type":"https://schema.org/Product","name":"W"}</script>`,
      url: "https://x.example/",
    });
    expect(report.suggestions.map((s) => s.title)).toContain("JSON-LD Product");
  });

  test("content mode works with URLs that need encoding", async () => {
    const report = await inspect({
      content: "<h1>Zürich</h1>",
      url: "https://example.com/wiki/Zürich page",
    });
    expect(report.suggestions.length).toBeGreaterThan(0);
  });
});

describe("fixtures", () => {
  test("Location headers are redacted", async () => {
    const recorder = recordFetch(
      async () =>
        new Response(null, {
          status: 302,
          headers: {
            location: "https://app.example/cb?code=SECRETCODE&access_token=SECRETTOKEN&x=1",
          },
        }),
    );
    await recorder.fetch("https://auth.example/", { redirect: "manual" });
    const text = JSON.stringify(recorder.fixtures());
    expect(text).not.toContain("SECRET");
    expect(text).toContain("x=1");
  });

  test("bodiless statuses and HEAD replay", async () => {
    const fixtures = [
      {
        request: { method: "GET", url: "https://x.example/205" },
        response: { status: 205, headers: {}, body: "" },
      },
      {
        request: { method: "HEAD", url: "https://x.example/h" },
        response: { status: 200, headers: {}, body: "" },
      },
    ];
    const fetch = replayFetch(fixtures);
    expect((await fetch("https://x.example/205")).status).toBe(205);
    expect((await fetch("https://x.example/h", { method: "HEAD" })).status).toBe(200);
  });

  test("FormData and Blob bodies are told apart", async () => {
    const recorder = recordFetch(
      async (_url, init) => new Response(String((init?.body as FormData | Blob) instanceof Blob)),
    );
    const a = new FormData();
    a.set("q", "a");
    const b = new FormData();
    b.set("q", "b");
    await recorder.fetch("https://x.example/", { method: "POST", body: a });
    await recorder.fetch("https://x.example/", { method: "POST", body: b });
    await recorder.fetch("https://x.example/", { method: "POST", body: new Blob(["c"]) });
    const hashes = recorder.fixtures().map((fixture) => fixture.request.bodySha256);
    expect(new Set(hashes).size).toBe(3);
    expect(hashes.every(Boolean)).toBe(true);
    // FormData hashes are stable (no random multipart boundary).
    const again = new FormData();
    again.set("q", "a");
    const replay = replayFetch(recorder.fixtures());
    expect(await (await replay("https://x.example/", { method: "POST", body: again })).text()).toBe(
      "false",
    );
  });

  test("UTF-8 BOMs survive, and fixtures keep request order", async () => {
    const recorder = recordFetch(async (url) => {
      if (url.endsWith("/a")) await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]));
    });
    await Promise.all([
      recorder.fetch("https://x.example/a"),
      recorder.fetch("https://x.example/b"),
    ]);
    const fixtures = recorder.fixtures();
    expect(fixtures.map((fixture) => fixture.request.url)).toEqual([
      "https://x.example/a",
      "https://x.example/b",
    ]);
    const replayed = await replayFetch(fixtures)("https://x.example/a");
    expect(new Uint8Array(await replayed.arrayBuffer())).toEqual(
      new Uint8Array([0xef, 0xbb, 0xbf, 0x61]),
    );
  });
});
