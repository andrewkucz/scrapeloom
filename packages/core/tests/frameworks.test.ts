import { describe, expect, test } from "vite-plus/test";
import { discoverEmbeddedData, run, type ScraperDefinition } from "../src/index.ts";
import { fixtureFetch, html, json } from "./helpers.ts";

const def = (definition: Omit<ScraperDefinition, "name" | "example">): ScraperDefinition =>
  ({ name: "test", example: null, ...definition }) as ScraperDefinition;

describe("SvelteKit", () => {
  test("SvelteKit 2 `const data = [...]` node data, merged", () => {
    const page = `<body><div style="display: contents">
      <script type="application/json" data-sveltekit-fetched data-url="/api/user">{"status":200,"statusText":"","headers":{},"body":"{\\"name\\":\\"Ann\\"}"}</script>
      <script>
        {
          __sveltekit_1x2y = { base: new URL(".", location).pathname.slice(0, -1) };
          const element = document.currentScript.parentElement;
          const data = [{type:"data",data:{site:"Demo"},uses:{}},{type:"data",data:{post:{title:"Hello",tags:["a","b"],date:new Date(1704067200000)}},uses:{params:["slug"]}}];
          Promise.all([import("./_app/immutable/entry/start.js"), import("./_app/immutable/entry/app.js")]).then(([kit, app]) => {
            kit.start(app, element, { node_ids: [0, 2], data, form: null, error: null });
          });
        }
      </script></div></body>`;
    const candidates = discoverEmbeddedData(page, { kinds: ["sveltekit"] });
    expect(candidates).toEqual([
      {
        kind: "sveltekit",
        name: "/api/user",
        value: { url: "/api/user", status: 200, body: { name: "Ann" } },
      },
      {
        kind: "sveltekit",
        name: "kit.start",
        value: {
          nodes: [
            { site: "Demo" },
            { post: { title: "Hello", tags: ["a", "b"], date: "2024-01-01T00:00:00.000Z" } },
          ],
          data: {
            site: "Demo",
            post: { title: "Hello", tags: ["a", "b"], date: "2024-01-01T00:00:00.000Z" },
          },
        },
      },
    ]);
  });

  test("early SvelteKit 1 module-script `start({ hydrate })` data", async () => {
    const page = `<div><script type="module" data-sveltekit-hydrate="45h">
      import { start } from "/_app/immutable/start-a1b2.js";
      start({
        env: {},
        hydrate: { node_ids: [0, 1], data: [null, {type:"data",data:{items:[1,2]},uses:{}}], form: null, error: null },
        paths: { assets: "", base: "" },
        target: document.querySelector('[data-sveltekit-hydrate="45h"]').parentNode,
        version: "1690000000000"
      });
    </script></div>`;
    const { fetch } = fixtureFetch({ "https://svelte.example/": html(page) });
    expect(
      await run(
        def({
          source: { type: "embedded-json", url: "https://svelte.example/", kind: "sveltekit" },
          extract: { path: "/data/items" },
        }),
        { fetch },
      ),
    ).toEqual([1, 2]);
  });
});

describe("Qwik, Angular, Gatsby, Shopify", () => {
  test("Qwik state is returned raw", () => {
    expect(
      discoverEmbeddedData(
        `<script type="qwik/json">{"refs":{},"ctx":{},"objs":["Hello",1],"subs":[]}</script>`,
      ),
    ).toEqual([
      {
        kind: "qwik",
        name: "qwik/json",
        value: { refs: {}, ctx: {}, objs: ["Hello", 1], subs: [] },
      },
    ]);
  });

  test("Angular TransferState, current and legacy escaping", () => {
    const current = discoverEmbeddedData(
      `<script id="ng-state" type="application/json">{"products":{"b":[{"id":1}],"s":200}}</script>`,
      { kinds: ["angular"] },
    );
    expect(current).toEqual([
      { kind: "angular", name: "ng-state", value: { products: { b: [{ id: 1 }], s: 200 } } },
    ]);
    const legacy = discoverEmbeddedData(
      `<script id="serverApp-state" type="application/json">{&q;title&q;:&q;Tom &a; Jerry&q;}</script>`,
    );
    expect(legacy).toEqual([
      { kind: "angular", name: "serverApp-state", value: { title: "Tom & Jerry" } },
    ]);
    // Without the angular kind, ng-state is still a plain JSON script.
    expect(
      discoverEmbeddedData(`<script id="ng-state" type="application/json">{"a":1}</script>`, {
        kinds: ["json"],
      }),
    ).toEqual([{ kind: "json", name: "ng-state", value: { a: 1 } }]);
  });

  test("Gatsby page data is followed from pagePath", async () => {
    const { fetch } = fixtureFetch({
      "https://gatsby.example/blog/hello/": html(
        `<script id="gatsby-script-loader">/*<![CDATA[*/window.pagePath="/blog/hello/";window.___webpackCompilationHash="abc123";/*]]>*/</script>`,
      ),
      "https://gatsby.example/page-data/blog/hello/page-data.json": json({
        result: { data: { markdownRemark: { frontmatter: { title: "Hello" } } } },
      }),
    });
    const result = await run(
      def({
        source: {
          type: "embedded-json",
          url: "https://gatsby.example/blog/hello/",
          kind: "gatsby",
        },
        extract: {
          follow: { type: "json", url: { path: "/pageDataUrl" } },
          extract: { path: "/result/data/markdownRemark/frontmatter/title" },
        },
      }),
      { fetch },
    );
    expect(result).toBe("Hello");
    expect(
      discoverEmbeddedData(`<script>window.pagePath="/";</script>`, { kinds: ["gatsby"] }),
    ).toEqual([
      {
        kind: "gatsby",
        name: "pagePath",
        value: {
          pagePath: "/",
          pageDataUrl: "/page-data/index/page-data.json",
          compilationHash: null,
        },
      },
    ]);
  });

  test("Shopify analytics meta and product JSON", () => {
    const page = `
      <script type="application/json" id="ProductJson-main">{"id":7,"title":"Tee","variants":[{"id":71,"price":1999}]}</script>
      <script>
        window.ShopifyAnalytics = window.ShopifyAnalytics || {};
        window.ShopifyAnalytics.meta = window.ShopifyAnalytics.meta || {};
        window.ShopifyAnalytics.meta.currency = 'EUR';
        var meta = {"product":{"id":7,"vendor":"Acme","variants":[{"id":71,"price":1999,"sku":"T-1"}]},"page":{"pageType":"product","resourceId":7}};
        for (var attr in meta) { window.ShopifyAnalytics.meta[attr] = meta[attr]; }
      </script>`;
    expect(discoverEmbeddedData(page, { kinds: ["shopify"] })).toEqual([
      {
        kind: "shopify",
        name: "ProductJson-main",
        value: { id: 7, title: "Tee", variants: [{ id: 71, price: 1999 }] },
      },
      {
        kind: "shopify",
        name: "ShopifyAnalytics.meta",
        value: {
          product: { id: 7, vendor: "Acme", variants: [{ id: 71, price: 1999, sku: "T-1" }] },
          page: { pageType: "product", resourceId: 7 },
          currency: "EUR",
        },
      },
    ]);
  });
});
