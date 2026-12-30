import { inspect } from "@scrapeloom/core";
import { describe, expect, it } from "vite-plus/test";
import { originOf } from "../src/lib/origin.ts";

const origins = async (content: string, url: string, inspected: "page" | "response") => {
  const { suggestions } = await inspect({ content, url });
  return suggestions.map(({ definition }) => originOf(definition, inspected));
};

describe("where a suggestion comes from", () => {
  it("names what is in a page", async () => {
    const found = await origins(
      `<html><head><title>Lamp</title>
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Lamp"}</script>
      <script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"id":1}},"page":"/"}</script>
      <script>window.__INITIAL_STATE__ = {"cart":{"items":[1,2]}}</script></head><body></body></html>`,
      "https://shop.example/lamp",
      "page",
    );
    expect(found.map((origin) => origin.label)).toEqual([
      "JSON-LD",
      "Next.js data",
      "Script data",
      "Meta tags",
    ]);
    expect(found[1]!.facts).toEqual([
      ["Request", "GET https://shop.example/lamp"],
      ["Found in", '<script id="__NEXT_DATA__">'],
      ["Path", "/props/pageProps"],
      ["Needs a browser", "No, it is in what the server sends"],
    ]);
    expect(found[2]!.facts[1]![1]).toContain("__INITIAL_STATE__");
  });

  it("tells a JSON response from an endpoint behind a page", async () => {
    const url = "https://api.example/items";
    const [origin] = await origins('[{"a":1},{"a":2}]', url, "response");
    expect(origin!.label).toBe("JSON response");

    const definition = {
      name: "x",
      source: { type: "json" as const, url },
      extract: {},
      example: null,
    };
    expect(originOf(definition, "page").label).toBe("Data endpoint");
    const { facts } = originOf(definition, "captured");
    expect(facts.at(-1)![1]).toMatch(/^Not known yet/);
  });

  it("shows both requests when an endpoint is reached through the page", () => {
    const origin = originOf(
      {
        name: "x",
        source: { type: "html", url: "https://shop.example/" },
        extract: {
          follow: { type: "json", url: "https://shop.example/_next/data/{id}/index.json" },
          extract: { path: "/pageProps" },
        },
        example: null,
      },
      "page",
    );
    expect(origin.label).toBe("Data endpoint");
    expect(origin.facts[1]).toEqual([
      "Then",
      "GET https://shop.example/_next/data/{id}/index.json",
    ]);
  });
});
