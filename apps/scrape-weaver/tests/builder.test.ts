import { validateDefinition } from "@scrapeloom/core";
import { describe, expect, it } from "vite-plus/test";
import {
  addFallback,
  addField,
  addInput,
  addQueryVariable,
  addStep,
  anyPageEdits,
  duplicateField,
  fieldNameProblem,
  fieldResult,
  formatLiteral,
  inputFromUrlPart,
  issuesAt,
  methodOf,
  onePageEdits,
  otherExtractorKeys,
  otherInputKeys,
  otherSourceKeys,
  otherTopKeys,
  parseLiteral,
  readInputs,
  readSteps,
  reconcileIds,
  removeFallback,
  removeInput,
  removeVariable,
  renameInput,
  reportPath,
  sameExtraction,
  setDescription,
  setInputRequired,
  setInputType,
  setMethod,
  setMissing,
  setPaginationType,
  setPaginationVariable,
  setReference,
  setReturns,
  setTake,
  toPointer,
} from "../src/lib/builder.ts";
import { followExamples } from "../src/components/InputsForm.tsx";
import { parameterizeUrl, toText } from "../src/lib/definitionText.ts";
import {
  applyEdits,
  type Edit,
  editedValue,
  getAt,
  type JsonObject,
  parseText,
} from "../src/lib/textEdits.ts";
import { definitions, extractors, FORMATS } from "./definition-samples.ts";

/** Applies edits to the text and to the value, and checks they agree. */
function apply(definition: unknown, edits: readonly Edit[]): JsonObject {
  const expected = editedValue(definition, edits);
  for (const format of FORMATS) {
    const next = applyEdits(toText(definition, format), format, edits);
    expect(next, `${format}: ${JSON.stringify(edits)}`).toBeDefined();
    expect(parseText(next!, format)).toEqual(expected);
  }
  return expected as JsonObject;
}

describe("reading definitions", () => {
  it.each(definitions)("accounts for every key of %s", (_, definition) => {
    // Each key is either a control or listed as advanced; none is silently hidden.
    const top = ["name", "description", "inputs", "exampleInputs", "source", "extract"];
    expect([...otherTopKeys(definition), ...top].sort()).toEqual(
      expect.arrayContaining(Object.keys(definition).sort()),
    );
    for (const { extractor } of extractors(definition.extract, [])) {
      const method = methodOf(extractor);
      const shown = [
        ...(method && method !== "context" ? [method] : []),
        "from",
        "value",
        "attr",
        "all",
        "fields",
        "filter",
        "transform",
        "default",
        "missing",
      ];
      const other = otherExtractorKeys(extractor);
      for (const key of Object.keys(extractor)) {
        expect(other.includes(key) || shown.includes(key), key).toBe(true);
      }
      for (const key of [
        "let",
        "extract",
        "x-note",
        "resolveUrls",
        "merge",
        "if",
        "pipe",
        "$ref",
      ]) {
        if (key in extractor) expect(other).toContain(key);
      }
    }
  });

  it("lists unusual parts as advanced", () => {
    expect(otherExtractorKeys({ css: "a", "x-by": 1, let: {}, from: { embedded: {} } })).toEqual([
      "x-by",
      "let",
      "from",
    ]);
    expect(otherExtractorKeys({ css: "a", attr: "href", value: "text" })).toContain("attr");
    expect(otherExtractorKeys({ css: "a", value: "colour", all: "yes", missing: "??" })).toEqual([
      "value",
      "all",
      "missing",
    ]);
    expect(otherExtractorKeys({ css: "a", default: 1, missing: "omit" })).toEqual(["missing"]);
    expect(methodOf({ css: "a", path: "/a" })).toBeNull();
    expect(methodOf({ css: 5 })).toBeNull();
    expect(methodOf("h1")).toBeNull();
    expect(otherSourceKeys({ type: "json", url: "", format: "ndjson", pagination: {} })).toEqual([
      "format",
    ]);
    expect(
      otherInputKeys({
        inputs: { type: "object", properties: { a: {} }, additionalProperties: false },
        exampleInputs: { a: 1, b: 2 },
      }),
    ).toEqual({ schema: ["additionalProperties"], examples: ["b"] });
    const steps = readSteps({ transform: ["trim", { map: {} }, { replace: "a", with: "" }] }, []);
    expect(steps.map((step) => step.kind)).toEqual(["trim", null, "replace"]);
    expect(readSteps({ transform: { regex: "a", all: true } }, [])[0]!.kind).toBeNull();
    expect(readSteps({ transform: { date: { unit: "s" } } }, [])[0]!.kind).toBe("date");
  });

  it("round-trips literals", () => {
    for (const value of ["", "a b", "12", "true", '"', 12, 1.5, true, null, [], { a: 1 }]) {
      expect(parseLiteral(formatLiteral(value))).toEqual(value);
    }
  });
});

