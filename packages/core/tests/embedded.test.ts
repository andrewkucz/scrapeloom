import { describe, expect, test } from "vite-plus/test";
import {
  discoverEmbeddedData,
  inspect,
  run,
  runWithReport,
  ScraperSourceError,
  type ScraperDefinition,
  validateDefinition,
} from "../src/index.ts";
import { fixtureFetch, html, text, failure } from "./helpers.ts";

const page = `<!doctype html><html><head>
<script type="application/ld+json">
  // comments and trailing commas are tolerated
  {"@context": "https://schema.org", "@graph": [
    {"@type": "Product", "name": "Widget", "offers": {"@type": "Offer", "price": "19.99", "priceCurrency": "USD"},},
    {"@type": "Organization", "name": "Acme"}
  ]}
</script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"BreadcrumbList","name":"line one
line two"}</script>
<script type="application/ld+json">{ this is not json </script>
<script type="application/json" id="config">{"locale":"en-US"}</script>
<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"product":{"id":7,"name":"Widget"}}},"page":"/p/[id]"}</script>
<script>window.__INITIAL_STATE__ = JSON.parse("{\\"user\\":{\\"id\\":1,\\"name\\":\\"Ann\\"}}");</script>
<script>window.APP_STATE = {cart: {items: [1, 2], total: .5e1}, createdAt: new Date("2024-01-02T03:04:05Z"), handler: function () {}, missing: undefined};
window.analyticsId = "UA-1";</script>
<script>window.__APOLLO_STATE__={"Product:1":{"__typename":"Product","id":1,"name":"Widget"}};</script>
<script src="/app.js"></script>
</head><body>
<div id="app" data-page="{&quot;component&quot;:&quot;Product&quot;,&quot;props&quot;:{&quot;name&quot;:&quot;Widget&quot;}}"></div>
<astro-island uid="1" component-url="/_astro/Counter.abc.js" opts='{"name":"Counter","value":true}' props='{"count":[0,5],"tags":[1,[[0,"a"],[0,"b"]]],"when":[3,"2024-01-01T00:00:00.000Z"],"nested":[0,{"x":[0,1]}],"set":[5,"[[0,1],[0,2]]"],"map":[4,"[[1,[[0,\\"k\\"],[0,\\"v\\"]]]]"]}'></astro-island>
<div class="widget" data-props='{"id": 42, "variant": "blue"}'></div>
</body></html>`;

const frameworks = {
  nuxt3: `<html><body><div id="__nuxt"></div><script type="application/json" data-nuxt-data="nuxt-app" data-ssr="true" id="__NUXT_DATA__">[["ShallowReactive",1],{"data":2,"state":4,"once":5},["ShallowReactive",3],{"product":6},{},["Set"],{"name":7,"price":8,"added":9},"Widget",19.99,["Date","2024-03-04T05:06:07.000Z"]]</script></body></html>`,
  nuxt2: `<html><body><script>window.__NUXT__=(function(a,b,c){c.extra=true;return {layout:"default",data:[{product:{name:a,price:b,meta:c}}],state:{}}}("Widget",19.99,{}));</script></body></html>`,
  remix: `<html><body><script>window.__remixContext = {"url":"/p/1","state":{"loaderData":{"root":null,"routes/p.$id":{"name":"Widget"}}}};__remixContext.p = function(){};</script></body></html>`,
  reactRouter: `<html><body>
<script>window.__reactRouterContext = {"basename":"/","future":{},"ssr":true,"isSpaMode":false};window.__reactRouterContext.stream = new ReadableStream({start(controller){window.__reactRouterContext.streamController = controller;}}).pipeThrough(new TextEncoderStream());</script>
<script>window.__reactRouterContext.streamController.enqueue("[{\\"_1\\":2},\\"loaderData\\",{\\"_3\\":4},\\"routes/p\\",{\\"_5\\":6,\\"_7\\":8},\\"name\\",\\"Widget\\",\\"price\\",19.99]\\n");</script>
<script>window.__reactRouterContext.streamController.close();</script></body></html>`,
};

const { fetch } = fixtureFetch({
  "https://site.test/page": html(page),
  "https://site.test/nuxt3": html(frameworks.nuxt3),
  "https://site.test/nuxt2": html(frameworks.nuxt2),
  "https://site.test/remix": html(frameworks.remix),
  "https://site.test/rr": html(frameworks.reactRouter),
  "https://site.test/config.js": text(
    'window.CONFIG = {apiBase: "https://api.site.test", flags: {beta: !0, legacy: !1}};',
    "application/javascript",
  ),
  "https://site.test/empty": html("<html><body><script>var x = 1;</script></body></html>"),
});

