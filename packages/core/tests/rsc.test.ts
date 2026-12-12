import { describe, expect, test } from "vite-plus/test";
import { parseFlight, run, ScraperSourceError, type ScraperDefinition } from "../src/index.ts";
import { fixtureFetch, html, nextFlightHtml, text, failure } from "./helpers.ts";

/** Builds a Flight `T` (text) row: `<id>:T<hex byte length>,<text>` (no trailing newline). */
const textRow = (id: string, value: string) =>
  `${id}:T${new TextEncoder().encode(value).byteLength.toString(16)},${value}`;

// A React 19 / Next.js 15 style payload: symbols, client references, lazy
// element references ($L), promise references ($@), plain references ($),
// and a text row.
const payload = [
  '1:"$Sreact.fragment"\n',
  '2:I[4707,["177","static/chunks/app/layout-1.js"],"default"]\n',
  '3:I[9275,["931","static/chunks/app/page-2.js"],"ProductCard"]\n',
  '4:{"name":"Widget","price":19.99,"sku":"W-1","reviews":"$@5","when":"$D2024-01-01T00:00:00.000Z"}\n',
  '5:[{"rating":5,"text":"Great"},{"rating":3,"text":"OK"}]\n',
  textRow("6", "A long description with ünïcode"),
  '7:["$","section","s1",{"className":"related","children":["$","$L3",null,{"product":{"name":"Gadget","price":5,"sku":"G-1"}}]}]\n',
  '0:["$","$1","c",{"children":["$","html",null,{"lang":"en","children":["$","body",null,{"children":["$","$L2",null,{"children":[["$","main",null,{"children":["$","$L3",null,{"product":"$4","description":"$6"}]}],"$L7"]}]}]}]}]\n',
].join("");

const page = nextFlightHtml(payload.slice(0, 100), payload.slice(100, 400), payload.slice(400));

// Next.js ≥14 can push binary rows as base64 (`[3, "<base64>"]`).
const binaryPage = `<html><body><script>self.__next_f.push([0])</script><script>self.__next_f.push(${JSON.stringify(
  [3, Buffer.from('0:{"greeting":"hello from binary"}\n').toString("base64")],
)})</script></body></html>`;

const { fetch, calls } = fixtureFetch({
  "https://next.test/p/w-1": html(page),
  "https://next.test/binary": html(binaryPage),
  "https://next.test/p/w-1?_rsc=1": text(payload, "text/x-component"),
  "https://next.test/plain": html("<html><body><h1>No RSC</h1></body></html>"),
  "https://next.test/broken": html("<script>self.__next_f.push([1, notJson])</script>"),
});

function rsc(
  url: string,
  selector: Omit<Extract<ScraperDefinition["source"], { type: "rsc" }>, "type" | "url"> = {},
  extract: ScraperDefinition["extract"] = {},
) {
  return run(
    { name: "rsc", source: { type: "rsc", url, ...selector }, extract, example: null },
    { fetch },
  );
}

describe("rsc source", () => {
  test("finds the first element props matching a JSONata predicate", async () => {
    const result = await rsc(
      "https://next.test/p/w-1",
      { match: "$exists(product.sku)" },
      {
        fields: {
          name: { jsonata: "product.name" },
          price: { jsonata: "product.price" },
          when: { jsonata: "product.when" },
          ratings: { jsonata: "product.reviews.rating", all: true },
          description: { jsonata: "description" },
        },
      },
    );
    expect(result).toEqual({
      name: "Widget",
      price: 19.99,
      when: "2024-01-01T00:00:00.000Z",
      ratings: [5, 3],
      description: "A long description with ünïcode",
    });
  });

  test("selects every match with all, across lazily referenced chunks", async () => {
    expect(
      await rsc(
        "https://next.test/p/w-1",
        { match: "$exists(product.sku)", all: true },
        { jsonata: "product.sku" },
      ),
    ).toEqual(["W-1", "G-1"]);
  });

  test("elements expose tag names, client component names, and module references", async () => {
    const elements = (await rsc("https://next.test/p/w-1", { select: "elements" })) as {
      type: string;
      key: string | null;
      module?: unknown;
    }[];
    expect(elements.map((element) => element.type)).toEqual([
      "react.fragment",
      "html",
      "body",
      "default",
      "main",
      "section",
      "ProductCard",
      "ProductCard",
    ]);
    expect(elements.find((element) => element.type === "ProductCard")).toMatchObject({
      module: { id: "9275", name: "ProductCard", chunks: ["931", "static/chunks/app/page-2.js"] },
    });
    const card = await rsc(
      "https://next.test/p/w-1",
      { select: "elements", match: "type = 'ProductCard'" },
      { jsonata: "props.product.name" },
    );
    expect(card).toBe("Widget");
  });

  test("payload, root and chunks selections", async () => {
    const payloadValue = (await rsc("https://next.test/p/w-1")) as {
      root: { type: string };
      chunks: Record<string, unknown>;
    };
    expect(payloadValue.root.type).toBe("react.fragment");
    expect(Object.keys(payloadValue.chunks).sort()).toEqual(["0", "1", "4", "5", "7"]);
    expect(
      await rsc("https://next.test/p/w-1", { select: "chunks" }, { jsonata: "`5`.text" }),
    ).toEqual(["Great", "OK"]);
  });

  test("decodes standalone text/x-component responses", async () => {
    const result = await run(
      {
        name: "standalone",
        source: {
          type: "rsc",
          url: "https://next.test/p/w-1?_rsc=1",
          mode: "standalone",
          match: "$exists(product.sku)",
        },
        extract: { jsonata: "product.name" },
        example: "",
      },
      { fetch },
    );
    expect(result).toBe("Widget");
    const call = calls.find((c) => c.url.endsWith("_rsc=1"))!;
    expect(call.headers.get("rsc")).toBe("1");
    expect(call.headers.get("accept")).toContain("text/x-component");
  });

  test("supports base64 binary rows", async () => {
    expect(await rsc("https://next.test/binary", { select: "root" })).toEqual({
      greeting: "hello from binary",
    });
  });

  test("errors: no Flight data, malformed pushes", async () => {
    const missing = await failure(rsc("https://next.test/plain"));
    expect(missing).toBeInstanceOf(ScraperSourceError);
    expect(missing.code).toBe("DATA_NOT_FOUND");
    const broken = await failure(rsc("https://next.test/broken"));
    expect(broken.code).toBe("PARSE_FAILED");
  });

  test("`from: rsc` combines RSC data with HTML extraction", async () => {
    const result = await run(
      {
        name: "mixed",
        source: { type: "html", url: "https://next.test/p/w-1" },
        extract: {
          fields: {
            title: { css: "title" },
            price: { from: { rsc: { match: "$exists(product.sku)" } }, jsonata: "product.price" },
            componentCount: { from: "rsc", jsonata: "$count(elements)" },
          },
        },
        example: {},
      },
      { fetch },
    );
    expect(result).toEqual({ title: "RSC", price: 19.99, componentCount: 8 });
  });

  test("parseFlight works on HTML and on raw Flight text", () => {
    expect(parseFlight(page)?.props.length).toBe(8);
    expect(parseFlight(payload)?.elements.length).toBe(8);
    expect(parseFlight("<html><body>none</body></html>")).toBeUndefined();
  });
});
