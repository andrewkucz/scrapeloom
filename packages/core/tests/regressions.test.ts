// Regression tests for defects found in an independent review of the engine.
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { z } from "zod";
import {
  parseFlight,
  run,
  runWithReport,
  type RunOptions,
  type ScraperDefinition,
  validateDefinition,
} from "../src/index.ts";
import { parseJsLiteral } from "../src/embedded/js-literal.ts";
import { parseNumber } from "../src/extract/numbers.ts";
import { redactUrl } from "../src/http/redact.ts";
import { failure, fixtureFetch, html, json, text } from "./helpers.ts";

describe("page data cannot reach the host process", () => {
  test("prototype pollution through IIFE mutations is blocked", async () => {
    const page = html(
      "<script>window.__NUXT__=(function(a,b){a.__proto__.polluted=true;b.constructor.prototype.polluted2=1;return {state:{ok:1},x:a}}({},[]))</script>",
    );
    const { fetch } = fixtureFetch({ "https://p.test/": page });
    const result = await run(
      {
        name: "pp",
        source: { type: "embedded-json", url: "https://p.test/", kind: "nuxt" },
        extract: { jsonata: "state" },
        example: null,
      },
      { fetch },
    );
    expect(result).toEqual({ ok: 1 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined();
  });

  test("__proto__ keys in literals and JSON stay ordinary data", () => {
    const value = parseJsLiteral('{"__proto__": {"polluted": true}, a: 1}') as Record<
      string,
      unknown
    >;
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.hasOwn(value, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("exponential string building is skipped instead of crashing the run", async () => {
    const steps = Array.from({ length: 28 }, (_, i) => `a${i + 1}=a${i}+a${i}`).join(",");
    const page = html(
      `<script>window.__STATE__=(function(){var a0='xxxxxxxx',${steps};return {v:a28}})()</script><script>window.__OTHER__={ok:true}</script>`,
    );
    const { fetch } = fixtureFetch({ "https://p.test/": page });
    const result = await run(
      {
        name: "blowup",
        source: { type: "embedded-json", url: "https://p.test/", kind: "assignment", all: true },
        extract: {},
        example: null,
      },
      { fetch },
    );
    // The oversized string is dropped (v becomes undefined); other state is still read.
    expect(result).toEqual([{}, { ok: true }]);
  });
});

describe("recursion and concurrency limits", () => {
  test("self-referencing $ref fragments fail with LIMIT_EXCEEDED, not a stack overflow", async () => {
    const { fetch } = fixtureFetch({ "https://p.test/": json({}) });
    const error = await failure(
      run(
        {
          name: "cycle",
          source: { type: "json", url: "https://p.test/" },
          fragments: { node: { fields: { self: { $ref: "#/fragments/node" } } } },
          extract: { $ref: "#/fragments/node" },
          example: null,
        },
        { fetch },
      ),
    );
    expect(error.code).toBe("LIMIT_EXCEEDED");
  });

  test("a failing follow stops further requests and aborts in-flight ones", async () => {
    let calls = 0;
    const links = Array.from({ length: 10 }, (_, i) => `<a href="/d/${i}">${i}</a>`).join("");
    const { fetch } = fixtureFetch({
      "https://p.test/list": html(links),
      "https://p.test/d/*": async (url, init) => {
        calls++;
        if (url.endsWith("/d/0")) return { status: 500, body: "boom" };
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 50);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          });
        });
        return html("<h1>ok</h1>");
      },
    });
    const error = await failure(
      run(
        {
          name: "fanout",
          source: { type: "html", url: "https://p.test/list" },
          extract: {
            follow: { type: "html", url: { css: "a", attr: "href", all: true } },
            extract: { css: "h1" },
          },
          limits: { concurrency: 2 },
          example: [],
        },
        { fetch },
      ),
    );
    expect(error.code).toBe("HTTP_ERROR");
    const atRejection = calls;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(calls).toBe(atRejection);
    expect(calls).toBeLessThanOrEqual(3);
  });
});

describe("request policy is part of response sharing", () => {
  test("sources with different acceptStatus do not share a response", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://p.test/gone": html("<h1>gone</h1>", { status: 404 }),
    });
    const error = await failure(
      run(
        {
          name: "policy",
          source: { type: "html", url: "https://p.test/gone", request: { acceptStatus: [404] } },
          sources: { strict: { type: "html", url: "https://p.test/gone" } },
          extract: { fields: { a: { css: "h1" }, b: { from: { source: "strict" }, css: "h1" } } },
          example: {},
        },
        { fetch },
      ),
    );
    expect(error.code).toBe("HTTP_ERROR");
    expect(calls).toHaveLength(2);
  });
});

