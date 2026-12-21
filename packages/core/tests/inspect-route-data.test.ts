import { describe, expect, test } from "vite-plus/test";
import {
  inspect,
  run,
  validateDefinition,
  type FetchLike,
  type InspectReport,
} from "../src/index.ts";
import { fixtureFetch, html, json, text, type Route } from "./helpers.ts";

const nextPage = (data: Record<string, unknown>) =>
  html(
    `<!doctype html><html><head><title>Widget</title></head><body><div id="__next"><h1>Widget</h1></div>
    <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { product: { id: 1, name: "Widget" } }, __N_SSP: true },
      page: "/products/[slug]",
      query: { slug: "widget" },
      buildId: "b1d",
      isFallback: false,
      gssp: true,
      scriptLoader: [],
      ...data,
    })}</script></body></html>`,
  );

const nextJson = json({ pageProps: { product: { id: 1, name: "Widget" } }, __N_SSP: true });

const routeSuggestions = (report: InspectReport) =>
  report.suggestions.filter((suggestion) => suggestion.definition.name.endsWith("-route-data"));

/** Every route-data suggestion is valid and reproduces its example with the same fetch. */
async function expectRunnable(report: InspectReport, fetch: FetchLike) {
  for (const { definition } of routeSuggestions(report)) {
    expect(validateDefinition(definition)).toEqual([]);
    const output = await run(definition, { fetch });
    expect(JSON.stringify(output)).toContain(JSON.stringify(definition.example).slice(1, 20));
  }
}