describe("fields", () => {
  const root = { extract: { fields: { a: { css: ".a", attr: "href" }, b: { css: ".b" } } } };
  const at = ["extract", "fields", "a"];
  const a = root.extract.fields.a as JsonObject;
  const field = (edits: Edit[]) => getAt(apply(root, edits), at) as JsonObject;

  it("adds, names and duplicates them", () => {
    const added = addField(["extract"], root.extract, "markup");
    expect(Object.keys(getAt(apply(root, added.edits), ["extract", "fields"]) as object)).toEqual([
      "a",
      "b",
      "field",
    ]);
    const copy = duplicateField(["extract"], root.extract.fields, "a");
    const next = getAt(apply(root, copy.edits), ["extract", "fields"]) as JsonObject;
    expect(Object.keys(next)).toEqual(["a", "a2", "b"]);
    expect(next.a2).toEqual(a);
    expect(fieldNameProblem("", ["b"])).toBeDefined();
    expect(fieldNameProblem("b", ["b"])).toBeDefined();
    expect(fieldNameProblem("bb", ["b"])).toBeUndefined();
  });

  it("changes what is taken, returned and done when missing", () => {
    expect(field(setTake(at, a, "value:html"))).toEqual({ css: ".a", value: "html" });
    expect(field(setTake(at, a, "value:text"))).toEqual({ css: ".a" });
    expect(field(setReturns(at, a, "objects", "markup", root))).toEqual({
      css: ".a",
      all: true,
      fields: {},
    });
    expect(field(setReturns(at, a, "list", "markup", root))).toEqual({ ...a, all: true });
    expect(field(setMissing(at, a, "omit"))).toEqual({ ...a, missing: "omit" });
    expect(field(setMissing(at, { ...a }, "default"))).toEqual({ ...a, default: "" });
  });

  it("changes how a value is found, keeping the rest", () => {
    const rich = { css: ".a", attr: "href", transform: "url", "x-note": 1, default: "" };
    const next = apply({ e: rich }, setMethod(["e"], rich, "xpath")).e as JsonObject;
    expect(JSON.stringify(next)).toBe(
      JSON.stringify({ xpath: "", transform: "url", "x-note": 1, default: "" }),
    );
    const meta = apply({ e: rich }, setReference(["e"], rich, "metadata", "markup", {})).e;
    expect(meta).toEqual({
      from: "metadata",
      path: "/",
      transform: "url",
      "x-note": 1,
      default: "",
    });
  });

  it("wraps and unwraps fallbacks", () => {
    const rich = { css: ".a", attr: "href", all: true, transform: "url", "x-note": 1 };
    const wrapped = apply({ e: rich }, addFallback(["e"], rich, "markup")).e as JsonObject;
    expect(wrapped).toEqual({
      first: [{ css: ".a", attr: "href", all: true }, { css: "" }],
      all: true,
      transform: "url",
      "x-note": 1,
    });
    expect(apply({ e: wrapped }, removeFallback(["e"], wrapped, 1)).e).toEqual(rich);
    // An alternative with steps of its own cannot be merged into the field's.
    const own = { first: [{ css: "a", transform: "trim" }, { css: "b" }], transform: "url" };
    expect(apply({ e: own }, removeFallback(["e"], own, 1)).e).toEqual({
      first: [{ css: "a", transform: "trim" }],
      transform: "url",
    });
  });

  it("adds clean-up steps to none, one or several", () => {
    let e: JsonObject = { css: "a" };
    for (const [step, expected] of [
      ["trim", "trim"],
      [{ split: "," }, ["trim", { split: "," }]],
      ["compact", ["trim", { split: "," }, "compact"]],
    ]) {
      e = apply({ e }, addStep(["e"], e, step)).e as JsonObject;
      expect(e.transform).toEqual(expected);
    }
  });

  it("keeps row ids through renames and moves", () => {
    let id = 0;
    const next = () => ++id;
    const start = reconcileIds([], ["a", "b", "c"], next);
    const ids = (names: string[]) => reconcileIds(start, names, next).map((row) => row.id);
    expect(ids(["a", "title", "c"])).toEqual([1, 2, 3]);
    expect(ids(["c", "a", "b"])).toEqual([3, 1, 2]);
    expect(ids(["a", "c"])).toEqual([1, 3]);
    expect(ids(["a", "b", "c", "d"])).toEqual([1, 2, 3, 4]);
    // An integer-like name jumps to the front of a JavaScript object.
    expect(ids(["1", "a", "b"])).toEqual([3, 1, 2]);
  });
});