function embedded(
  url: string,
  selector: Omit<
    Extract<ScraperDefinition["source"], { type: "embedded-json" }>,
    "type" | "url"
  > = {},
  extract: ScraperDefinition["extract"] = {},
) {
  return run(
    {
      name: "embedded",
      source: { type: "embedded-json", url, ...selector },
      extract,
      example: null,
    },
    { fetch },
  );
}

describe("embedded-json source", () => {
  test("JSON-LD: flattens @graph, tolerates comments/trailing commas and raw newlines, skips malformed blocks", async () => {
    const products = await embedded(
      "https://site.test/page",
      { kind: "json-ld", all: true },
      { jsonata: "$.`@type`" },
    );
    expect(products).toEqual(["Product", "Organization", "BreadcrumbList"]);
    const product = await embedded(
      "https://site.test/page",
      { kind: "json-ld", match: "`@type` = 'Product'" },
      {
        fields: {
          name: { jsonata: "name" },
          price: { jsonata: "offers.price", transform: "number" },
        },
      },
    );
    expect(product).toEqual({ name: "Widget", price: 19.99 });
    const crumbs = await embedded(
      "https://site.test/page",
      { kind: "json-ld", match: "`@type` = 'BreadcrumbList'" },
      { jsonata: "name" },
    );
    expect(crumbs).toBe("line one\nline two");
  });

  test("JSON-LD nodes inherit the @context of their @graph", async () => {
    const node = await embedded("https://site.test/page", {
      kind: "json-ld",
      match: "`@type` = 'Organization'",
    });
    expect(node).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Acme",
    });
  });

  test("Next.js __NEXT_DATA__", async () => {
    expect(
      await embedded(
        "https://site.test/page",
        { kind: "next-data" },
        { jsonata: "props.pageProps.product" },
      ),
    ).toEqual({
      id: 7,
      name: "Widget",
    });
  });

  test("JSON script tags by selector", async () => {
    expect(await embedded("https://site.test/page", { kind: "json", selector: "#config" })).toEqual(
      { locale: "en-US" },
    );
  });

  test("JS assignments: automatic discovery, JSON.parse, literals, Date, functions dropped", async () => {
    const candidates = await embedded("https://site.test/page", { kind: "assignment", all: true });
    expect(candidates).toEqual([
      { user: { id: 1, name: "Ann" } },
      { cart: { items: [1, 2], total: 5 }, createdAt: "2024-01-02T03:04:05.000Z" },
    ]);
  });

  test("JS assignments: explicit variable", async () => {
    expect(
      await embedded(
        "https://site.test/page",
        { variable: "window.__INITIAL_STATE__" },
        { jsonata: "user.name" },
      ),
    ).toBe("Ann");
    expect(await embedded("https://site.test/page", { variable: "analyticsId" })).toBe("UA-1");
  });

  test("Apollo, Inertia, Astro, and attribute JSON", async () => {
    expect(
      await embedded("https://site.test/page", { kind: "apollo" }, { jsonata: "*.name" }),
    ).toBe("Widget");
    expect(
      await embedded("https://site.test/page", { kind: "inertia" }, { jsonata: "props.name" }),
    ).toBe("Widget");
    expect(await embedded("https://site.test/page", { kind: "astro" })).toEqual({
      count: 5,
      tags: ["a", "b"],
      when: "2024-01-01T00:00:00.000Z",
      nested: { x: 1 },
      set: [1, 2],
      map: { k: "v" },
    });
    expect(
      await embedded("https://site.test/page", { selector: ".widget", attribute: "data-props" }),
    ).toEqual({ id: 42, variant: "blue" });
  });

  test("Nuxt 3 (devalue) and Nuxt 2 (IIFE)", async () => {
    expect(await embedded("https://site.test/nuxt3", { kind: "nuxt" })).toEqual({
      data: { product: { name: "Widget", price: 19.99, added: "2024-03-04T05:06:07.000Z" } },
      state: {},
      once: [],
    });
    expect(
      await embedded("https://site.test/nuxt2", { kind: "nuxt" }, { jsonata: "data[0].product" }),
    ).toEqual({
      name: "Widget",
      price: 19.99,
      meta: { extra: true },
    });
  });

  test("Remix and React Router 7 (streamed turbo-stream)", async () => {
    expect(
      await embedded(
        "https://site.test/remix",
        { kind: "remix" },
        { jsonata: "state.loaderData.`routes/p.$id`.name" },
      ),
    ).toBe("Widget");
    expect(await embedded("https://site.test/rr", { kind: "react-router" })).toEqual({
      basename: "/",
      future: {},
      ssr: true,
      isSpaMode: false,
      loaderData: { "routes/p": { name: "Widget", price: 19.99 } },
    });
  });

  test("JavaScript responses are scanned as a single script", async () => {
    expect(await embedded("https://site.test/config.js", { variable: "window.CONFIG" })).toEqual({
      apiBase: "https://api.site.test",
      flags: { beta: true, legacy: false },
    });
  });

  test("DATA_NOT_FOUND when nothing matches", async () => {
    const none = await failure(embedded("https://site.test/empty", { kind: "json-ld" }));
    expect(none).toBeInstanceOf(ScraperSourceError);
    expect(none.code).toBe("DATA_NOT_FOUND");
    const noMatch = await failure(
      embedded("https://site.test/page", { kind: "json-ld", match: "`@type` = 'Recipe'" }),
    );
    expect(noMatch.code).toBe("DATA_NOT_FOUND");
  });

  test("malformed candidates are reported as diagnostics", async () => {
    const report = await runWithReport(
      {
        name: "d",
        source: { type: "embedded-json", url: "https://site.test/page", kind: "json-ld" },
        extract: {},
        example: null,
      },
      { fetch },
    );
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: "CANDIDATE_SKIPPED", level: "warning" }),
    );
  });
});

