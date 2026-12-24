import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { parse } from "yaml";
import { run, type ScraperDefinition, validateDefinition } from "../src/index.ts";
import { parseDefinition } from "../src/yaml/index.ts";
import { fixtureFetch, html, json, nextFlightHtml, text } from "./helpers.ts";

const docs = [
  "../../../docs/definitions.md",
  "../../../docs/examples.md",
  "../../../docs/requests.md",
  "../../../docs/inspect.md",
  "../../../docs/reports.md",
  "../../../docs/testing.md",
  "../../../docs/health-checks.md",
  "../../../docs/cli.md",
  "../README.md",
  "../../../README.md",
].map((path) => ({
  file: path.split("/").at(-1)!,
  text: readFileSync(new URL(path, import.meta.url), "utf8"),
}));

/** Every ```json block in the docs that is a complete definition. */
const definitions = docs.flatMap(({ file, text }) =>
  [...text.matchAll(/```json\n([\s\S]*?)```/g)]
    // Fragments such as `"request": { ... }` illustrate one property; whole objects must parse.
    .filter((match) => match[1]!.trimStart().startsWith("{"))
    .map((match) => JSON.parse(match[1]!) as Record<string, unknown>)
    .filter((block) => "name" in block && "source" in block && "extract" in block)
    .map((definition) => ({ file, name: definition.name as string, definition })),
);

/** Every ```yaml block in the docs that is a complete definition (fragments are skipped). */
const yamlDefinitions = docs.flatMap(({ file, text }) =>
  [...text.matchAll(/```yaml\n([\s\S]*?)```/g)]
    .map((match) => ({ file, text: match[1]!, data: parse(match[1]!) as unknown }))
    .filter(
      ({ data }) =>
        typeof data === "object" &&
        data !== null &&
        "name" in data &&
        "source" in data &&
        "extract" in data,
    )
    .map(({ file, text, data }) => ({ file, name: (data as { name: string }).name, text })),
);

const byName = (name: string) =>
  (definitions.find((entry) => entry.name === name)?.definition as unknown as ScraperDefinition) ??
  parseDefinition(yamlDefinitions.find((entry) => entry.name === name)!.text);