describe("the address and inputs", () => {
  const literal = {
    name: "s",
    source: { type: "html", url: "https://a.example/search?q=red+shoes&sort=new" },
    extract: { fields: {} },
    example: null,
  };

  it("makes the address an input and back, keeping other inputs", () => {
    const other = apply(literal, addInput(literal, "token", { type: "string" }, "t"));
    const any = apply(other, anyPageEdits(other));
    expect(any.source).toEqual({ type: "html", url: "{+url}" });
    expect(any.exampleInputs).toEqual({ token: "t", url: literal.source.url });
    expect(getAt(any, ["inputs", "required"])).toEqual(["token", "url"]);
    expect(validateDefinition(any)).toEqual([]);
    expect(apply(any, onePageEdits(any))).toEqual(other);
    // An input that something else reads stays.
    const used = { ...any, extract: { jsonata: "$inputs.url" } };
    expect(getAt(apply(used, onePageEdits(used)), ["inputs", "properties", "url"])).toBeDefined();
    const text = toText(literal, "json");
    expect(parseText(parameterizeUrl(text, "json")!, "json")).toEqual(
      apply(literal, anyPageEdits(literal)),
    );
    expect(parameterizeUrl(parameterizeUrl(text, "json")!, "json")).toBeUndefined();
  });

  it("turns part of the address into an input", () => {
    const { url } = literal.source;
    const start = url.indexOf("red");
    const made = inputFromUrlPart(literal, start, start + "red+shoes".length)!;
    const next = apply(literal, made.edits);
    expect(made.name).toBe("q");
    expect(getAt(next, ["source", "url"])).toBe("https://a.example/search?q={q}&sort=new");
    expect(next.exampleInputs).toEqual({ q: "red shoes" });
    expect(validateDefinition(next)).toEqual([]);
    expect(inputFromUrlPart(next, 0, url.length)).toBeUndefined();
  });

  it("renames, retypes and removes inputs everywhere", () => {
    const definition = {
      inputs: {
        type: "object",
        properties: { id: { type: "string", pattern: "^\\d+$" }, n: { type: "string" } },
        required: ["id"],
      },
      exampleInputs: { id: "42" },
      source: { type: "json", url: "https://a.example/{id}{?id,n}" },
    };
    const renamed = apply(definition, renameInput(definition, "id", "key"));
    expect(readInputs(renamed)[0]).toMatchObject({
      name: "key",
      required: true,
      example: "42",
      other: ["pattern"],
    });
    // `{?id}` is also the name of the parameter, so it is not touched.
    expect(getAt(renamed, ["source", "url"])).toBe("https://a.example/{key}{?id,n}");
    const typed = apply(definition, setInputType(definition, "id", "integer"));
    expect(typed.exampleInputs).toEqual({ id: 42 });
    const gone = apply(definition, removeInput(definition, "id"));
    expect(gone.inputs).toEqual({ type: "object", properties: { n: { type: "string" } } });
    expect(getAt(apply(gone, setInputRequired(gone, "n", true)), ["inputs", "required"])).toEqual([
      "n",
    ]);
  });

  it("clears an empty description", () => {
    expect(
      apply({ name: "a", description: "b" }, setDescription({ description: "b" }, "")),
    ).toEqual({ name: "a" });
  });
});