describe("embedded data inside HTML extraction", () => {
  test("combines HTML and embedded representations from a single request", async () => {
    const calls = fixtureFetch({ "https://site.test/page": html(page) });
    const result = await run(
      {
        name: "combined",
        source: { type: "html", url: "https://site.test/page" },
        extract: {
          fields: {
            fromJsonLd: {
              from: "jsonLd",
              jsonata: "$[`@type`='Product'].offers.price",
              transform: "number",
            },
            fromNext: { from: "nextData", jsonata: "page" },
            jsonScripts: { from: "jsonScripts", jsonata: "$count($)" },
            kinds: { from: "embedded", jsonata: "$distinct(kind)" },
            selected: {
              from: { embedded: { kind: "assignment", match: "$exists(cart)" } },
              jsonata: "cart.total",
            },
          },
        },
        example: {},
      },
      { fetch: calls.fetch },
    );
    expect(result).toEqual({
      fromJsonLd: 19.99,
      fromNext: "/p/[id]",
      jsonScripts: 4,
      kinds: ["json-ld", "json", "next-data", "assignment", "apollo", "inertia", "astro"],
      selected: 5,
    });
    expect(calls.calls).toHaveLength(1);
  });

  test("discoverEmbeddedData lists candidates for authoring", () => {
    const candidates = discoverEmbeddedData(page);
    expect(candidates.map((candidate) => [candidate.kind, candidate.name])).toEqual([
      ["json-ld", undefined],
      ["json-ld", undefined],
      ["json-ld", undefined],
      ["json", "config"],
      ["next-data", "__NEXT_DATA__"],
      ["assignment", "__INITIAL_STATE__"],
      ["assignment", "APP_STATE"],
      ["apollo", "__APOLLO_STATE__"],
      ["inertia", "app"],
      ["astro", "Counter"],
    ]);
  });
});

const analyticsPage = `<!doctype html><html><head>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-TEST', { send_page_view: false });
  gtag("event", "view_item", { currency: "USD", value: 19.99, items: [{ item_id: "W-1", item_name: "Widget" }] });
</script>
<script>
  (function (w, d, s, l, i) {
    w[l] = w[l] || [];
    w[l].push({ "gtm.start": new Date().getTime(), event: "gtm.js" });
  })(window, document, "script", "dataLayer", "GTM-TEST");
</script>
<script>
  dataLayer.push({ ecommerce: null });
  window.dataLayer.push({
    event: "view_item",
    ecommerce: { currency: "USD", value: 19.99, items: [{ item_id: "W-1", item_name: "Widget", price: 19.99 }] },
    eventCallback: function () {},
  });
  window["dataLayer"].push({ event: "page_meta", pageType: "product", user: currentUser });
  dataLayer.push(currentUser);
</script>
<script>jQuery.extend(Drupal.settings, { basePath: "/", pathPrefix: "", ajaxPageState: { theme: "bartik" } });</script>
<script>Object.assign(window.__APP_CONFIG__, { locale: "en" }); Object.assign(target, { x: 1 }); $.extend(true, Drupal.settings, { extra: 1 });</script>
<script>self.__next_f = self.__next_f || []; self.__next_f.push([1, "0:[\\"$\\",\\"div\\",null,{}]\\n"]);</script>
<script>require(["app/main"], function (main) { main.start({ debug: false }); });</script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Widget"}</script>
<script>window.__INITIAL_STATE__ = { product: { id: 1 } };</script>
</head><body></body></html>`;

