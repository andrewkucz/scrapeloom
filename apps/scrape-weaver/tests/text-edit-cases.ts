import { expect, it } from "vite-plus/test";
import type { DefinitionFormat } from "../server/types.ts";
import { setTop } from "../src/lib/builder.ts";
import { toText } from "../src/lib/definitionText.ts";
import {
  applyEdits,
  diffEdits,
  type Edit,
  editedValue,
  getAt,
  isObject,
  parseText,
} from "../src/lib/textEdits.ts";
import { definitions, extractors } from "./definition-samples.ts";

/** What must hold for edits in either format. Each format has its own test file, so they run in parallel. */
export function describeTextEdits(format: DefinitionFormat): void {
  it.each(definitions)("changes nothing in %s without an edit", (_, definition) => {
    const text = toText(definition, format);
    expect(applyEdits(text, format, [])).toBe(text);
    expect(diffEdits([], definition, structuredClone(definition))).toEqual([]);
    // Setting a part to what it already is leaves the text as it was, too.
    for (const { path, extractor } of extractors(definition.extract, ["extract"])) {
      expect(applyEdits(text, format, [{ op: "set", path, value: extractor }])).toBe(text);
    }
  });

  it.each(definitions)("edits one part of %s and leaves the rest", (_, definition) => {
    const text = toText(definition, format);
    for (const { path } of extractors(definition.extract, ["extract"])) {
      const next = applyEdits(text, format, [{ op: "set", path, value: { css: "h1.new" } }])!;
      // The result is exactly what writing the edited definition from scratch gives.
      expect(next).toBe(
        toText(editedValue(definition, [{ op: "set", path, value: { css: "h1.new" } }]), format),
      );
      const back = applyEdits(next, format, [{ op: "set", path, value: getAt(definition, path) }])!;
      expect(back).toBe(text);
    }
  });

  it.each(definitions)("renames, moves and removes the fields of %s", (_, definition) => {
    const text = toText(definition, format);
    for (const { path, extractor } of extractors(definition.extract, ["extract"])) {
      if (!isObject(extractor.fields)) continue;
      const names = Object.keys(extractor.fields);
      const at = [...path, "fields"];
      for (const [i, name] of names.entries()) {
        const run = (edit: Edit) => {
          const next = applyEdits(text, format, [edit])!;
          expect(next).toBe(toText(editedValue(definition, [edit]), format));
          return Object.keys(getAt(parseText(next, format), at) as object);
        };
        expect(run({ op: "rename", path: [...at, name], to: "x y/z" })).toEqual(
          names.with(i, "x y/z"),
        );
        expect(run({ op: "remove", path: [...at, name] })).toEqual(names.toSpliced(i, 1));
        const order = run({ op: "move", path: [...at, name], to: 0 });
        expect(order).toEqual([name, ...names.toSpliced(i, 1)]);
      }
      if (names.length > 1) {
        const taken: Edit = { op: "rename", path: [...at, names[0]!], to: names[1]! };
        expect(applyEdits(text, format, [taken])).toBeUndefined();
      }
    }
  });

  it("creates missing parents, and refuses to replace something else with one", () => {
    const text = toText({ name: "a" }, format);
    const edit: Edit = { op: "set", path: ["extract", "fields", "t"], value: { css: "h1" } };
    expect(parseText(applyEdits(text, format, [edit])!, format)).toEqual({
      name: "a",
      extract: { fields: { t: { css: "h1" } } },
    });
    expect(applyEdits(toText({ extract: "h1" }, format), format, [edit])).toBeUndefined();
  });

  it("never touches text that does not parse", () => {
    const broken = format === "json" ? '{ "name": ' : "name: [a\nb: }";
    expect(applyEdits(broken, format, [setTop("name", "x")])).toBeUndefined();
    expect(applyEdits("", format, [{ op: "remove", path: ["name"] }])).toBeUndefined();
  });

  it("handles names that mean something to JavaScript", () => {
    const text = '{"extract":{"fields":{"constructor":{"css":"a"},"toString":{"css":"b"}}}}';
    const at = ["extract", "fields"];
    expect(getAt(JSON.parse(text), [...at, "valueOf"])).toBeUndefined();
    const next = applyEdits(text, format, [
      { op: "set", path: [...at, "__proto__"], value: { css: "c" } },
      { op: "rename", path: [...at, "constructor"], to: "hasOwnProperty" },
    ])!;
    expect(Object.keys(getAt(parseText(next, format), at) as object)).toEqual([
      "hasOwnProperty",
      "toString",
      "__proto__",
    ]);
  });
}