describe("pagination", () => {
  const paged = (url: string) => ({
    name: "s",
    source: { type: "html", url },
    extract: { css: "a", all: true },
    example: null,
  });

  it.each([
    ["https://a.example/list", "https://a.example/list{?page}"],
    ["https://a.example/list?sort=new#top", "https://a.example/list?sort=new{&page}#top"],
    ["https://a.example/list?page=2&sort=new", "https://a.example/list{?page}&sort=new"],
    ["https://a.example/list{?q}", "https://a.example/list{?q}{&page}"],
    ["https://a.example/{page}", "https://a.example/{page}"],
  ])("counts pages in %s", (from, to) => {
    expect(addQueryVariable(from, "page")).toBe(to);
  });

  it("removes a variable and keeps the query well formed", () => {
    expect(removeVariable("https://a.example/{?page}&sort=new", "page")).toBe(
      "https://a.example/?sort=new",
    );
    expect(removeVariable("https://a.example/{?q,page}", "page")).toBe("https://a.example/{?q}");
    expect(removeVariable("https://a.example/{?page}{&q}", "page")).toBe("https://a.example/{?q}");
  });

  it("switches between kinds without leaving anything behind", () => {
    const start = paged("https://a.example/list");
    const counted = apply(start, setPaginationType(start, "increment"));
    expect(counted.source).toEqual({
      type: "html",
      url: "https://a.example/list{?page}",
      pagination: { type: "increment", variable: "page", maxPages: 5 },
    });
    expect(validateDefinition(counted)).toEqual([]);
    const named = apply(counted, setPaginationVariable(counted, "p"));
    expect(getAt(named, ["source", "url"])).toBe("https://a.example/list{?p}");
    const next = apply(named, setPaginationType(named, "next"));
    expect(getAt(next, ["source", "url"])).toBe("https://a.example/list");
    expect(validateDefinition(next)).toEqual([]);
    expect(apply(next, setPaginationType(next, "none"))).toEqual(start);
  });

  it("keeps options it has no control for", () => {
    const start = {
      ...paged("https://a.example"),
      source: {
        type: "html",
        url: "https://a.example",
        pagination: { type: "next", next: { css: "a" }, stopWhen: { css: ".end" }, "x-a": 1 },
      },
    };
    const next = apply(start, setPaginationType(start, "increment"));
    expect(getAt(next, ["source", "pagination"])).toMatchObject({
      stopWhen: { css: ".end" },
      "x-a": 1,
    });
  });
});

describe("issues and results", () => {
  it("finds the issues of a part", () => {
    const issues = [
      { pointer: "/extract/fields/a~1b/css", message: "bad" },
      { pointer: "/extract/fields/a", message: "worse" },
    ];
    expect(toPointer(["extract", "fields", "a/b"])).toBe("/extract/fields/a~1b");
    expect(issuesAt(issues, ["extract", "fields", "a/b"])).toEqual([]);
    expect(issuesAt(issues, ["extract", "fields", "a/b"], { deep: true })).toEqual([issues[0]]);
    expect(issuesAt(issues, ["extract", "fields", "a"], { deep: true })).toEqual([issues[1]]);
  });

  it("finds a field's coverage and first value", () => {
    const stats = { missing: 0, defaulted: 0, omitted: 0, fallbacks: 0, coverage: 1 };
    const report = {
      data: { items: [{ "a b": null }, { "a b": "x" }] },
      fields: [{ path: 'items[]["a b"]', total: 2, found: 1, ...stats }],
    };
    expect(reportPath(["items", null, "a b"])).toBe('items[]["a b"]');
    expect(fieldResult(report, ["items", null, "a b"])).toMatchObject({ found: 1, sample: "x" });
    expect(fieldResult(report, ["items"])).toBeUndefined();
  });

  it("shows a result only while its field still reads the same thing", () => {
    const start: JsonObject = {
      name: "a",
      source: { type: "html", url: "https://a.example" },
      fragments: { money: { css: ".price" } },
      extract: {
        css: ".item",
        all: true,
        fields: { title: { css: "h2" }, price: { $ref: "#/fragments/money" } },
      },
    };
    const title = ["extract", "fields", "title"];
    const after = (path: string[], value: unknown) =>
      editedValue(start, [{ op: "set", path, value }]) as JsonObject;
    expect(sameExtraction(start, after(["name"], "b"), title)).toBe(true);
    expect(sameExtraction(start, after(["extract", "fields", "price"], {}), title)).toBe(true);
    expect(sameExtraction(start, after([...title, "css"], "h3"), title)).toBe(false);
    expect(sameExtraction(start, after(["extract", "css"], ".row"), title)).toBe(false);
    expect(sameExtraction(start, after(["source", "url"], "https://b.example"), title)).toBe(false);
    const price = ["extract", "fields", "price"];
    expect(sameExtraction(start, after(["fragments", "money", "css"], "b"), price)).toBe(false);
  });
});

describe("the run form", () => {
  const declared = (exampleInputs: Record<string, unknown>) => ({
    inputs: {
      type: "object" as const,
      properties: Object.fromEntries(
        Object.keys(exampleInputs).map((name) => [name, { type: "string" as const }]),
      ),
    },
    exampleInputs,
  });

  it("follows an example until something else is typed", () => {
    const [before, after] = [declared({ tag: "love" }), declared({ tag: "life" })];
    expect(followExamples({ tag: "love" }, before, after)).toEqual({ tag: "life" });
    expect(followExamples({ tag: "books" }, before, after)).toEqual({ tag: "books" });
  });

  it("drops inputs the definition no longer has and adds new ones", () => {
    const [before, after] = [declared({ tag: "love" }), declared({ page: "1" })];
    expect(followExamples({ tag: "books" }, before, after)).toEqual({ page: "1" });
  });
});