describe("documentation examples", () => {
  test("contain definitions", () => {
    expect(definitions.length).toBeGreaterThanOrEqual(32);
  });

  test.each(definitions)("$file: $name is valid", ({ definition }) => {
    expect(validateDefinition(definition)).toEqual([]);
  });

  test("contain YAML definitions", () => {
    expect(yamlDefinitions.length).toBeGreaterThanOrEqual(2);
  });

  test.each(yamlDefinitions)("$file: $name (YAML) is valid", ({ text }) => {
    expect(() => parseDefinition(text, { format: "yaml" })).not.toThrow();
  });

  test("the YAML top-level example equals its JSON version", () => {
    const yaml = yamlDefinitions.find((entry) => entry.file === "definitions.md")!;
    const json = definitions.find((entry) => entry.name === yaml.name)!.definition;
    const { $schema, ...rest } = json;
    expect($schema).toBeTypeOf("string");
    expect(parseDefinition(yaml.text)).toEqual(rest);
  });

  test("job-board (YAML) sorts open positions and builds locations", async () => {
    const position = (title: string, status: string, postedAt: string, extra = {}) => ({
      title,
      status,
      postedAt,
      location: { city: "Berlin", country: "DE" },
      ...extra,
    });
    const { fetch } = fixtureFetch({
      "https://jobs.example/api/teams/platform/positions": json({
        positions: [
          position("Site Reliability Engineer", "open", "2024-04-18", {
            location: { city: "Lisbon", country: "PT" },
          }),
          position("Closed Role", "closed", "2024-05-10"),
          position("Staff Engineer", "open", "2024-05-02", { remote: true }),
        ],
      }),
    });
    const definition = byName("job-board");
    expect(await run(definition, { fetch, inputs: definition.exampleInputs })).toEqual(
      definition.example,
    );
  });

  test("spec-table folds table rows into an object", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.example/p/1/specs": html(
        "<table class=specs><tr><th>Property</th><th>Value</th></tr><tr><td>Weight</td><td>1 kg</td></tr><tr><td>Color</td><td>Red</td></tr></table>",
      ),
    });
    expect(await run(byName("spec-table"), { fetch })).toEqual({ Weight: "1 kg", Color: "Red" });
  });

  test("repo-issues paginates on the Link header", async () => {
    const first = "https://api.example/repos/acme/widgets/issues?per_page=50";
    const { fetch, calls } = fixtureFetch({
      [first]: json([{ number: 42, title: "Crash on start" }], {
        headers: {
          link: `<${first}&page=2>; rel="next", <${first}&page=2>; rel="last"`,
        },
      }),
      [`${first}&page=2`]: json([{ number: 41, title: "Typo" }], {
        headers: { link: `<${first}&page=1>; rel="prev first"` },
      }),
    });
    expect(await run(byName("repo-issues"), { fetch })).toEqual([
      { number: 42, title: "Crash on start" },
      { number: 41, title: "Typo" },
    ]);
    expect(calls).toHaveLength(2);
  });

  test("product-detail prefers JSON-LD and falls back to HTML", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.example/w": html(`<html><head>
        <meta property="og:image" content="/og.jpg">
        <script type="application/ld+json">{"@type":["Product"],"name":"Widget","offers":{"price":"19.99","priceCurrency":"EUR","availability":"https://schema.org/InStock"}}</script>
        </head><body><h1>Widget (HTML)</h1></body></html>`),
      "https://shop.example/plain": html(
        `<h1>Gadget</h1><span class="price">$5.00</span><main><img src="/g.png"></main><button class="add-to-cart">Add</button>`,
      ),
    });
    const definition = byName("product-detail");
    expect(await run(definition, { inputs: { url: "https://shop.example/w" }, fetch })).toEqual({
      name: "Widget",
      price: 19.99,
      currency: "EUR",
      image: "https://shop.example/og.jpg",
      inStock: true,
    });
    expect(await run(definition, { inputs: { url: "https://shop.example/plain" }, fetch })).toEqual(
      {
        name: "Gadget",
        price: 5,
        currency: "USD",
        image: "https://shop.example/g.png",
        inStock: true,
      },
    );
  });

  test("xpath-listing mixes XPath and CSS", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.example/catalog": html(`<h1> Catalog </h1><ul>
        <li class="product"><h2>Widget</h2><a href="/p/widget">view</a><span class="price">$5</span><b class="badge">Sale!</b></li>
        <li class="product featured"><h2>Gadget</h2><a href="/p/gadget">view</a><span class="price">$7</span></li></ul>`),
    });
    expect(await run(byName("xpath-listing"), { fetch })).toEqual({
      heading: "Catalog",
      count: 2,
      products: [
        { name: "Widget", url: "https://shop.example/p/widget", price: 5, onSale: true },
        { name: "Gadget", url: "https://shop.example/p/gadget", price: 7, onSale: false },
      ],
    });
  });

  test("partner-orders sends definition-level and source headers", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://partner.example/v1/accounts/acme/orders": json({
        orders: [{ id: "o-1", total: 42 }],
      }),
      "https://partner.example/v1/accounts/acme": json({ currency: "EUR" }),
    });
    const definition = byName("partner-orders");
    expect(await run(definition, { fetch, inputs: definition.exampleInputs })).toEqual(
      definition.example,
    );
    for (const call of calls) {
      expect(call.headers.get("x-api-key")).toBe("test-key");
      expect(call.headers.get("user-agent")).toMatch(/^acme-sync/);
    }
    expect(calls[0]!.headers.get("accept")).toBe("application/vnd.partner.v1+json");
    expect(calls[0]!.init?.cache).toBe("no-store");
    expect(calls[1]!.headers.get("accept")).toMatch(/^application\/json/);
  });

  test("sitemap-products crawls robots.txt → sitemaps → product pages", async () => {
    const product = (name: string, price: string) =>
      html(
        `<script type="application/ld+json">{"@type":"Product","name":"${name}","offers":{"price":"${price}"}}</script>`,
      );
    const { fetch } = fixtureFetch({
      "https://shop.example/robots.txt": text(
        "Sitemap: https://shop.example/sitemap.xml\n",
        "text/plain",
      ),
      "https://shop.example/sitemap.xml": text(
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://shop.example/products/a</loc></url><url><loc>https://shop.example/about</loc></url><url><loc>https://shop.example/products/b</loc></url></urlset>`,
        "application/xml",
      ),
      "https://shop.example/products/a": product("A", "1.50"),
      "https://shop.example/products/b": product("B", "2"),
    });
    const definition = { ...byName("sitemap-products"), limits: { delay: 0 } };
    expect(await run(definition, { fetch, inputs: { site: "https://shop.example" } })).toEqual([
      { name: "A", price: 1.5 },
      { name: "B", price: 2 },
    ]);
  });

  test("store-locations validates its result against its output schema", async () => {
    const definition = byName("store-locations");
    const { fetch } = fixtureFetch({
      "https://api.shop.example/stores": json({
        stores: [
          { id: "s-1", address: { city: "Lyon" }, open: true },
          { id: "s-2", address: {} },
        ],
      }),
    });
    expect(await run(definition, { fetch })).toEqual([
      { id: "s-1", city: "Lyon", openNow: true },
      { id: "s-2", city: null, openNow: false },
    ]);

    const broken = fixtureFetch({
      "https://api.shop.example/stores": json({ stores: [{ id: 7, address: { city: "Lyon" } }] }),
    });
    await expect(run(definition, { fetch: broken.fetch })).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
      origin: "definition",
      issues: [
        expect.objectContaining({ instancePath: "/0/id", keyword: "type", path: [0, "id"] }),
      ],
    });
    expect(await run(definition, { fetch: broken.fetch, validateOutput: false })).toEqual([
      { id: 7, city: "Lyon", openNow: false },
    ]);
  });

  test("price-list parses semicolon CSV with decimal commas", async () => {
    const { fetch } = fixtureFetch({
      "https://supplier.example/prices.csv": text(
        "sku;price;updated\nA-1;12,50;01.05.2024\n;0;\n",
        "text/csv",
      ),
    });
    expect(await run(byName("price-list"), { fetch })).toEqual(byName("price-list").example);
  });

  test("chat-completion-stream posts a JSON body and joins streamed deltas", async () => {
    const chunk = (content: string) =>
      `data: ${JSON.stringify({ model: "small-model", choices: [{ delta: { content } }] })}\n\n`;
    const { fetch, calls } = fixtureFetch({
      "https://llm.example/v1/chat/completions": text(
        `${chunk("Hello!")}${chunk(" How can")}${chunk(" I help?")}data: [DONE]\n\n`,
        "text/event-stream",
      ),
    });
    const definition = byName("chat-completion-stream");
    expect(await run(definition, { fetch, inputs: { prompt: "Hi", apiKey: "k" } })).toEqual(
      definition.example,
    );
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer k");
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ model: "small-model", stream: true });
  });

  test("meetup-calendar reads a webcal feed", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Meetups//EN",
      "BEGIN:VEVENT",
      "UID:m-42",
      "DTSTART;TZID=Europe/Paris:20240612T183000",
      "DTEND;TZID=Europe/Paris:20240612T210000",
      "SUMMARY:TypeScript Paris #42",
      "LOCATION:Station F\\, Paris",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:m-43",
      "DTSTART;TZID=Europe/Paris:20240710T183000",
      "SUMMARY:Cancelled meetup",
      "STATUS:CANCELLED",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:break",
      "DTSTART;VALUE=DATE:20240801",
      "DTEND;VALUE=DATE:20240901",
      "SUMMARY:Summer break",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    const { fetch } = fixtureFetch({
      "https://meetups.example/calendar.ics": text(ics, "text/calendar"),
    });
    expect(await run(byName("meetup-calendar"), { fetch })).toEqual(
      byName("meetup-calendar").example,
    );
  });

  test("structured-markup reads microformats, RDFa and Open Graph objects", async () => {
    const { fetch } = fixtureFetch({
      "https://blog.example/about": html(`<html><head>
        <meta property="og:image" content="/a.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:alt" content="Jane">
        <meta property="article:tag" content="news"><meta property="article:tag" content="tech"></head><body>
        <div class="h-card"><a class="p-name u-url" href="/jane">Jane Doe</a></div>
        <div vocab="https://schema.org/" typeof="Person"><span property="name">Jane Doe</span></div></body></html>`),
    });
    expect(await run(byName("structured-markup"), { fetch })).toEqual(
      byName("structured-markup").example,
    );
  });

  test("framework examples: SvelteKit, Gatsby, Shopify, Angular", async () => {
    const { fetch } = fixtureFetch({
      "https://svelte.example/blog/hello": html(
        `<script>{ __sveltekit_x = {}; const data = [{type:"data",data:{site:"Demo"}},{type:"data",data:{post:{title:"Hello",tags:["a","b"]}}}]; }</script>`,
      ),
      "https://svelte.example/blog/hello/__data.json": text(
        '{"type":"data","nodes":[{"type":"data","data":[{"site":1},"Demo"],"uses":{}},{"type":"data","data":[{"post":1},{"title":2,"tags":3},"Hello",[4,5],"a","b"],"uses":{}}]}',
        "application/json",
      ),
      "https://gatsby.example/blog/hello/": html(
        `<script>window.pagePath="/blog/hello/";</script>`,
      ),
      "https://gatsby.example/page-data/blog/hello/page-data.json": json({
        result: { data: { markdownRemark: { frontmatter: { title: "Hello" }, html: "<p>…</p>" } } },
      }),
      "https://shop.example/products/tee": html(
        `<script>window.ShopifyAnalytics.meta.currency = 'EUR'; var meta = {"product":{"id":7,"vendor":"Acme","variants":[{"sku":"T-1","price":1999}]}};</script>`,
      ),
      "https://ng.example/products": html(
        `<script id="ng-state" type="application/json">{"1234":{"b":[{"id":1,"name":"Widget"}],"s":200}}</script>`,
      ),
    });
    for (const name of [
      "sveltekit-post",
      "sveltekit-data",
      "gatsby-post",
      "shopify-page",
      "angular-state",
    ]) {
      expect(await run(byName(name), { fetch })).toEqual(byName(name).example);
    }
  });

  test("analytics data layer example", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.example/p/widget": html(
        `<script>window.dataLayer = window.dataLayer || []; dataLayer.push({ ecommerce: null });
dataLayer.push({ event: "view_item", ecommerce: { currency: "USD", value: 19.99, items: [{ item_id: "W-1", item_name: "Widget", price: 19.99 }] } });</script>`,
      ),
    });
    expect(await run(byName("ga4-view-item"), { fetch })).toEqual(byName("ga4-view-item").example);
  });

  test("server-rendered UI examples: Livewire, Turbo, LiveView, Stimulus", async () => {
    const snapshot = {
      data: {
        search: "laravel",
        posts: [
          [
            [{ id: 1, title: "Hello Livewire", body: "…" }, { s: "arr" }],
            [{ id: 2, title: "Synthesizers", body: "…" }, { s: "arr" }],
          ],
          { class: "Illuminate\\Support\\Collection", s: "clctn" },
        ],
        author: [null, { class: "App\\Models\\User", key: 42, s: "mdl" }],
      },
      memo: { id: "x7Yb2kLmQp9RtVw3ZaCd", name: "posts.index", path: "posts", method: "GET" },
      checksum: "4f1c",
    };
    const attribute = JSON.stringify(snapshot).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const streams = `<turbo-stream action="append" target="messages"><template><div id="message_42" class="message"><span class="author">Ann</span><p class="body">Hello &amp; welcome</p></div></template></turbo-stream>
      <turbo-stream action="append" target="messages"><template><div id="message_43" class="message"><span class="author">Bo</span><p class="body">Hi!</p></div></template></turbo-stream>
      <turbo-stream action="replace" target="message_counter"><template><span id="message_counter">43</span></template></turbo-stream>`;
    const { fetch, calls } = fixtureFetch({
      "https://blog.example/posts": html(
        `<div wire:snapshot="${attribute}" wire:effects="[]" wire:id="x7Yb2kLmQp9RtVw3ZaCd"></div>`,
      ),
      "https://chat.example/rooms/1/messages": text(streams, "text/vnd.turbo-stream.html"),
      "https://blog.example/posts/1": html(
        `<turbo-frame id="post_1"><h1>Hello Turbo</h1></turbo-frame><turbo-frame id="comments" src="/posts/1/comments" loading="lazy">Loading…</turbo-frame>`,
      ),
      "https://blog.example/posts/1/comments": html(
        `<turbo-frame id="comments"><div class="comment"><p class="author">Ann</p><p class="body">Great post</p></div><div class="comment"><p class="author">Bo</p><p class="body">Thanks!</p></div></turbo-frame>`,
      ),
      "https://shop.example/products": html(
        `<div id="phx-F1" data-phx-main data-phx-session="SFMyNTY.x.y" data-phx-static="SFMyNTY.z"><div id="products" phx-update="stream">
          <div id="products-1"><h2>Widget</h2><span class="price">$5.00</span></div>
          <div id="products-2"><h2>Gadget</h2><span class="price">$7.50</span></div></div></div>`,
      ),
      "https://shop.example/p/1/history": html(
        `<div data-controller="price-chart tooltip" data-price-chart-series-value="[{&quot;date&quot;:&quot;2024-05-01&quot;,&quot;price&quot;:19.99},{&quot;date&quot;:&quot;2024-06-01&quot;,&quot;price&quot;:17.5}]" data-price-chart-currency-value="EUR" data-price-chart-live-value="true"></div>`,
      ),
    });
    for (const name of [
      "livewire-posts",
      "turbo-stream-messages",
      "post-with-comments",
      "liveview-products",
      "stimulus-price-history",
    ]) {
      expect(await run(byName(name), { fetch })).toEqual(byName(name).example);
    }
    const actions = byName("turbo-stream-actions");
    expect((await run(actions, { fetch })) as unknown[]).toContainEqual(
      (actions.example as unknown[])[0],
    );
    expect(calls.find((call) => call.url.endsWith("/comments"))!.headers.get("turbo-frame")).toBe(
      "comments",
    );
  });

  test("shop-product maps page URLs onto its API", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://shop.example/api/de/products/trail-runner": json({
        name: "Trail Runner 3",
        price: 129,
      }),
      "https://shop.example/api/en/products/trail-runner": json({
        name: "Trail Runner 3",
        price: 129,
      }),
    });
    const definition = byName("shop-product");
    expect(
      await run(definition, { url: "https://shop.example/de/products/trail-runner?ref=ad", fetch }),
    ).toEqual(definition.example);
    await run(definition, { url: "https://shop.example/products/trail-runner", fetch });
    expect(calls.map((call) => call.url)).toEqual([
      "https://shop.example/api/de/products/trail-runner",
      "https://shop.example/api/en/products/trail-runner",
    ]);
    await expect(
      run(definition, { url: "https://elsewhere.example/x", fetch }),
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
  test("cms-articles denormalizes JSON:API pages", async () => {
    const vnd = { headers: { "content-type": "application/vnd.api+json" } };
    const person = (id: string, name: string) => ({ type: "people", id, attributes: { name } });
    const { fetch, calls } = fixtureFetch({
      "https://cms.example/jsonapi/articles?include=author,comments.author&page[size]=2": json(
        {
          links: { next: { href: "https://cms.example/jsonapi/articles?page[offset]=2" } },
          data: [
            {
              type: "articles",
              id: "1",
              attributes: { title: "JSON:API paints my bikeshed!" },
              relationships: {
                author: { data: { type: "people", id: "9" } },
                comments: { data: [{ type: "comments", id: "5" }] },
              },
            },
          ],
          included: [
            person("9", "Dan Gebhardt"),
            person("2", "Ada"),
            {
              type: "comments",
              id: "5",
              attributes: { body: "First!" },
              relationships: { author: { data: { type: "people", id: "2" } } },
            },
          ],
        },
        vnd,
      ),
      "https://cms.example/jsonapi/articles?page[offset]=2": json(
        { links: { next: null }, data: [] },
        vnd,
      ),
    });
    const definition = byName("cms-articles");
    expect(await run(definition, { fetch })).toEqual(definition.example);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers.get("accept")).toBe("application/vnd.api+json");
  });

  test("fediverse-posts walks an ActivityStreams outbox", async () => {
    const as2 = (value: object) =>
      json(
        { "@context": "https://www.w3.org/ns/activitystreams", ...value },
        { headers: { "content-type": "application/activity+json" } },
      );
    const base = "https://social.example/users/lena";
    const { fetch } = fixtureFetch({
      [base]: as2({ id: base, type: "Person", outbox: `${base}/outbox` }),
      [`${base}/outbox`]: as2({ type: "OrderedCollection", first: `${base}/outbox?page=true` }),
      [`${base}/outbox?page=true`]: as2({
        type: "OrderedCollectionPage",
        next: `${base}/outbox?max_id=104&page=true`,
        orderedItems: [
          {
            type: "Create",
            published: "2024-05-12T05:40:00Z",
            object: {
              type: "Note",
              url: "https://social.example/@lena/105",
              content: "<p>Sunrise over the bay <a href='/tags/timelapse'>#timelapse</a></p>",
            },
          },
          { type: "Announce", object: "https://photos.example/users/omar/statuses/88" },
        ],
      }),
      [`${base}/outbox?max_id=104&page=true`]: as2({
        type: "OrderedCollectionPage",
        orderedItems: [],
      }),
    });
    const definition = byName("fediverse-posts");
    expect(await run(definition, { fetch, inputs: definition.exampleInputs })).toEqual(
      definition.example,
    );
  });

  test("bookshop follows Hydra views, prefixed or not", async () => {
    const { fetch } = fixtureFetch({
      "https://bookshop.example/books?order[title]=asc": json({
        "@context": "/contexts/Book",
        "@type": "hydra:Collection",
        "hydra:member": [{ "@id": "/books/1", title: "Dune", author: "Frank Herbert" }],
        "hydra:view": {
          "@id": "/books?page=1",
          "hydra:next": "/books?order%5Btitle%5D=asc&page=2",
        },
      }),
      "https://bookshop.example/books?order%5Btitle%5D=asc&page=2": json({
        "@context": "/contexts/Book",
        "@type": "Collection",
        member: [],
        view: { "@id": "/books?page=2" },
      }),
    });
    const definition = byName("bookshop");
    expect(await run(definition, { fetch })).toEqual(definition.example);
  });

  test("product-from-query-cache and trpc-latest-posts read TanStack Query caches", async () => {
    const query = (queryKey: unknown[], data: unknown, status = "success") => ({
      queryKey,
      queryHash: JSON.stringify(queryKey),
      state: { data, dataUpdatedAt: data === undefined ? 0 : 1_718_000_000_000, status },
    });
    const nextData = {
      props: {
        pageProps: {
          dehydratedState: {
            mutations: [],
            queries: [
              query(["session"], { user: null }),
              query(["product", "123"], { id: "123", name: "Widget", price: 19.99 }),
              query(["reviews", { id: "123" }], undefined, "pending"),
            ],
          },
        },
      },
      page: "/products/[id]",
    };
    const posts = {
      json: {
        items: [
          { id: 2, title: "Second post", createdAt: "2024-06-11T09:00:00.000Z" },
          { id: 1, title: "Hello", createdAt: "2024-06-10T09:00:00.000Z" },
        ],
        nextCursor: null,
      },
      meta: { values: { "items.0.createdAt": ["Date"], "items.1.createdAt": ["Date"] }, v: 1 },
    };
    const boundary = {
      state: {
        mutations: [],
        queries: [
          query([["post", "list"], { input: { limit: 2 }, type: "query" }], posts),
          query([["user", "me"], { type: "query" }], undefined, "error"),
        ],
      },
      children: "Posts",
    };
    const { fetch } = fixtureFetch({
      "https://shop.example/products/123": html(
        `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script>`,
      ),
      "https://blog.example/": html(
        nextFlightHtml(
          [
            '1:I[100,["1","static/chunks/app/page.js"],"HydrationBoundary"]\n',
            `0:["$","main",null,{"children":["$","$L1",null,${JSON.stringify(boundary)}]}]\n`,
          ].join(""),
        ),
      ),
    });
    for (const name of ["product-from-query-cache", "trpc-latest-posts"]) {
      const definition = byName(name);
      expect(await run(definition, { fetch })).toEqual(definition.example);
    }
  });

  test("docs-for-llms and app-icons read discovery documents", async () => {
    const { fetch } = fixtureFetch({
      "https://docs.example/llms.txt": text(
        "# Example Docs\n\n> Docs.\n\n## Getting started\n\n- [Quick start](/start.md): Five minutes\n\n## API\n\n- [REST API](https://docs.example/api/rest.md)\n\n## Optional\n\n- [Changelog](/changelog.md)\n",
        "text/markdown",
      ),
      "https://weather.example/forecast/berlin": html(
        `<link rel="manifest" href="/static/app.webmanifest">`,
      ),
      "https://weather.example/static/app.webmanifest": text(
        JSON.stringify({
          name: "Weather Example",
          start_url: "../?source=pwa",
          icons: [{ src: "icons/icon-192.png", sizes: "192x192" }],
        }),
        "application/manifest+json",
      ),
    });
    for (const name of ["docs-for-llms", "app-icons"]) {
      const definition = byName(name);
      expect(await run(definition, { fetch, inputs: definition.exampleInputs })).toEqual(
        definition.example,
      );
    }
  });
});
