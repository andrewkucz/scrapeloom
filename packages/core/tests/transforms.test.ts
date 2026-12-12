import { describe, expect, test } from "vite-plus/test";
import { run, runWithReport, type Transform } from "../src/index.ts";
import { fixtureFetch, json } from "./helpers.ts";

const { fetch } = fixtureFetch({ "https://t.test/": json({}) });

async function transform(value: unknown, steps: Transform | Transform[]) {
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

describe("transforms", () => {
  test.each([
    ["$1,299.99", 1299.99],
    ["1.299,99 €", 1299.99],
    ["12,5", 12.5],
    ["1,299", 1299],
    ["1 234 567", 1234567],
    ["-3.5%", -3.5],
    ["Price: 42 USD", 42],
    ["1.000.000", 1000000],
  ])("number %s", async (input, expected) => {
    expect(await transform(input, "number")).toBe(expected);
  });

  test("number with explicit decimal separator and integer", async () => {
    expect(await transform("1.299", { number: { decimal: "," } })).toBe(1299);
    expect(await transform("1,299", { number: { decimal: "," } })).toBe(1.299);
    expect(await transform("7.9", "integer")).toBe(7);
  });

  test("unparsable values become missing with a warning diagnostic", async () => {
    const report = await runWithReport(
      {
        name: "t",
        source: { type: "json", url: "https://t.test/" },
        extract: { const: "N/A", transform: "number", default: 0 },
        example: 0,
      },
      { fetch },
    );
    expect(report.data).toBe(0);
    expect(report.diagnostics.map((d) => d.code)).toEqual(["UNPARSABLE_VALUE", "DEFAULT_USED"]);
  });

  test("string transforms", async () => {
    expect(await transform("  Hello   World ", ["collapseWhitespace", "lowercase"])).toBe(
      "hello world",
    );
    expect(await transform(" x ", ["trim", "uppercase"])).toBe("X");
    expect(await transform("<p>a <b>b</b></p>", "stripTags")).toBe("a b");
    expect(await transform(12, "string")).toBe("12");
  });

  test("regex extraction, groups, and replace", async () => {
    expect(await transform("SKU: AB-123", { regex: "SKU: ([A-Z]+)-(\\d+)" })).toBe("AB");
    expect(await transform("SKU: AB-123", { regex: "SKU: ([A-Z]+)-(\\d+)", group: 2 })).toBe("123");
    expect(await transform("SKU: AB-123", { regex: "(?<code>\\d+)", group: "code" })).toBe("123");
    expect(await transform("a1 b2 c3", { regex: "[a-z](\\d)", all: true })).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(await transform("no match", { regex: "\\d+" })).toBeNull();
    expect(await transform("a-b-c", { replace: "-", with: "/" })).toBe("a/b/c");
    expect(await transform("John Smith", { replace: "(\\w+) (\\w+)", with: "$2, $1" })).toBe(
      "Smith, John",
    );
  });

  test("split, join, slice and array steps", async () => {
    expect(await transform("a, b,,c", { split: "," })).toEqual(["a", "b", "c"]);
    expect(await transform(["a", "b", "c"], { join: " | " })).toBe("a | b | c");
    expect(await transform([1, 2, 3, 4], { slice: [1, 3] })).toEqual([2, 3]);
    expect(await transform([null, "", "x", "x", "y"], ["compact", "unique"])).toEqual(["x", "y"]);
    expect(await transform([[1], [2, [3]]], "flatten")).toEqual([1, 2, [3]]);
    expect(await transform([1, 2, 3], ["reverse", "first"])).toBe(3);
    expect(await transform([1, 2, 3], "last")).toBe(3);
    expect(await transform([1, 2, 3], "length")).toBe(3);
    expect(await transform("héllo", "length")).toBe(5);
  });

  test("scalar steps map over arrays element-wise", async () => {
    expect(await transform([" $1 ", "$2.50", "free"], "number")).toEqual([1, 2.5, null]);
    expect(await transform(["A", "B"], "lowercase")).toEqual(["a", "b"]);
  });

  test("booleans", async () => {
    expect(await transform(["yes", "No", "1", "off", "maybe"], "boolean")).toEqual([
      true,
      false,
      true,
      false,
      null,
    ]);
  });

  test("dates", async () => {
    expect(await transform("2024-05-06T07:08:09Z", "date")).toBe("2024-05-06T07:08:09.000Z");
    expect(await transform("Mon, 06 May 2024 07:08:09 GMT", "date")).toBe(
      "2024-05-06T07:08:09.000Z",
    );
    expect(await transform(1714979289, "date")).toBe("2024-05-06T07:08:09.000Z");
    expect(await transform("1714979289000", "date")).toBe("2024-05-06T07:08:09.000Z");
    expect(await transform("06/05/2024", { date: { picture: "[D01]/[M01]/[Y0001]" } })).toBe(
      "2024-05-06T00:00:00.000Z",
    );
    expect(await transform(1714979289, { date: { unit: "ms" } })).toBe("1970-01-20T20:22:59.289Z");
  });

  test("json, url, map and jsonata", async () => {
    expect(await transform('{"a":[1]}', "json")).toEqual({ a: [1] });
    expect(await transform("{a: 1, 'b': [2,],}", "json")).toEqual({ a: 1, b: [2] });
    expect(await transform("/x", "url")).toBe("https://t.test/x");
    expect(await transform("../y", { url: { base: "https://b.test/a/b/" } })).toBe(
      "https://b.test/a/y",
    );
    expect(await transform("InStock", { map: { InStock: true, OutOfStock: false } })).toBe(true);
    expect(await transform("Weird", { map: { InStock: true }, default: "unknown" })).toBe(
      "unknown",
    );
    expect(await transform([1, 2, 3], { jsonata: "$sum($) * 2" })).toBe(12);
  });
});

test("stripTags separates block-level elements", async () => {
  const result = await run(
    {
      name: "strip",
      source: { type: "json", url: "https://x.example/" },
      extract: { path: "/html", transform: "stripTags" },
      example: "",
    },
    {
      fetch: async () =>
        new Response(
          JSON.stringify({
            html: "<p>Build <b>it</b>.</p><ul><li>Python</li><li>SQL</li></ul>a<br>b",
          }),
          {
            headers: { "content-type": "application/json" },
          },
        ),
    },
  );
  expect(result).toBe("Build it. Python SQL a b");
});
