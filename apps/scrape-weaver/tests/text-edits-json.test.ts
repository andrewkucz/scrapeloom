import { describe, expect, it } from "vite-plus/test";
import { setTop } from "../src/lib/builder.ts";
import { applyEdits, deepEqual, diffEdits, editedValue, type Path } from "../src/lib/textEdits.ts";
import { describeTextEdits } from "./text-edit-cases.ts";

describe("editing JSON", () => describeTextEdits("json"));

describe("JSON layout", () => {
  const text = `{
\t"name": "shop",   "x-note": 12345678901234567890,
\t"source": { "type": "html", "url": "https://a.example" },
\t"extract": {
\t\t"fields": {
\t\t\t"title": { "css": "h1" },
\t\t\t"price": {"css":".price","transform":["trim" , "number"]}
\t\t}
\t}
}`;

  it("is kept around an edit", () => {
    const set = (path: Path, value: unknown, from: string, to: string) =>
      expect(applyEdits(text, "json", [{ op: "set", path, value }])).toBe(text.replace(from, to));
    set(["name"], "store", '"shop"', '"store"');
    set(["extract", "fields", "title", "attr"], "id", '"css": "h1"', '"css": "h1", "attr": "id"');
    set(
      ["extract", "fields", "url"],
      { css: "a" },
      '"number"]}',
      '"number"]},\n\t\t\t"url": {\n\t\t\t\t"css": "a"\n\t\t\t}',
    );
    set(["extract", "fields", "price", "transform", 1], "integer", '"number"', '"integer"');
    expect(applyEdits(text, "json", [{ op: "remove", path: ["extract", "fields", "title"] }])).toBe(
      text.replace('"title": { "css": "h1" },\n\t\t\t', ""),
    );
    // Numbers JavaScript cannot hold exactly survive, because they are never rewritten.
    expect(applyEdits(text, "json", [setTop("name", "b")])).toContain("12345678901234567890");
  });

  it("edits the last of duplicate keys, which is the one that counts", () => {
    const twice = '{"name":"a","name":"b"}';
    expect(applyEdits(twice, "json", [setTop("name", "c")])).toBe('{"name":"a","name":"c"}');
    // Removing it would bring the first one back.
    expect(applyEdits(twice, "json", [{ op: "remove", path: ["name"] }])).toBeUndefined();
  });

  it("keeps Windows line endings and one-line documents", () => {
    const next = applyEdits('{\r\n  "name": "a"\r\n}\r\n', "json", [setTop("example", [1])])!;
    expect(next).toBe('{\r\n  "name": "a",\r\n  "example": [\r\n    1\r\n  ]\r\n}\r\n');
    expect(
      applyEdits('{"extract":{}}', "json", [
        { op: "set", path: ["extract", "fields"], value: { a: { css: "b" } } },
      ]),
    ).toBe('{"extract":{"fields":{"a":{"css":"b"}}}}');
  });
});

it("diffs to the smallest edits", () => {
  const before = { css: "a", transform: "trim", fields: { x: { css: "b" }, y: { css: "c" } } };
  const after = { css: "a", attr: "href", fields: { x: { css: "b" }, y: { css: "d" } } };
  const edits = diffEdits(["e"], before, after);
  expect(edits.map((e) => `${e.op} ${e.path.join("/")}`).sort()).toEqual([
    "remove e/transform",
    "set e/attr",
    "set e/fields/y/css",
  ]);
  expect(Object.keys(editedValue({ e: before }, edits) as object)).toEqual(["e"]);
  expect(editedValue({ e: before }, edits)).toEqual({ e: after });
  // A change of order is a change, although the values are equal.
  const swapped = { ...before, fields: { y: { css: "c" }, x: { css: "b" } } };
  const reordered = editedValue({ e: before }, diffEdits(["e"], before, swapped));
  expect(JSON.stringify(reordered)).toBe(JSON.stringify({ e: swapped }));
});

it("compares values", () => {
  expect(deepEqual({ a: [1, { b: null }], c: 1 }, { c: 1, a: [1, { b: null }] })).toBe(true);
  expect(deepEqual({ a: undefined }, { b: 1 })).toBe(false);
  expect(deepEqual([1], { 0: 1 })).toBe(false);
});