describe("inspect: route-data endpoints", () => {
  test("lists endpoints without fetching them by default", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://shop.example/products/widget": nextPage({}),
      "https://shop.example/_next/data/b1d/products/widget.json": nextJson,
    });
    const report = await inspect("https://shop.example/products/widget", { fetch });
    expect(calls).toHaveLength(1);
    expect(report.routeData).toEqual([
      {
        framework: "next",
        url: "https://shop.example/_next/data/b1d/products/widget.json",
        format: "json",
        summary: expect.stringContaining("getServerSideProps"),
        status: null,
      },
    ]);
    expect(routeSuggestions(report)).toEqual([]);
  });

  test("Next.js: reads the build id from the page and follows the data route", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://shop.example/products/widget": nextPage({}),
      "https://shop.example/_next/data/b1d/products/widget.json": nextJson,
    });
    const report = await inspect("https://shop.example/products/widget", {
      fetch,
      fetchRouteData: true,
      request: { headers: { "X-Test": "1" } },
    });
    expect(calls.map((call) => call.url)).toEqual([
      "https://shop.example/products/widget",
      "https://shop.example/_next/data/b1d/products/widget.json",
    ]);
    // The endpoint request uses inspect's request settings, asking for JSON.
    expect(calls[1]!.headers.get("x-test")).toBe("1");
    expect(calls[1]!.headers.get("accept")).toContain("application/json");
    expect(report.routeData[0]!.status).toBe(200);

    const [suggestion] = routeSuggestions(report);
    expect(suggestion!.title).toBe("Next.js data route (pageProps)");
    expect(suggestion!.description).toContain("build id changes on every deploy");
    expect(suggestion!.definition).toMatchObject({
      name: "shop-example-next-route-data",
      source: { type: "html", url: "https://shop.example/products/widget" },
      extract: {
        follow: {
          type: "json",
          url: "https://shop.example/_next/data/{buildId}/products/widget.json",
          variables: { buildId: { from: "nextData", path: "/buildId" } },
        },
        extract: { path: "/pageProps" },
      },
      example: { product: { id: 1, name: "Widget" } },
    });
    // Ordered right after the page's own __NEXT_DATA__ suggestion.
    const titles = report.suggestions.map((item) => item.title);
    expect(titles.indexOf("Next.js data route (pageProps)")).toBe(
      titles.indexOf("Next.js __NEXT_DATA__ (__NEXT_DATA__)") + 1,
    );
    await expectRunnable(report, fetch);
  });

  test("Next.js: basePath, locale, query, and the root page", async () => {
    const localized = await inspect(
      {
        url: "https://shop.example/store/fr/products/widget?ref=home",
        content: nextPage({ locale: "fr", defaultLocale: "en" }).body as string,
        contentType: "text/html",
      },
      {},
    );
    expect(localized.routeData.map((item) => item.url)).toEqual([
      "https://shop.example/store/_next/data/b1d/fr/products/widget.json?ref=home",
    ]);

    // The default locale has no URL prefix, but the data route always has one.
    const root = (data: Record<string, unknown>, url = "https://shop.example/") =>
      inspect({
        url,
        content: nextPage({ page: "/", query: {}, gssp: false, gsp: true, ...data }).body as string,
      });
    expect((await root({})).routeData[0]!.url).toBe(
      "https://shop.example/_next/data/b1d/index.json",
    );
    expect((await root({ locale: "en", defaultLocale: "en" })).routeData[0]!.url).toBe(
      "https://shop.example/_next/data/b1d/en.json",
    );
    // Catch-all routes and trailing slashes.
    const docs = await inspect({
      url: "https://shop.example/docs/a/b/",
      content: nextPage({ page: "/docs/[...slug]", query: { slug: ["a", "b"] } }).body as string,
    });
    expect(docs.routeData[0]!.url).toBe("https://shop.example/_next/data/b1d/docs/a/b.json");
  });

  test("Next.js: no data route without getServerSideProps/getStaticProps", async () => {
    for (const data of [
      { gssp: undefined, autoExport: true, nextExport: true },
      { gssp: undefined, gip: true },
      { isFallback: true },
      // A rewritten URL: the route is not at the end of the path.
      { page: "/products/[slug]", query: { slug: "other" } },
    ]) {
      const report = await inspect({
        url: "https://shop.example/products/widget",
        content: nextPage(data).body as string,
      });
      expect(report.routeData).toEqual([]);
    }
  });

  test("an endpoint that fails yields no suggestion, and inspect still succeeds", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.example/products/widget": nextPage({}),
      // The data route 404s (e.g. the build id is stale).
    });
    const report = await inspect("https://shop.example/products/widget", {
      fetch,
      fetchRouteData: true,
    });
    expect(report.routeData[0]!.status).toBe(404);
    expect(routeSuggestions(report)).toEqual([]);
    expect(report.suggestions.length).toBeGreaterThan(0);

    const failing: Route = () => {
      throw new TypeError("network down");
    };
    const broken = fixtureFetch({
      "https://shop.example/products/widget": nextPage({}),
      "https://shop.example/_next/data/*": failing,
    });
    const report2 = await inspect("https://shop.example/products/widget", {
      fetch: broken.fetch,
      fetchRouteData: true,
      request: { retry: 0 },
    });
    expect(report2.routeData[0]!.status).toBeNull();
    expect(routeSuggestions(report2)).toEqual([]);

    // A 200 response that is not the data (an HTML fallback) is not a suggestion either.
    const fallback = fixtureFetch({
      "https://shop.example/products/widget": nextPage({}),
      "https://shop.example/_next/data/*": html("<html><body>Not here</body></html>"),
    });
    const report3 = await inspect("https://shop.example/products/widget", {
      fetch: fallback.fetch,
      fetchRouteData: true,
    });
    expect(report3.routeData[0]!.status).toBe(200);
    expect(routeSuggestions(report3)).toEqual([]);
  });

  test("Nuxt: the payload from data-src, decoded as devalue", async () => {
    const payload = JSON.stringify([{ data: 1 }, { post: 2 }, { title: 3 }, "Hello"]);
    const { fetch } = fixtureFetch({
      "https://nuxt.example/blog/hello": html(
        `<html><head>
        <link rel="preload" as="fetch" crossorigin="anonymous" href="/blog/hello/_payload.json?9f8e">
        <link rel="prefetch" as="fetch" href="/blog/other/_payload.json?9f8e">
        </head><body><div id="__nuxt"></div>
        <script type="application/json" data-nuxt-data="nuxt-app" data-ssr="true" id="__NUXT_DATA__" data-src="/blog/hello/_payload.json?9f8e">[{"serverRendered":1},true]</script>
        </body></html>`,
      ),
      "https://nuxt.example/blog/hello/_payload.json?9f8e": text(payload, "application/json"),
    });
    const report = await inspect("https://nuxt.example/blog/hello", {
      fetch,
      fetchRouteData: true,
    });
    // The preload link is the same payload; the prefetched one belongs to another page.
    expect(report.routeData).toMatchObject([
      {
        framework: "nuxt",
        url: "https://nuxt.example/blog/hello/_payload.json?9f8e",
        format: "devalue",
        status: 200,
      },
    ]);
    expect(routeSuggestions(report)[0]!.definition).toMatchObject({
      source: {
        type: "json",
        url: "https://nuxt.example/blog/hello/_payload.json?9f8e",
        format: "devalue",
      },
      example: { data: { post: { title: "Hello" } } },
    });
    await expectRunnable(report, fetch);
  });

  test("Nuxt: a preload link alone is evidence; no payload is guessed without one", async () => {
    const withLink = await inspect({
      url: "https://nuxt.example/",
      content: `<html><head><link rel="modulepreload" href="/_payload.json?x"></head><body>
        <script type="application/json" id="__NUXT_DATA__">[{"serverRendered":1},true]</script></body></html>`,
    });
    expect(withLink.routeData.map((item) => item.url)).toEqual([
      "https://nuxt.example/_payload.json?x",
    ]);
    const without = await inspect({
      url: "https://nuxt.example/blog/hello",
      content: `<html><body><script type="application/json" id="__NUXT_DATA__" data-ssr="true">[{"serverRendered":1},true]</script></body></html>`,
    });
    expect(without.embedded.map((item) => item.kind)).toContain("nuxt");
    expect(without.routeData).toEqual([]);
  });

  test("SvelteKit: <path>/__data.json, keeping the query", async () => {
    const envelope = JSON.stringify({
      type: "data",
      nodes: [null, { type: "data", data: [{ post: 1 }, { title: 2 }, "Hello"], uses: {} }],
    });
    const page = `<html><body><div style="display: contents"><script>
      { __sveltekit_x = {}; const element = document.currentScript.parentElement;
        const data = [null,{type:"data",data:{post:{title:"Hello"}},uses:{}}];
        Promise.all([import("./_app/start.js"), import("./_app/app.js")]).then(([kit, app]) => {
          kit.start(app, element, { node_ids: [0, 2], data, form: null, error: null }); }); }
    </script></div></body></html>`;
    const { fetch } = fixtureFetch({
      "https://kit.example/blog/hello/?tab=1": html(page),
      "https://kit.example/blog/hello/__data.json?tab=1": text(envelope, "application/json"),
    });
    const report = await inspect("https://kit.example/blog/hello/?tab=1", {
      fetch,
      fetchRouteData: true,
    });
    expect(report.routeData).toMatchObject([
      {
        framework: "sveltekit",
        url: "https://kit.example/blog/hello/__data.json?tab=1",
        format: "devalue",
        status: 200,
      },
    ]);
    expect(routeSuggestions(report)[0]!.definition).toMatchObject({
      source: { type: "json", format: "devalue" },
      example: { nodes: [null, { post: { title: "Hello" } }], data: { post: { title: "Hello" } } },
    });
    await expectRunnable(report, fetch);

    const root = await inspect({ url: "https://kit.example/", content: page });
    expect(root.routeData[0]!.url).toBe("https://kit.example/__data.json");
    // No server load data: no data endpoint.
    const universal = await inspect({
      url: "https://kit.example/",
      content: page.replace(
        `[null,{type:"data",data:{post:{title:"Hello"}},uses:{}}]`,
        "[null,null]",
      ),
    });
    expect(universal.routeData).toEqual([]);
  });

  test("React Router 7: <path>.data, decoded as turbo-stream", async () => {
    const page = (basename = "/") =>
      `<html><body><script>window.__reactRouterContext = {"basename":${JSON.stringify(basename)},"future":{},"ssr":true,"isSpaMode":false};</script></body></html>`;
    const { fetch } = fixtureFetch({
      "https://rr.example/products/1?color=red": html(page()),
      "https://rr.example/products/1.data?color=red": text(
        '[{"_1":2},"routes/product",{"_3":4},"data",{"_5":6},"name","Widget"]\n',
        "text/x-script",
      ),
    });
    const report = await inspect("https://rr.example/products/1?color=red", {
      fetch,
      fetchRouteData: true,
    });
    expect(report.routeData).toMatchObject([
      {
        framework: "react-router",
        url: "https://rr.example/products/1.data?color=red",
        format: "turbo-stream",
        status: 200,
      },
    ]);
    expect(routeSuggestions(report)[0]!.definition).toMatchObject({
      source: { type: "json", format: "turbo-stream" },
      example: { "routes/product": { data: { name: "Widget" } } },
    });
    await expectRunnable(report, fetch);

    const root = await inspect({ url: "https://rr.example/", content: page() });
    expect(root.routeData[0]!.url).toBe("https://rr.example/_root.data");
    const based = await inspect({ url: "https://rr.example/app/", content: page("/app/") });
    expect(based.routeData[0]!.url).toBe("https://rr.example/app/_root.data");
    const spa = await inspect({
      url: "https://rr.example/",
      content: page().replace('"isSpaMode":false', '"isSpaMode":true'),
    });
    expect(spa.routeData).toEqual([]);
  });

  test("Remix v2: ?_data=<leaf route id>, or .data with single fetch", async () => {
    const page = (future: Record<string, unknown> = {}) =>
      `<html><body><script>window.__remixContext = ${JSON.stringify({
        future,
        state: {
          loaderData: { root: { user: null }, "routes/products.$id": { product: { id: 7 } } },
        },
      })};</script></body></html>`;
    const { fetch } = fixtureFetch({
      "https://remix.example/products/7": html(page()),
      "https://remix.example/products/7?_data=routes%2Fproducts.%24id": json({
        product: { id: 7 },
      }),
    });
    const report = await inspect("https://remix.example/products/7", {
      fetch,
      fetchRouteData: true,
    });
    expect(report.routeData).toMatchObject([
      {
        framework: "remix",
        url: "https://remix.example/products/7?_data=routes%2Fproducts.%24id",
        status: 200,
      },
    ]);
    expect(routeSuggestions(report)[0]).toMatchObject({
      title: "Remix loader data (routes/products.$id)",
      definition: { example: { product: { id: 7 } } },
    });
    await expectRunnable(report, fetch);

    const singleFetch = await inspect({
      url: "https://remix.example/products/7",
      content: page({ v3_singleFetch: true }),
    });
    expect(singleFetch.routeData).toMatchObject([
      { framework: "remix", url: "https://remix.example/products/7.data", format: "turbo-stream" },
    ]);
  });

  test("Gatsby: page-data.json", async () => {
    const { fetch } = fixtureFetch({
      "https://gatsby.example/blog/hello/": html(
        `<html><body><script>/*<![CDATA[*/window.pagePath="/blog/hello/";window.___webpackCompilationHash="abc";/*]]>*/</script></body></html>`,
      ),
      "https://gatsby.example/page-data/blog/hello/page-data.json": json({
        componentChunkName: "component---src-templates-post-js",
        path: "/blog/hello/",
        result: { data: { post: { title: "Hello" } }, pageContext: { slug: "hello" } },
      }),
    });
    const report = await inspect("https://gatsby.example/blog/hello/", {
      fetch,
      fetchRouteData: true,
    });
    expect(report.routeData).toMatchObject([
      {
        framework: "gatsby",
        url: "https://gatsby.example/page-data/blog/hello/page-data.json",
        status: 200,
      },
    ]);
    expect(routeSuggestions(report)[0]!.definition).toMatchObject({
      extract: { path: "/result" },
      example: { data: { post: { title: "Hello" } }, pageContext: { slug: "hello" } },
    });
    await expectRunnable(report, fetch);
  });
});
