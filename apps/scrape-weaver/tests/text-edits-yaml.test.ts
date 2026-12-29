import { describe, expect, it } from "vite-plus/test";
import { setTop } from "../src/lib/builder.ts";
import {
  applyEdits,
  type Edit,
  editedValue,
  getAt,
  type JsonObject,
  parseText,
  type Path,
} from "../src/lib/textEdits.ts";
import { describeTextEdits } from "./text-edit-cases.ts";

describe("editing YAML", () => describeTextEdits("yaml"));

describe("YAML layout", () => {
  const text = `# My scraper
name: shop # the name

source:
  type: html
  url: "https://a.example"

extract:
  fields:
    # The product's title
    title: { css: h1 }
    price:
      css: .price # in euros
      transform:
        - trim
        - number
`;

  it("keeps comments, quotes and blank lines", () => {
    const edit = (path: Path, value: unknown) =>
      applyEdits(text, "yaml", [{ op: "set", path, value }]);
    expect(edit(["name"], "store")).toBe(text.replace("name: shop", "name: store"));
    expect(edit(["source", "url"], "https://b.example")).toBe(
      text.replace("https://a.example", "https://b.example"),
    );
    expect(edit(["extract", "fields", "price", "css"], ".cost")).toBe(
      text.replace("css: .price", "css: .cost"),
    );
    expect(edit(["extract", "fields", "title", "attr"], "id")).toBe(
      text.replace("{ css: h1 }", "{ css: h1, attr: id }"),
    );
    expect(
      applyEdits(text, "yaml", [
        { op: "rename", path: ["extract", "fields", "price"], to: "cost" },
      ]),
    ).toBe(text.replace("price:\n", "cost:\n"));
  });

  it("keeps the indentation in use", () => {
    for (const text of [
      "name: a\nextract:\n    fields:\n        t:\n            transform:\n                - trim\n",
      "name: a\nextract:\n  transform:\n  - trim\n  - number\n",
      "name: a\nsource: {type: html, url: x}\n",
      "name: a\nsource: { type: html, url: x }\n",
    ]) {
      expect(applyEdits(text, "yaml", [setTop("name", "b")])).toBe(
        text.replace("name: a", "name: b"),
      );
    }
  });

  const shared = `name: shop
base: &base
  type: html
  url: https://a.example
source:
  <<: *base
  pagination: &pages { type: next }
extract:
  fields:
    a: &price { css: .a }
    b: *price
x-pages: *pages
`;
  const before = parseText(shared, "yaml") as JsonObject;

  it("reads aliases and merge keys as a run does", () => {
    expect(getAt(before, ["source", "url"])).toBe("https://a.example");
  });

  it("keeps shared parts when an edit does not touch them", () => {
    const next = applyEdits(shared, "yaml", [setTop("name", "store")])!;
    expect(next).toBe(shared.replace("shop", "store"));
  });

  it.each<[string, Edit]>([
    ["the anchor", { op: "set", path: ["extract", "fields", "a", "css"], value: ".x" }],
    ["the alias", { op: "set", path: ["extract", "fields", "b", "css"], value: ".x" }],
    ["a merged key", { op: "remove", path: ["source", "url"] }],
    ["an anchored part", { op: "remove", path: ["extract", "fields", "a"] }],
  ])("changes only one place when editing %s", (_, edit) => {
    const next = applyEdits(shared, "yaml", [edit]);
    expect(next).toBeDefined();
    expect(parseText(next!, "yaml")).toEqual(editedValue(before, [edit]));
  });

  it("refuses recursive aliases", () => {
    expect(applyEdits("name: a\nx: &x [*x]\n", "yaml", [setTop("name", "b")])).toBeUndefined();
  });
});
