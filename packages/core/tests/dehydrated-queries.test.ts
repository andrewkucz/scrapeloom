import { describe, expect, test } from "vite-plus/test";
import {
  inspect,
  run,
  ScraperExtractionError,
  type Transform,
  validateDefinition,
} from "../src/index.ts";
import { findDehydratedState, hashKey } from "../src/formats/tanstack-query.ts";
import { failure, fixtureFetch, json, nextFlightHtml } from "./helpers.ts";

const { fetch } = fixtureFetch({ "https://t.test/": json({}) });

async function transform(value: unknown, steps: Transform | Transform[] = "dehydratedQueries") {
  return run(
    {
      name: "t",
      source: { type: "json", url: "https://t.test/" },
      extract: { const: value as never, transform: steps },
      example: null,
    },
    { fetch },
  );
}

const T = 1_718_000_000_000;
const ISO = new Date(T).toISOString();

/** React Query v4 `dehydrate()` output (`loading`, `isInvalidated`, no `fetchStatus` on the wire). */
const v4State = {
  mutations: [],
  queries: [
    {
      queryKey: ["product", "123"],
      queryHash: '["product","123"]',
      state: {
        data: { id: "123", name: "Widget" },
        dataUpdateCount: 1,
        dataUpdatedAt: T,
        error: null,
        errorUpdateCount: 0,
        errorUpdatedAt: 0,
        fetchFailureCount: 0,
        fetchFailureReason: null,
        fetchMeta: null,
        isInvalidated: false,
        status: "success",
        fetchStatus: "idle",
      },
    },
    {
      queryKey: ["reviews", { page: 2, id: "123" }],
      queryHash: '["reviews",{"id":"123","page":2}]',
      state: { dataUpdatedAt: 0, error: null, status: "loading", fetchStatus: "fetching" },
    },
  ],
};

/** TanStack Query v5: `pending`, `dehydratedAt`, errors, and a streamed `promise`. */
const v5State = {
  mutations: [],
  queries: [
    {
      dehydratedAt: T,
      state: {
        data: [{ id: 1 }, { id: 2 }],
        dataUpdatedAt: T,
        error: null,
        status: "success",
        fetchStatus: "idle",
      },
      queryKey: ["todos"],
      queryHash: '["todos"]',
    },
    {
      state: { dataUpdatedAt: 0, error: { message: "Not found" }, status: "error" },
      queryKey: ["user", 9],
      queryHash: '["user",9]',
    },
    {
      state: { dataUpdatedAt: 0, error: null, status: "pending", fetchStatus: "fetching" },
      queryKey: ["slow"],
      queryHash: '["slow"]',
      // `JSON.stringify(promise)`.
      promise: {},
    },
  ],
};

