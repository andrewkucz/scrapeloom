import { describe, expect, test } from "vite-plus/test";
import { run, runWithReport, type ScraperDefinition } from "../src/index.ts";
import { fixtureFetch, html } from "./helpers.ts";

const page = html(`<ul>
  <li><h2>One</h2><span class="price">$1</span></li>
  <li><h2>Two</h2><span class="sale">$2</span></li>
  <li><h2>Three</h2></li>
</ul>`);

const definition: ScraperDefinition = {
  name: "coverage",
  source: { type: "html", url: "https://shop.example/" },
  extract: {
    css: "li",
    all: true,
    fields: {
      name: { css: "h2" },
      price: { first: [{ css: ".price" }, { css: ".sale" }], transform: "number" },
      currency: { css: ".currency", default: "USD" },
      badge: { css: ".badge", missing: "omit" },
    },
  },
  example: [{ name: "One", price: 1, currency: "USD" }],
};

describe("runWithReport field coverage", () => {
  test("counts found, missing, defaulted, omitted, and fallbacks per field", async () => {
    const { fetch } = fixtureFetch({ "https://shop.example/": page });
    const report = await runWithReport(definition, { fetch });
    expect(report.fields).toEqual([
      {
        path: "[].name",
        total: 3,
        found: 3,
        missing: 0,
        defaulted: 0,
        omitted: 0,
        fallbacks: 0,
        coverage: 1,
      },
      {
        path: "[].price",
        total: 3,
        found: 2,
        missing: 1,
        defaulted: 0,
        omitted: 0,
        fallbacks: 1,
        coverage: 0.667,
      },
      {
        path: "[].currency",
        total: 3,
        found: 0,
        missing: 0,
        defaulted: 3,
        omitted: 0,
        fallbacks: 0,
        coverage: 0,
      },
      {
        path: "[].badge",
        total: 3,
        found: 0,
        missing: 0,
        defaulted: 0,
        omitted: 3,
        fallbacks: 0,
        coverage: 0,
      },
    ]);
    expect(report.trace).toBeUndefined();
  });

  test("trace: true records every field evaluation", async () => {
    const { fetch } = fixtureFetch({ "https://shop.example/": page });
    const report = await runWithReport(definition, { fetch, trace: true });
    expect(report.trace).toHaveLength(12);
    expect(report.trace!.filter((entry) => entry.path === "$[1].price")).toEqual([
      {
        path: "$[1].price",
        extractor: "first",
        status: "found",
        fallback: 1,
        url: "https://shop.example/",
        page: 1,
        preview: "2",
      },
    ]);
    expect(report.trace!.find((entry) => entry.path === "$[2].badge")).toEqual({
      path: "$[2].badge",
      extractor: "css",
      status: "omitted",
      url: "https://shop.example/",
      page: 1,
    });
  });

  test("nested objects and follow use shared field paths; run() collects nothing", async () => {
    const { fetch } = fixtureFetch({
      "https://shop.example/": html(`<a href="/a">A</a><a href="/b">B</a>`),
      "https://shop.example/a": html(`<h1>Alpha</h1><p class="desc">x</p>`),
      "https://shop.example/b": html(`<h1>Beta</h1>`),
    });
    const nested: ScraperDefinition = {
      name: "nested",
      source: { type: "html", url: "https://shop.example/" },
      extract: {
        css: "a",
        all: true,
        fields: {
          detail: {
            follow: { type: "html", url: { css: ":scope", attr: "href" } },
            fields: { title: { css: "h1" }, description: { css: ".desc" } },
          },
        },
      },
      example: [],
    };
    const report = await runWithReport(nested, { fetch });
    expect(report.fields.map((field) => [field.path, field.found, field.total])).toEqual([
      ["[].detail.title", 2, 2],
      ["[].detail.description", 1, 2],
      ["[].detail", 2, 2],
    ]);
    expect(await run(nested, { fetch })).toEqual([
      { detail: { title: "Alpha", description: "x" } },
      { detail: { title: "Beta", description: null } },
    ]);
  });
});
