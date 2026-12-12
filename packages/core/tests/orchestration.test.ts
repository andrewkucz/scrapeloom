// Definitions use JSON Schema-style `if`/`then`/`else`; `then` is data, never a function.
// oxlint-disable unicorn/no-thenable

import { describe, expect, test } from "vite-plus/test";
import { defineScraper, run, runWithReport } from "../src/index.ts";
import { fixtureFetch, html, json, failure } from "./helpers.ts";

const listPage = (page: number, next?: string) =>
  html(
    `<ul>${[1, 2].map((i) => `<li><a href="/item/${page}-${i}">Item ${page}-${i}</a></li>`).join("")}</ul>${next ? `<a rel="next" href="${next}">Next</a>` : ""}`,
  );

describe("follow", () => {
  test("follows extracted links (relative URLs resolved) with bounded concurrency", async () => {
    let active = 0;
    let peak = 0;
    const detail = (id: string) => async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return html(`<h1>Detail ${id}</h1><span class="stock">In stock</span>`);
    };
    const { fetch, calls } = fixtureFetch({
      "https://shop.test/list": listPage(1),
      "https://shop.test/item/1-1": detail("1-1"),
      "https://shop.test/item/1-2": detail("1-2"),
    });
    const result = await run(
      {
        name: "follow",
        source: { type: "html", url: "https://shop.test/list" },
        extract: {
          css: "li",
          all: true,
          fields: {
            name: { css: "a" },
            detail: {
              follow: { type: "html", url: { css: "a", attr: "href" } },
              fields: { heading: { css: "h1" }, stock: { css: ".stock" } },
            },
          },
        },
        limits: { concurrency: 1 },
        example: [],
      },
      { fetch },
    );
    expect(result).toEqual([
      { name: "Item 1-1", detail: { heading: "Detail 1-1", stock: "In stock" } },
      { name: "Item 1-2", detail: { heading: "Detail 1-2", stock: "In stock" } },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      "https://shop.test/list",
      "https://shop.test/item/1-1",
      "https://shop.test/item/1-2",
    ]);
    expect(peak).toBe(1);
  });

  test("follows a list of URLs at once and dependent API requests via URI templates", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.test/list": listPage(1),
      "https://shop.test/item/1-1": html("<h1>A</h1>"),
      "https://shop.test/item/1-2": html("<h1>B</h1>"),
      "https://api.shop.test/reviews?sku=1-1&limit=2": json({ reviews: [{ stars: 5 }] }),
    });
    const result = await run(
      {
        name: "dependent",
        inputs: { type: "object", properties: { limit: { type: "integer", default: 2 } } },
        source: { type: "html", url: "https://shop.test/list" },
        extract: {
          fields: {
            headings: {
              follow: { type: "html", url: { css: "li a", attr: "href", all: true } },
              extract: { css: "h1" },
            },
            reviews: {
              let: { sku: { css: "li a", attr: "href", transform: { regex: "/item/(.+)$" } } },
              follow: {
                type: "json",
                url: "https://api.shop.test/reviews{?sku,limit}",
                variables: { sku: { from: { var: "sku" } } },
              },
              extract: { jsonata: "reviews.stars" },
            },
          },
        },
        example: {},
      },
      { fetch },
    );
    expect(result).toEqual({ headings: ["A", "B"], reviews: 5 });
  });

  test("enforces maxDepth", async () => {
    const { fetch } = fixtureFetch({ "https://loop.test/*": html('<a href="/again">again</a>') });
    const error = await failure(
      run(
        {
          name: "deep",
          source: { type: "html", url: "https://loop.test/start" },
          extract: { $ref: "#/fragments/hop" },
          fragments: {
            hop: {
              follow: { type: "html", url: { css: "a", attr: "href" } },
              extract: { $ref: "#/fragments/hop" },
            },
          },
          limits: { maxDepth: 3 },
          example: null,
        },
        { fetch },
      ),
    );
    expect(error.code).toBe("LIMIT_EXCEEDED");
  });

  test("enforces maxRequests", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.test/list": listPage(1),
      "https://shop.test/item/*": html("<h1>x</h1>"),
    });
    const error = await failure(
      run(
        {
          name: "limit",
          source: { type: "html", url: "https://shop.test/list" },
          extract: {
            follow: { type: "html", url: { css: "a", attr: "href", all: true } },
            extract: { css: "h1" },
          },
          limits: { maxRequests: 2 },
          example: [],
        },
        { fetch },
      ),
    );
    expect(error.code).toBe("REQUEST_LIMIT_EXCEEDED");
  });
});