describe("dehydratedQueries transform", () => {
  test("is a valid transform", () => {
    expect(
      validateDefinition({
        name: "q",
        source: { type: "embedded-json", url: "https://shop.example/", kind: "next-data" },
        extract: { path: "/props/pageProps/dehydratedState", transform: "dehydratedQueries" },
        example: null,
      }),
    ).toEqual([]);
  });

  test("reads a v4 state; `loading` is reported as `pending`", async () => {
    expect(await transform(v4State)).toEqual([
      {
        key: ["product", "123"],
        hash: '["product","123"]',
        status: "success",
        data: { id: "123", name: "Widget" },
        error: null,
        updatedAt: ISO,
      },
      {
        key: ["reviews", { page: 2, id: "123" }],
        hash: '["reviews",{"id":"123","page":2}]',
        status: "pending",
        data: null,
        error: null,
        updatedAt: null,
      },
    ]);
  });

  test("reads a v5 state with error and pending queries", async () => {
    expect(await transform(v5State)).toEqual([
      {
        key: ["todos"],
        hash: '["todos"]',
        status: "success",
        data: [{ id: 1 }, { id: 2 }],
        error: null,
        updatedAt: ISO,
      },
      {
        key: ["user", 9],
        hash: '["user",9]',
        status: "error",
        data: null,
        error: { message: "Not found" },
        updatedAt: null,
      },
      {
        key: ["slow"],
        hash: '["slow"]',
        status: "pending",
        data: null,
        error: null,
        updatedAt: null,
      },
    ]);
  });

  test("JSONata picks a query by key", async () => {
    expect(
      await transform(v4State, [
        "dehydratedQueries",
        { jsonata: "$[key[0] = 'product' and status = 'success'].data" },
      ]),
    ).toEqual({ id: "123", name: "Widget" });
  });

  test("accepts objects holding the state: dehydratedState, trpcState, state", async () => {
    const expected = await transform(v5State);
    for (const member of ["dehydratedState", "trpcState", "state"]) {
      expect(await transform({ other: 1, [member]: v5State })).toEqual(expected);
    }
  });

  test("a single dehydrated query, or the queries array, maps item by item", async () => {
    expect(await transform(v4State.queries[0])).toMatchObject({ key: ["product", "123"] });
    expect(await transform(v4State.queries)).toHaveLength(2);
  });

  test("tRPC keys and superjson-wrapped states and data", async () => {
    const key = [["post", "byId"], { input: { id: 1 }, type: "query" }];
    const trpcState = {
      json: {
        mutations: [],
        queries: [
          {
            queryKey: key,
            queryHash: '[["post","byId"],{"input":{"id":1},"type":"query"}]',
            state: {
              data: { id: 1, title: "Hello", createdAt: "2024-06-10T06:13:20.000Z" },
              dataUpdatedAt: T,
              status: "success",
            },
          },
          {
            queryKey: [["post", "list"], { type: "infinite" }],
            state: {
              // `serializeData: superjson.serialize` in the dehydrate options.
              data: {
                json: { pages: [[{ id: 1 }]], pageParams: [null] },
                meta: { values: { pageParams: [["undefined"]] }, v: 1 },
              },
              dataUpdatedAt: T,
              status: "success",
            },
          },
        ],
      },
      meta: { values: { "queries.0.state.data.createdAt": ["Date"] }, v: 1 },
    };
    expect(await transform({ trpcState })).toEqual([
      {
        key,
        hash: '[["post","byId"],{"input":{"id":1},"type":"query"}]',
        status: "success",
        data: { id: 1, title: "Hello", createdAt: "2024-06-10T06:13:20.000Z" },
        error: null,
        updatedAt: ISO,
      },
      {
        key: [["post", "list"], { type: "infinite" }],
        // No `queryHash`: computed like TanStack Query's `hashKey`.
        hash: '[["post","list"],{"type":"infinite"}]',
        status: "success",
        data: { pages: [[{ id: 1 }]], pageParams: [null] },
        error: null,
        updatedAt: ISO,
      },
    ]);
  });

  test("streamed promises settled in an RSC payload become data or errors", async () => {
    const pending = (promise: unknown) => ({
      queries: [
        {
          queryKey: ["slow"],
          queryHash: '["slow"]',
          state: { dataUpdatedAt: 0, status: "pending", fetchStatus: "fetching" },
          promise,
        },
      ],
    });
    expect(await transform(pending({ ok: true }))).toMatchObject([
      { status: "success", data: { ok: true } },
    ]);
    expect(await transform(pending({ json: [1], meta: {} }))).toMatchObject([
      { status: "success", data: [1] },
    ]);
    const error = { $$typeof: "react.error", message: "boom", digest: null };
    expect(await transform(pending(error))).toMatchObject([{ status: "error", data: null, error }]);
    expect(await transform(pending(null))).toMatchObject([{ status: "pending", data: null }]);
  });

  test("hashKey sorts object keys like TanStack Query", () => {
    expect(hashKey(["a", { b: 1, a: [{ d: 1, c: 2 }] }])).toBe('["a",{"a":[{"c":2,"d":1}],"b":1}]');
  });

  test("other values fail with TRANSFORM_FAILED", async () => {
    for (const value of [{ data: 1 }, "text", 42, { queries: "nope" }]) {
      const error = await failure(transform(value));
      expect(error).toBeInstanceOf(ScraperExtractionError);
      expect(error.code).toBe("TRANSFORM_FAILED");
      expect(error.message).toContain("expected a TanStack Query dehydrated state");
    }
  });

  test("an empty state gives an empty list, which is missing", async () => {
    expect(await transform({ queries: [], mutations: [] })).toBeNull();
  });
});

describe("findDehydratedState", () => {
  test("finds the first state breadth-first, superjson wrappers included", () => {
    expect(findDehydratedState({ props: { pageProps: { dehydratedState: v4State } } })).toEqual({
      pointer: "/props/pageProps/dehydratedState",
      queries: 2,
    });
    expect(findDehydratedState({ "a/b": { trpcState: { json: v5State, meta: {} } } })).toEqual({
      pointer: "/a~1b/trpcState",
      queries: 3,
    });
    expect(findDehydratedState(v5State)).toEqual({ pointer: "", queries: 3 });
  });

  test("ignores empty states, look-alikes, and states beyond the depth limit", () => {
    expect(findDehydratedState({ queries: [] })).toBeUndefined();
    expect(findDehydratedState({ queries: [{ id: 1 }] })).toBeUndefined();
    let deep: unknown = v4State;
    for (let index = 0; index < 10; index++) deep = { nested: deep };
    expect(findDehydratedState(deep)).toBeUndefined();
  });
});

