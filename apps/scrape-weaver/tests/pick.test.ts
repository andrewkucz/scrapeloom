import { run, validateDefinition } from "@scrapeloom/core";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vite-plus/test";
import { BLANK_DEFINITION } from "../src/lib/builder.ts";
import { toText } from "../src/lib/definitionText.ts";
import { dataOptions, searchData, selectData } from "../src/lib/pick/data.ts";
import {
  elementOptions,
  groupsAround,
  searchElements,
  selectElements,
  selectorFor,
  suggestName,
  takesOf,
} from "../src/lib/pick/html.ts";
import {
  addPick,
  canPickFor,
  canPickInto,
  containersOf,
  optionsFor,
  type PickOption,
  probeDefinition,
  readProbe,
  replacePick,
  scopeChain,
} from "../src/lib/pick/scope.ts";
import { PRESETS } from "../src/lib/presets.ts";
import { applyEdits, type JsonObject, parseText, type Path } from "../src/lib/textEdits.ts";

const URL_ = "https://shop.example/list/";
const HTML = `<!doctype html><html><head><title>Shop</title></head><body>
<nav><ul><li><a href="/">Home</a></li><li><a href="/about">About</a></li></ul></nav>
<h1>Our products</h1>
<ul class="grid">
  <li class="card"><a href="a"><img src="a.png" alt="A"></a><h3><a href="a" title="Apple pie">Apple…</a></h3><p class="price">$1.50</p><span class="tag">new</span><span class="tag">sweet</span></li>
  <li class="card"><a href="b"><img src="b.png" alt="B"></a><h3><a href="b" title="Bread">Bread</a></h3><p class="price">$2.00</p></li>
  <li class="card css-1x2y3z"><a href="c"><img src="c.png" alt="C"></a><h3><a href="c" title="Cake">Cake</a></h3><p class="price">$3.25</p><span class="tag">sweet</span></li>
</ul>
<div><div>first</div><div><p>Deep <b>text</b></p></div></div>
</body></html>`;

const { document } = parseHTML(HTML) as unknown as { document: Document };
const $ = (selector: string) => document.querySelector(selector)!;
const only = (options: PickOption[], kind: PickOption["kind"]) =>
  options.find((option) => option.kind === kind)!;

const htmlDefinition = (extract: unknown): JsonObject => ({
  ...BLANK_DEFINITION,
  source: { type: "html", url: URL_ },
  extract,
});
const scrape = (definition: unknown, body = HTML, type = "text/html") =>
  run(definition as never, {
    fetch: async () => new Response(body, { headers: { "content-type": type } }),
  });
/** Makes the pick the way the Studio does: as an edit to the text. */
function add(definition: JsonObject, scope: Path, name: string, option: PickOption) {
  const result = addPick(definition, scope, name, option);
  const text = applyEdits(toText(definition, "json"), "json", result.edits);
  const next = parseText(text!, "json") as JsonObject;
  expect(validateDefinition(next)).toEqual([]);
  return { definition: next, scope: result.scope };
}
const containers = (definition: JsonObject, scope: Path) =>
  containersOf<Document | Element>(document, scopeChain(definition, scope)!, selectElements);

describe("selectors for elements", () => {
  it("find every element again, in the engine too", async () => {
    const elements = [...document.body.querySelectorAll("*")];
    const fields = Object.fromEntries(
      elements.map((element, i) => [
        `f${i}`,
        { css: selectorFor([document], element), value: "rawText" },
      ]),
    );
    const found = (await scrape(htmlDefinition({ fields }))) as Record<string, string>;
    elements.forEach((element, i) => {
      const selector = selectorFor([document], element);
      expect(document.querySelector(selector), selector).toBe(element);
      expect(found[`f${i}`] ?? "", selector).toBe(element.textContent);
    });
  });

  it("are readable, and skip generated classes", () => {
    expect(selectorFor([document], $("h1"))).toBe("h1");
    expect(selectorFor([document], $(".grid"))).toBe("ul.grid");
    const cards = [...document.querySelectorAll(".card")];
    expect(selectorFor(cards, cards[2]!.querySelector(".price")!)).toBe("p.price");
    // The first link in a card is the image's.
    expect(selectorFor(cards, cards[1]!.querySelector("h3 a")!)).toBe("h3 > a");
    expect(selectorFor(cards, cards[1]!)).toBe(":scope");
  });

  it("finds what repeats around an element", () => {
    expect(groupsAround(document, $(".price")).map((g) => [g.selector, g.items.length])).toEqual([
      ["li.card", 3],
    ]);
    expect(groupsAround(document, $("h1"))).toEqual([]);
    expect(groupsAround(document, $("nav a"))[0]!.items).toHaveLength(2);
  });
});