describe("pagination and missing-value policies", () => {
  const pages = fixtureFetch({
    "https://p.test/i?page=1": json({ items: [1, 2] }),
    "https://p.test/i?page=2": json({ items: [] }),
    "https://p.test/i?page=3": json({ items: [3] }),
  });
  const paged = (extra: Record<string, unknown>): ScraperDefinition => ({
    name: "paged",
    source: {
      type: "json",
      url: "https://p.test/i{?page}",
      pagination: { type: "increment", variable: "page" },
    },
    extract: { jsonata: "items", all: true, ...extra },
    example: [],
  });

  test("missing: error applies to the combined result, not each page", async () => {
    expect(await run(paged({ missing: "error" }), { fetch: pages.fetch })).toEqual([1, 2]);
  });

  test("a default does not defeat stopWhenEmpty", async () => {
    const before = pages.calls.length;
    expect(await run(paged({ default: ["none"] }), { fetch: pages.fetch })).toEqual([1, 2]);
    expect(pages.calls.length - before).toBe(2);
  });

  test("the default applies when every page is empty", async () => {
    const { fetch } = fixtureFetch({ "https://p.test/i?page=1": json({ items: [] }) });
    expect(await run(paged({ default: ["none"] }), { fetch })).toEqual(["none"]);
  });

  test("cursor pagination starts without the cursor even if an input has its name", async () => {
    const { fetch, calls } = fixtureFetch({ "https://p.test/c": json({ d: [1] }) });
    await run(
      {
        name: "cursor",
        source: {
          type: "json",
          url: "https://p.test/c{?cursor}",
          pagination: { type: "cursor", variable: "cursor", cursor: { jsonata: "next" } },
        },
        extract: { jsonata: "d", all: true },
        example: [],
      },
      { fetch, inputs: { cursor: "stale" } },
    );
    expect(calls[0]!.url).toBe("https://p.test/c");
  });
});

describe("non-http URLs", () => {
  test("follow skips javascript: links with a diagnostic, next-link pagination stops on them", async () => {
    const { fetch } = fixtureFetch({
      "https://p.test/": html(
        '<a href="/a">a</a><a href="javascript:void(0)">x</a><a href="mailto:x@y.z">m</a><a rel="next" href="javascript:;">next</a>',
      ),
      "https://p.test/a": html("<h1>A</h1>"),
    });
    const report = await runWithReport(
      {
        name: "proto",
        source: {
          type: "html",
          url: "https://p.test/",
          pagination: { type: "next", next: { css: "a[rel=next]", attr: "href" } },
        },
        extract: {
          follow: { type: "html", url: { css: "a:not([rel])", attr: "href", all: true } },
          extract: { css: "h1" },
        },
        example: [],
      },
      { fetch },
    );
    expect(report.data).toEqual(["A"]);
    expect(report.diagnostics.filter((d) => d.message.includes("not an http(s) URL"))).toHaveLength(
      2,
    );
  });
});

describe("secret redaction", () => {
  test("relative URLs and camelCase secret parameters are redacted", async () => {
    const error = await failure(
      run(
        {
          name: "rel",
          inputs: { type: "object", properties: { api_key: { type: "string" } } },
          source: { type: "json", url: "/v1/items{?api_key}" },
          extract: {},
          example: null,
        },
        { inputs: { api_key: "SECRET123" }, fetch: fixtureFetch({}).fetch },
      ),
    );
    expect(error.code).toBe("INVALID_URL");
    expect(error.message).not.toContain("SECRET123");
    expect(
      redactUrl(
        "https://a.test/?authToken=S&sessionToken=S&secretKey=S&accessKey=S&page=2#access_token=S",
      ),
    ).toBe(
      "https://a.test/?authToken=REDACTED&sessionToken=REDACTED&secretKey=REDACTED&accessKey=REDACTED&page=2#access_token=REDACTED",
    );
  });

  test("network error messages that quote the URL are redacted", async () => {
    const error = await failure(
      run(
        {
          name: "net",
          source: { type: "json", url: "https://a.test/x?token=SECRET" },
          extract: {},
          example: null,
        },
        {
          fetch: async (url) => {
            throw new TypeError(`connect ECONNREFUSED for ${url}`);
          },
        },
      ),
    );
    expect(error.message).not.toContain("SECRET");
  });
});