describe("named sources", () => {
  test("are fetched lazily, once, and only when referenced", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://api.test/product/9": json({ name: "Widget", hasReviews: true }),
      "https://api.test/product/9/reviews": json([{ stars: 4 }, { stars: 2 }]),
      "https://api.test/product/9/questions": json([]),
    });
    const def = defineScraper({
      name: "multi",
      inputs: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      source: { type: "json", url: "https://api.test/product/{id}" },
      sources: {
        reviews: { type: "json", url: "https://api.test/product/{id}/reviews" },
        questions: { type: "json", url: "https://api.test/product/{id}/questions" },
      },
      extract: {
        fields: {
          name: { jsonata: "name" },
          stars: { from: { source: "reviews" }, jsonata: "stars", all: true },
          average: { from: { source: "reviews" }, jsonata: "$average(stars)" },
          questions: {
            if: { jsonata: "hasQuestions" },
            then: { from: { source: "questions" } },
            else: { const: "skipped" },
          },
        },
      },
      example: {},
    });
    const result = await run(def, { inputs: { id: "9" }, fetch });
    expect(result).toEqual({ name: "Widget", stars: [4, 2], average: 3, questions: "skipped" });
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.test/product/9",
      "https://api.test/product/9/reviews",
    ]);
  });

  test("identical GET requests across source types share one response", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://shop.test/p": html(
        '<h1>Widget</h1><script type="application/ld+json">{"@type":"Product","sku":"W"}</script>',
      ),
    });
    const result = await run(
      {
        name: "shared",
        source: { type: "html", url: "https://shop.test/p" },
        sources: { ld: { type: "embedded-json", url: "https://shop.test/p", kind: "json-ld" } },
        extract: {
          fields: { title: { css: "h1" }, sku: { from: { source: "ld" }, jsonata: "sku" } },
        },
        example: {},
      },
      { fetch },
    );
    expect(result).toEqual({ title: "Widget", sku: "W" });
    expect(calls).toHaveLength(1);
  });
});