describe("picking from a page", () => {
  it("offers one value, a list, and an object for each", async () => {
    const options = elementOptions([document], $(".price"), "value:text", URL_);
    expect(options.map((o) => [o.kind, o.found])).toEqual([
      ["one", 1],
      ["list", 3],
      ["objects", 3],
    ]);
    const blank = htmlDefinition({ fields: {} });
    const list = add(blank, ["extract"], "prices", only(options, "list"));
    expect(await scrape(list.definition)).toEqual({ prices: ["$1.50", "$2.00", "$3.25"] });
  });

  it("builds a list of objects field by field", async () => {
    const start = elementOptions([document], $("h3 a"), "attr:title", URL_);
    let next = add(htmlDefinition({ fields: {} }), ["extract"], "title", only(start, "objects"));
    expect(next.scope).toEqual(["extract"]);
    const items = containers(next.definition, next.scope);
    expect(items).toHaveLength(3);
    const link = elementOptions(items, $("h3 a"), "attr:href", URL_);
    next = add(next.definition, next.scope, "url", only(link, "one"));
    const tag = elementOptions(items, $(".tag"), "value:text", URL_);
    expect(only(tag, "one")).toMatchObject({ found: 2, total: 3 });
    next = add(next.definition, next.scope, "tags", only(tag, "list"));
    expect(await scrape(next.definition)).toEqual([
      { title: "Apple pie", url: `${URL_}a`, tags: ["new", "sweet"] },
      { title: "Bread", url: `${URL_}b`, tags: [] },
      { title: "Cake", url: `${URL_}c`, tags: ["sweet"] },
    ]);
  });

  it("puts a list next to fields that are already there", async () => {
    const before = htmlDefinition({ fields: { heading: { css: "h1" } } });
    const options = elementOptions([document], $(".price"), "value:text", URL_);
    const next = add(before, ["extract"], "price", only(options, "objects"));
    expect(next.scope).toEqual(["extract", "fields", "items"]);
    expect(containers(next.definition, next.scope)).toHaveLength(3);
    expect(await scrape(next.definition)).toEqual({
      heading: "Our products",
      items: [{ price: "$1.50" }, { price: "$2.00" }, { price: "$3.25" }],
    });
  });

  it("can collect the repeated element itself", async () => {
    const tags = $(".card");
    const options = elementOptions([document], tags, "value:text", URL_);
    const next = add(htmlDefinition({ fields: {} }), ["extract"], "all", only(options, "objects"));
    expect(await scrape(next.definition)).toHaveLength(3);
    expect(((await scrape(next.definition)) as { all: string }[])[1]!.all).toContain("$2.00");
  });

  it("refuses what is outside the repeated parts", () => {
    const cards = [...document.querySelectorAll(".card")];
    expect(elementOptions(cards, $("h1"), "value:text", URL_)).toEqual([]);
  });

  it("changes a selector and keeps the other settings", () => {
    const field = { css: ".old", attr: "href", transform: "trim" };
    const definition = htmlDefinition({ fields: { price: field } });
    const path = ["extract", "fields", "price"];
    const options = elementOptions([document], $(".price"), "value:text", URL_);
    const option = optionsFor(field, options)[0]!;
    const edits = replacePick(path, field, option, "value:text");
    const text = applyEdits(toText(definition, "yaml"), "yaml", edits)!;
    expect(parseText(text, "yaml")).toMatchObject({
      extract: { fields: { price: { css: "ul.grid > li:nth-of-type(1) > p", transform: "trim" } } },
    });
  });

  it("names and reads values", () => {
    expect(takesOf($("h3 a"), URL_).map((t) => [t.value, t.sample])).toEqual([
      ["value:text", "Apple…"],
      ["attr:href", `${URL_}a`],
      ["attr:title", "Apple pie"],
    ]);
    expect(suggestName($("h3 a"), "value:text")).toBe("title");
    expect(suggestName($("h3 a"), "attr:href")).toBe("url");
    expect(suggestName($("img"), "attr:src")).toBe("image");
    expect(suggestName($(".price"), "value:text")).toBe("price");
  });

  it("searches text and attributes", () => {
    const text = searchElements([document], "deep text");
    expect(text.hits.map((hit) => hit.element.localName)).toEqual(["p"]);
    const attribute = searchElements([document], "apple pie");
    expect(attribute.hits.map((hit) => hit.take)).toEqual(["attr:title"]);
    expect(searchElements([document], "sweet").total).toBe(2);
    expect(searchElements([document], "nowhere").total).toBe(0);
  });
});