describe("call kind", () => {
  const calls = fixtureFetch({
    "https://site.test/analytics": html(analyticsPage),
    "https://site.test/tracking.js": text(
      'dataLayer.push({ event: "purchase", ecommerce: { transaction_id: "T1" } });',
      "application/javascript",
    ),
  });
  const callRun = (
    selector: Omit<Extract<ScraperDefinition["source"], { type: "embedded-json" }>, "type" | "url">,
    extract: ScraperDefinition["extract"] = {},
    url = "https://site.test/analytics",
  ) =>
    run(
      {
        name: "calls",
        source: { type: "embedded-json", url, ...selector },
        extract,
        example: null,
      },
      { fetch: calls.fetch },
    );

  test("automatic discovery reads only allowlisted callees, after every other kind", () => {
    const candidates = discoverEmbeddedData(analyticsPage);
    expect(candidates.map((candidate) => [candidate.kind, candidate.name])).toEqual([
      ["json-ld", undefined],
      ["assignment", "__INITIAL_STATE__"],
      ["call", "gtag"],
      ["call", "gtag"],
      ["call", "dataLayer.push"],
      ["call", "dataLayer.push"],
      ["call", "dataLayer.push"],
      ["call", "jQuery.extend"],
      ["call", "Object.assign"],
      ["call", "$.extend"],
    ]);
    // `gtag('js', new Date())` and `dataLayer.push(arguments)` carry no structured data;
    // `w[l].push(...)` has no static callee; `require`, `main.start`, `__next_f.push`,
    // and `Object.assign(target, ...)` are not allowlisted.
    expect(candidates.filter((candidate) => candidate.kind === "call").map((c) => c.value)).toEqual(
      [
        ["config", "G-TEST", { send_page_view: false }],
        [
          "event",
          "view_item",
          {
            currency: "USD",
            value: 19.99,
            items: [{ item_id: "W-1", item_name: "Widget" }],
          },
        ],
        { ecommerce: null },
        {
          event: "view_item",
          ecommerce: {
            currency: "USD",
            value: 19.99,
            items: [{ item_id: "W-1", item_name: "Widget", price: 19.99 }],
          },
        },
        { event: "page_meta", pageType: "product" },
        [null, { basePath: "/", pathPrefix: "", ajaxPageState: { theme: "bartik" } }],
        [null, { locale: "en" }],
        [true, null, { extra: 1 }],
      ],
    );
  });

  test("adding the call kind does not change the first candidate", async () => {
    expect(await callRun({})).toEqual({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "Widget",
    });
    const only = fixtureFetch({
      "https://site.test/gtm": html(
        `<script>dataLayer.push({event:"x"});</script><script>window.__STATE__ = {a: 1};</script>`,
      ),
    });
    expect(
      await run(
        {
          name: "first",
          source: { type: "embedded-json", url: "https://site.test/gtm" },
          extract: {},
          example: null,
        },
        { fetch: only.fetch },
      ),
    ).toEqual({ a: 1 });
  });

  test("callee with all + match collects dataLayer events", async () => {
    expect(
      await callRun(
        { callee: "dataLayer.push", match: "event = 'view_item'", all: true },
        { jsonata: "$.ecommerce.items.item_id" },
      ),
    ).toEqual("W-1");
    expect(await callRun({ callee: "dataLayer.push", all: true }, { jsonata: "$.event" })).toEqual([
      "view_item",
      "page_meta",
    ]);
    expect(
      await callRun(
        { callee: "dataLayer.push", match: "event = 'view_item'" },
        { path: "/ecommerce/items/0/price" },
      ),
    ).toBe(19.99);
  });

  test("callee forms are equivalent and explicit callees read primitive arguments", async () => {
    for (const callee of [
      "dataLayer.push",
      "window.dataLayer.push",
      'window["dataLayer"].push',
      "self.dataLayer.push",
    ]) {
      expect(await callRun({ callee, match: "event = 'page_meta'" }, { jsonata: "pageType" })).toBe(
        "product",
      );
    }
    // Explicit callees keep calls without structured arguments; non-literal arguments are null.
    expect(
      await callRun({ callee: "gtag", all: true }, { jsonata: "$map($, function($c) { $c[0] })" }),
    ).toEqual(["js", "config", "event"]);
    expect(await callRun({ callee: "gtag" })).toEqual(["js", null]);
    // A call whose only arguments are non-literal is skipped.
    expect(await callRun({ callee: "main.start" })).toEqual({ debug: false });
  });

  test("gtag events, Drupal 7 settings, and kind + callee lists", async () => {
    expect(
      await callRun(
        { kind: "call", callee: ["gtag"], match: "$[1] = 'view_item'" },
        { path: "/2/items/0/item_name" },
      ),
    ).toBe("Widget");
    expect(
      await callRun(
        { callee: ["jQuery.extend", "$.extend"], all: true },
        { jsonata: "$map($, function($c) { $c[-1] })" },
      ),
    ).toEqual([
      { basePath: "/", pathPrefix: "", ajaxPageState: { theme: "bartik" } },
      { extra: 1 },
    ]);
    expect(await callRun({ kind: "call", all: true }, { jsonata: "$count($)" })).toBe(8);
  });

  test("__next_f.push is only read when named explicitly", async () => {
    const discovered = discoverEmbeddedData(analyticsPage, { kinds: ["call"] });
    expect(discovered.some((candidate) => candidate.name?.includes("__next_f"))).toBe(false);
    expect(await callRun({ callee: "self.__next_f.push" })).toEqual([1, '0:["$","div",null,{}]\n']);
  });

  test("JavaScript responses", async () => {
    expect(
      await callRun(
        { callee: "dataLayer.push" },
        { path: "/ecommerce/transaction_id" },
        "https://site.test/tracking.js",
      ),
    ).toBe("T1");
  });

  test("validation of callee", () => {
    const definition = (source: Record<string, unknown>) => ({
      name: "d",
      source: { type: "embedded-json", url: "https://x.test/", ...source },
      extract: {},
      example: null,
    });
    expect(validateDefinition(definition({ callee: "dataLayer.push" }))).toEqual([]);
    expect(validateDefinition(definition({ kind: ["call", "json-ld"], callee: ["gtag"] }))).toEqual(
      [],
    );
    expect(validateDefinition(definition({ callee: 1 })).map((issue) => issue.pointer)).toEqual([
      "/source/callee",
    ]);
    expect(validateDefinition(definition({ callee: [] })).map((issue) => issue.pointer)).toEqual([
      "/source/callee",
    ]);
    expect(
      validateDefinition(definition({ kind: "assignment", callee: "gtag" })).map(
        (issue) => issue.message,
      ),
    ).toEqual(['"callee" applies to the "call" kind; add "call" to "kind"']);
    expect(
      validateDefinition({
        name: "d",
        source: { type: "html", url: "https://x.test/" },
        extract: { from: { embedded: { callee: "" } } },
        example: null,
      }).map((issue) => issue.pointer),
    ).toEqual(["/extract/from/embedded/callee"]);
  });

  test("inspect() proposes the GA4 ecommerce data", async () => {
    const report = await inspect("https://site.test/analytics", { fetch: calls.fetch });
    expect(report.embedded).toContainEqual(
      expect.objectContaining({
        kind: "call",
        name: "dataLayer.push",
        selector: { callee: "dataLayer.push" },
      }),
    );
    const ecommerce = report.suggestions.find(
      (suggestion) => suggestion.title === "Analytics ecommerce data (dataLayer.push view_item)",
    );
    expect(ecommerce?.definition).toMatchObject({
      name: "site-test-data-layer-push-ecommerce",
      source: { callee: "dataLayer.push", match: 'event = "view_item"' },
      extract: { path: "/ecommerce" },
      example: { currency: "USD", items: [{ item_id: "W-1" }] },
    });
    const gtag = report.suggestions.find(
      (suggestion) => suggestion.title === "Analytics ecommerce data (gtag view_item)",
    );
    expect(gtag?.definition).toMatchObject({
      source: { callee: "gtag" },
      extract: { path: "/2" },
      example: { items: [{ item_id: "W-1" }] },
    });
    const pushes = report.suggestions.find(
      (suggestion) => suggestion.title === "Script call arguments (dataLayer.push)",
    );
    expect(pushes?.definition.source).toMatchObject({ callee: "dataLayer.push", all: true });
  });
});