describe("pagination", () => {
  test("next links: concatenates pages and stops when there is no next link", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.test/list": listPage(1, "/list?page=2"),
      "https://shop.test/list?page=2": listPage(2, "https://shop.test/list?page=3"),
      "https://shop.test/list?page=3": listPage(3),
    });
    const report = await runWithReport(
      {
        name: "pages",
        source: {
          type: "html",
          url: "https://shop.test/list",
          pagination: { type: "next", next: { css: "a[rel=next]", attr: "href" } },
        },
        extract: { css: "li a", all: true },
        example: [],
      },
      { fetch },
    );
    expect(report.data).toEqual([
      "Item 1-1",
      "Item 1-2",
      "Item 2-1",
      "Item 2-2",
      "Item 3-1",
      "Item 3-2",
    ]);
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "PAGINATION_STOPPED",
        message: expect.stringContaining("no next page URL on page 3"),
      }),
    );
  });

  test("next links: detects loops and honours maxPages and combine: pages", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.test/a": listPage(1, "/b"),
      "https://shop.test/b": listPage(2, "/a"),
    });
    const loop = await runWithReport(
      {
        name: "loop",
        source: {
          type: "html",
          url: "https://shop.test/a",
          pagination: {
            type: "next",
            next: { css: "a[rel=next]", attr: "href" },
            combine: "pages",
          },
        },
        extract: { css: "li a", value: "count" },
        example: [],
      },
      { fetch },
    );
    expect(loop.data).toEqual([2, 2]);
    expect(loop.diagnostics.find((d) => d.code === "PAGINATION_STOPPED")?.message).toContain(
      "repeated",
    );

    const capped = await run(
      {
        name: "capped",
        source: {
          type: "html",
          url: "https://shop.test/a",
          pagination: { type: "next", next: { css: "a[rel=next]", attr: "href" }, maxPages: 1 },
        },
        extract: { css: "li a", all: true },
        example: [],
      },
      { fetch },
    );
    expect(capped).toHaveLength(2);
  });

  test("increment: page numbers / offsets until an empty page", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://api.test/items?offset=0&limit=2": json({ items: [1, 2] }),
      "https://api.test/items?offset=2&limit=2": json({ items: [3, 4] }),
      "https://api.test/items?offset=4&limit=2": json({ items: [] }),
    });
    const result = await run(
      {
        name: "offset",
        source: {
          type: "json",
          url: "https://api.test/items{?offset,limit}",
          variables: { limit: { const: 2 } },
          pagination: { type: "increment", variable: "offset", start: 0, step: 2 },
        },
        extract: { jsonata: "items", all: true },
        example: [],
      },
      { fetch },
    );
    expect(result).toEqual([1, 2, 3, 4]);
    expect(calls).toHaveLength(3);
  });

  test("cursor: passes the extracted cursor and stops on stopWhen or a missing cursor", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://api.test/feed": json({ data: ["a"], next: "c2", hasMore: true }),
      "https://api.test/feed?cursor=c2": json({ data: ["b"], next: "c3", hasMore: false }),
      "https://api.test/feed?cursor=c3": json({ data: ["c"] }),
    });
    const result = await run(
      {
        name: "cursor",
        source: {
          type: "json",
          url: "https://api.test/feed{?cursor}",
          pagination: {
            type: "cursor",
            variable: "cursor",
            cursor: { jsonata: "next" },
            stopWhen: { jsonata: "hasMore = false" },
          },
        },
        extract: { jsonata: "data", all: true },
        example: [],
      },
      { fetch },
    );
    expect(result).toEqual(["a", "b"]);
    expect(calls).toHaveLength(2);
  });

  test("$page is available to expressions", async () => {
    const { fetch } = fixtureFetch({
      "https://api.test/p?page=1": json({ n: [1] }),
      "https://api.test/p?page=2": json({ n: [] }),
    });
    const result = await run(
      {
        name: "page",
        source: {
          type: "json",
          url: "https://api.test/p{?page}",
          pagination: { type: "increment", variable: "page" },
        },
        extract: { jsonata: "n.{ 'value': $, 'page': $page }", all: true },
        example: [],
      },
      { fetch },
    );
    expect(result).toEqual([{ value: 1, page: 1 }]);
  });
});

describe("reusable fragments and recursion", () => {
  test("$ref fragments, including recursive structures", async () => {
    const { fetch } = fixtureFetch({
      "https://forum.test/t": html(`
        <ul class="comments">
          <li><p>Root</p><ul class="replies"><li><p>Child</p><ul class="replies"><li><p>Grandchild</p></li></ul></li></ul></li>
          <li><p>Second</p></li>
        </ul>`),
    });
    const result = await run(
      {
        name: "thread",
        source: { type: "html", url: "https://forum.test/t" },
        fragments: {
          comment: {
            fields: {
              text: { css: ":scope > p" },
              replies: {
                css: ":scope > ul.replies > li",
                all: true,
                extract: { $ref: "#/fragments/comment" },
              },
            },
          },
        },
        extract: { css: ".comments > li", all: true, extract: { $ref: "#/fragments/comment" } },
        example: [],
      },
      { fetch },
    );
    expect(result).toEqual([
      {
        text: "Root",
        replies: [{ text: "Child", replies: [{ text: "Grandchild", replies: [] }] }],
      },
      { text: "Second", replies: [] },
    ]);
  });

  test("a $ref may add its own modifiers", async () => {
    const { fetch } = fixtureFetch({ "https://x.test/": html('<span class="p">$5.00</span>') });
    const result = await run(
      {
        name: "ref-mod",
        source: { type: "html", url: "https://x.test/" },
        fragments: { price: { css: ".p", transform: "number" } },
        extract: {
          fields: { cents: { $ref: "#/fragments/price", transform: { jsonata: "$ * 100" } } },
        },
        example: {},
      },
      { fetch },
    );
    expect(result).toEqual({ cents: 500 });
  });
});