describe("picking from data", () => {
  const DATA = {
    count: 2,
    items: [
      { id: 1, name: "One", "a/b": true, tags: ["x", "y"], maker: { name: "M" } },
      { id: 2, name: "Two", "a/b": false, tags: [], maker: null },
    ],
  };
  const definition = (extract: unknown): JsonObject => ({
    ...BLANK_DEFINITION,
    source: { type: "json", url: "https://api.example/" },
    extract,
  });
  const result = (d: unknown) => scrape(d, JSON.stringify(DATA), "application/json");

  it("makes a list of objects from one value in it", async () => {
    const options = dataOptions(DATA, [[]], ["items", 0, "maker", "name"]);
    expect(options.map((o) => o.kind)).toEqual(["one", "objects"]);
    const first = add(definition({ fields: {} }), ["extract"], "maker", only(options, "objects"));
    const items = containersOf<(string | number)[]>(
      [],
      scopeChain(first.definition, first.scope)!,
      (container, extractor) => selectData(DATA, container, extractor).map((p) => [...p]),
    );
    expect(items).toEqual([
      ["items", 0],
      ["items", 1],
    ]);
    const tags = dataOptions(DATA, items, ["items", 0, "tags", 0]);
    const next = add(first.definition, first.scope, "tags", only(tags, "list"));
    expect(await result(next.definition)).toEqual([
      { maker: "M", tags: ["x", "y"] },
      { maker: null, tags: [] },
    ]);
  });

  it("makes every field of a list at once", async () => {
    const options = dataOptions(DATA, [[]], ["items"]);
    const next = add(definition({ fields: {} }), ["extract"], "x", only(options, "objects"));
    expect(await result(next.definition)).toEqual([
      { id: 1, name: "One", aB: true, tags: ["x", "y"] },
      { id: 2, name: "Two", aB: false, tags: [] },
    ]);
  });

  it("searches names and values", () => {
    expect(searchData(DATA, [[]], "two").hits).toEqual([
      { path: ["items", 1, "name"], text: "Two" },
    ]);
    expect(searchData(DATA, [[]], "maker").total).toBe(2);
  });
});

describe("where picking works", () => {
  it("follows plain selectors only", () => {
    const d = htmlDefinition({
      css: ".card",
      all: true,
      fields: {
        title: { css: "h3" },
        maker: { css: ".maker", fields: { name: { css: "b" } } },
        other: { follow: { type: "html", url: { css: "a" } }, fields: { x: { css: "p" } } },
        meta: { from: "jsonLd", path: "/name" },
      },
    });
    const at = (...names: string[]) => ["extract", ...names.flatMap((n) => ["fields", n])];
    expect(canPickInto(d, at())).toBe(true);
    expect(canPickInto(d, at("maker"))).toBe(true);
    expect(canPickInto(d, at("other"))).toBe(false);
    expect(canPickFor(d, at("title"), { css: "h3" })).toBe(true);
    expect(canPickFor(d, at("other", "x"), { css: "p" })).toBe(false);
    expect(canPickFor(d, at("meta"), { from: "jsonLd", path: "/name" })).toBe(false);
    expect(canPickFor(d, ["source", "pagination", "next"], { css: "a" })).toBe(true);
    expect(canPickInto({ ...d, source: { type: "xml", url: "" } }, at())).toBe(false);
  });

  it("loads the page a run would read, once", async () => {
    const d = {
      ...htmlDefinition({ fields: {} }),
      source: {
        type: "html",
        url: `${URL_}{?page}`,
        pagination: { type: "increment", variable: "page", maxPages: 5 },
      },
    };
    const requests: string[] = [];
    const data = await run(probeDefinition(d) as never, {
      fetch: async (url) => {
        requests.push(url);
        return new Response(HTML, { headers: { "content-type": "text/html" } });
      },
    });
    expect(requests).toEqual([`${URL_}?page=1`]);
    expect(readProbe(data)!.page).toContain("<h1>Our products</h1>");
  });
});

describe("examples", () => {
  it.each(PRESETS)("$title is valid", ({ definition }) => {
    expect(validateDefinition(definition)).toEqual([]);
  });
});