describe("transforms and parsing", () => {
  const constant = (value: unknown, transform: unknown, extra: Record<string, unknown> = {}) =>
    run(
      {
        name: "t",
        source: { type: "json", url: "https://t.test/" },
        extract: { const: value, transform, ...extra } as never,
        example: null,
      },
      { fetch: fixtureFetch({ "https://t.test/": json({}) }).fetch },
    );

  test("out-of-range dates are unparsable, not crashes", async () => {
    expect(await constant(1e20, "date", { default: "n/a" })).toBe("n/a");
  });

  test("dates without an offset are UTC regardless of the host timezone", async () => {
    expect(await constant("2024-01-15T10:00:00", "date")).toBe("2024-01-15T10:00:00.000Z");
    expect(await constant("2024-01-15 10:00", "date")).toBe("2024-01-15T10:00:00.000Z");
    expect(await constant("Jan 15, 2024", "date")).toBe("2024-01-15T00:00:00.000Z");
    expect(await constant("2024-01-15T10:00:00+02:00", "date")).toBe("2024-01-15T08:00:00.000Z");
    expect(parseJsLiteral("new Date(2020, 0, 1)")).toBe("2020-01-01T00:00:00.000Z");
    expect(parseJsLiteral("new Date(0)")).toBe("1970-01-01T00:00:00.000Z");
  });

  test("$parseDate and the date transform agree on epoch seconds", async () => {
    expect(await constant(1700000000, { jsonata: "$parseDate($)" })).toBe(
      "2023-11-14T22:13:20.000Z",
    );
    expect(await constant(1700000000, "date")).toBe("2023-11-14T22:13:20.000Z");
  });

  test.each([
    ["0.500", 0.5],
    ["$0.750", 0.75],
    ["SKU-123", 123],
    ["Sizes 10 12 14", 10],
    ["1 234 567", 1234567],
    ["-0,5", -0.5],
  ])("parseNumber(%s)", (input, expected) => {
    expect(parseNumber(input)).toBe(expected);
  });

  test("json on a non-string is a TRANSFORM_FAILED error", async () => {
    expect((await failure(constant({ a: 1 }, "json"))).code).toBe("TRANSFORM_FAILED");
  });

  test("slice works on strings", async () => {
    expect(await constant("héllo", { slice: [1, 3] })).toBe("él");
  });
});

describe("embedded and RSC edge cases", () => {
  test("variable implies the assignment kind for JavaScript responses", async () => {
    const { fetch } = fixtureFetch({
      "https://p.test/app.js": text(
        "window.__APOLLO_STATE__={a:1};window.MY={b:2};",
        "application/javascript",
      ),
    });
    expect(
      await run(
        {
          name: "js",
          source: { type: "embedded-json", url: "https://p.test/app.js", variable: "MY" },
          extract: {},
          example: null,
        },
        { fetch },
      ),
    ).toEqual({ b: 2 });
  });

  test("a standalone Flight body without a trailing newline keeps its last row", () => {
    expect(parseFlight('0:{"a":1}')?.root).toEqual({ a: 1 });
  });

  test("$ref keeps a fragment's missing: omit", async () => {
    const { fetch } = fixtureFetch({ "https://p.test/": json({ price: 1 }) });
    const result = await run(
      {
        name: "omit",
        source: { type: "json", url: "https://p.test/" },
        fragments: { sale: { path: "/sale", missing: "omit" } },
        extract: {
          fields: {
            price: { path: "/price" },
            viaRef: { $ref: "#/fragments/sale" },
            viaPipe: { pipe: [{ path: "/sale", missing: "omit" }] },
          },
        },
        example: {},
      },
      { fetch },
    );
    expect(result).toEqual({ price: 1 });
  });
});

describe("definition validation and typing", () => {
  test("$ref must target an extractor location; retry and limit options are checked", () => {
    const base = { name: "d", source: { type: "html", url: "https://x.test/" }, example: null };
    expect(
      validateDefinition({ ...base, extract: { $ref: "#/source" } }).map((i) => i.pointer),
    ).toEqual(["/extract/$ref"]);
    expect(
      validateDefinition({
        ...base,
        source: { ...base.source, request: { retry: { statuses: 503 } } },
        extract: {},
      }).map((i) => i.pointer),
    ).toEqual(["/source/request/retry/statuses"]);
    expect(
      validateDefinition({ ...base, extract: {}, limits: { expressionTimeout: 0 } }).map(
        (i) => i.pointer,
      ),
    ).toEqual(["/limits/expressionTimeout"]);
  });

  test("plain RunOptions and possibly-undefined schemas can be forwarded", async () => {
    const definition: ScraperDefinition = {
      name: "fw",
      source: { type: "json", url: "https://f.test/" },
      extract: { jsonata: "v" },
      example: 1,
    };
    const { fetch } = fixtureFetch({ "https://f.test/": json({ v: 1 }) });
    const forward = (options: RunOptions) => run(definition, options);
    const maybeSchema: z.ZodNumber | undefined = Math.random() > 2 ? z.number() : undefined;
    const viaOptions = await forward({ fetch });
    const viaMaybe = await run(definition, { fetch, schema: maybeSchema });
    expectTypeOf(viaOptions).toEqualTypeOf<unknown>();
    expectTypeOf(viaMaybe).toEqualTypeOf<unknown>();
    expect([viaOptions, viaMaybe]).toEqual([1, 1]);
  });
});