describe("inspect() proposes dehydratedQueries", () => {
  test("for Next.js pageProps.dehydratedState", async () => {
    const data = {
      props: { pageProps: { dehydratedState: v4State }, __N_SSP: true },
      page: "/products/[id]",
      query: { id: "123" },
      buildId: "b1",
    };
    const report = await inspect({
      content: `<html><head><title>Widget</title></head><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`,
      url: "https://shop.example/products/123",
    });
    const suggestion = report.suggestions.find((item) => item.title.startsWith("TanStack"))!;
    expect(suggestion.title).toBe(
      "TanStack Query cache (2 queries, Next.js __NEXT_DATA__ (__NEXT_DATA__))",
    );
    expect(suggestion.definition.source).toEqual({
      type: "embedded-json",
      url: "https://shop.example/products/123",
      kind: "next-data",
    });
    expect(suggestion.definition.extract).toEqual({
      path: "/props/pageProps/dehydratedState",
      transform: "dehydratedQueries",
    });
    expect(suggestion.definition.example).toMatchObject([
      { key: ["product", "123"], status: "success", data: { name: "Widget" } },
      { status: "pending" },
    ]);
    // One suggestion per payload, before the payload itself.
    const titles = report.suggestions.map((item) => item.title);
    expect(titles.filter((title) => title.startsWith("TanStack"))).toHaveLength(1);
    expect(titles.indexOf(suggestion.title)).toBeLessThan(
      titles.indexOf("Next.js __NEXT_DATA__ (__NEXT_DATA__)"),
    );
  });

  test("for a window global holding a superjson-wrapped tRPC state", async () => {
    const state = { json: v5State, meta: { values: {} } };
    const report = await inspect({
      content: `<html><body><script>window.__REACT_QUERY_STATE__ = ${JSON.stringify({ trpcState: state })};</script></body></html>`,
      url: "https://app.example/",
    });
    const suggestion = report.suggestions.find((item) => item.title.startsWith("TanStack"))!;
    expect(suggestion.definition.source).toMatchObject({ variable: "__REACT_QUERY_STATE__" });
    expect(suggestion.definition.extract).toEqual({
      path: "/trpcState",
      transform: "dehydratedQueries",
    });
    expect(suggestion.definition.example).toHaveLength(3);
  });

  test("for <HydrationBoundary> props in an RSC payload", async () => {
    const boundary = { state: v5State };
    const payload = [
      '1:I[100,["1","static/chunks/app/page.js"],"HydrationBoundary"]\n',
      `0:["$","main",null,{"children":["$","$L1",null,${JSON.stringify({ ...boundary, children: "Products" })}]}]\n`,
    ].join("");
    const report = await inspect({ content: nextFlightHtml(payload), url: "https://rsc.example/" });
    const suggestion = report.suggestions.find((item) => item.title.startsWith("TanStack"))!;
    expect(suggestion.title).toBe("TanStack Query cache (3 queries, React Server Component props)");
    expect(suggestion.definition.source).toEqual({
      type: "rsc",
      url: "https://rsc.example/",
      select: "props",
      match: "$exists(state.queries)",
    });
    expect(suggestion.definition.extract).toEqual({
      path: "/state",
      transform: "dehydratedQueries",
    });
    expect(suggestion.definition.example).toMatchObject([{ key: ["todos"] }, {}, {}]);
  });

  test("for a standalone RSC response with several boundaries", async () => {
    const payload = [
      '1:I[100,["1","static/chunks/app/page.js"],"HydrationBoundary"]\n',
      `2:["$","$L1",null,${JSON.stringify({ state: v4State })}]\n`,
      `0:["$","main",null,{"children":[["$","$L1",null,${JSON.stringify({ state: v5State })}],"$2"]}]\n`,
    ].join("");
    const report = await inspect({
      content: payload,
      url: "https://rsc.example/?_rsc=1",
      contentType: "text/x-component",
    });
    const suggestion = report.suggestions[0]!;
    expect(suggestion.title).toBe("TanStack Query cache (5 queries, React Server Component props)");
    expect(suggestion.definition.source).toMatchObject({
      type: "rsc",
      mode: "standalone",
      all: true,
    });
    expect(suggestion.definition.extract).toEqual({
      transform: ["dehydratedQueries", "flatten"],
    });
    expect(suggestion.definition.example).toHaveLength(3);
  });

  test("for a JSON document (a Next.js data route)", async () => {
    const report = await inspect({
      content: JSON.stringify({ pageProps: { dehydratedState: v4State }, __N_SSP: true }),
      url: "https://shop.example/_next/data/b1/products/123.json",
      contentType: "application/json",
    });
    const suggestion = report.suggestions[0]!;
    expect(suggestion.title).toBe("TanStack Query cache (2 queries)");
    expect(suggestion.definition.extract).toEqual({
      path: "/pageProps/dehydratedState",
      transform: "dehydratedQueries",
    });
  });

  test("not for pages without a dehydrated state", async () => {
    const report = await inspect({
      content: `<script>window.__STATE__ = {"queries":[{"id":1}]}</script>`,
      url: "https://plain.example/",
    });
    expect(report.suggestions.some((item) => item.title.startsWith("TanStack"))).toBe(false);
  });
});
