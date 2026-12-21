import { describe, expect, test } from "vite-plus/test";
import { parseLinkHeader, run, type ScraperDefinition } from "../src/index.ts";
import { fixtureFetch, json } from "./helpers.ts";

const base = "https://api.example/items?page=1";

describe("parseLinkHeader (RFC 8288)", () => {
  test("several links, quoted and token parameters", () => {
    expect(
      parseLinkHeader(
        '<https://api.example/items?page=2>; rel="next", <https://api.example/items?page=9>; rel=last; title="Last page"',
        base,
      ),
    ).toEqual([
      { href: "https://api.example/items?page=2", rel: ["next"] },
      { href: "https://api.example/items?page=9", rel: ["last"], title: "Last page" },
    ]);
  });

  test("WordPress headers: extension relation types, type, and title", () => {
    expect(
      parseLinkHeader(
        '<https://blog.example/wp-json/>; rel="https://api.w.org/", <https://blog.example/wp-json/wp/v2/posts/42>; rel="alternate"; title="JSON"; type="application/json", <https://blog.example/?p=42>; rel=shortlink',
        "https://blog.example/hello-world/",
      ),
    ).toEqual([
      { href: "https://blog.example/wp-json/", rel: ["https://api.w.org/"] },
      {
        href: "https://blog.example/wp-json/wp/v2/posts/42",
        rel: ["alternate"],
        title: "JSON",
        type: "application/json",
      },
      { href: "https://blog.example/?p=42", rel: ["shortlink"] },
    ]);
  });

  test("commas and semicolons inside quoted strings, and escapes", () => {
    expect(
      parseLinkHeader(
        '<https://x.example/a,b>; title="one, two; three"; rel="next", <https://x.example/c>; title="say \\"hi\\""; rel=prev',
      ),
    ).toEqual([
      { href: "https://x.example/a,b", rel: ["next"], title: "one, two; three" },
      { href: "https://x.example/c", rel: ["prev"], title: 'say "hi"' },
    ]);
  });

  test("several relation types, case-insensitive names, and the first occurrence wins", () => {
    expect(
      parseLinkHeader(
        '</feed>; REL="Alternate  Feed"; rel=ignored; Type="application/atom+xml"',
        base,
      ),
    ).toEqual([
      {
        href: "https://api.example/feed",
        rel: ["alternate", "feed"],
        type: "application/atom+xml",
      },
    ]);
  });

  test("relative targets and anchors resolve against the base URL", () => {
    expect(parseLinkHeader('<?page=3>; rel=next, <../up>; rel=up; anchor="#x"', base)).toEqual([
      { href: "https://api.example/items?page=3", rel: ["next"] },
      { href: "https://api.example/up", rel: ["up"], anchor: "https://api.example/items?page=1#x" },
    ]);
  });

  test("combined headers (', ') and whitespace around separators", () => {
    expect(parseLinkHeader("  <a> ;rel = next ,, <b>;rel=prev  ", base)).toEqual([
      { href: "https://api.example/a", rel: ["next"] },
      { href: "https://api.example/b", rel: ["prev"] },
    ]);
  });

  test("title* (RFC 8187) takes precedence over title", () => {
    expect(
      parseLinkHeader(
        "</c>; rel=chapter; title=\"Chapter 2\"; title*=UTF-8'de'n%c3%a4chstes%20Kapitel",
        base,
      ),
    ).toEqual([{ href: "https://api.example/c", rel: ["chapter"], title: "nächstes Kapitel" }]);
  });

  test("links without rel are dropped; malformed links are skipped", () => {
    expect(
      parseLinkHeader(
        '<https://x.example/norel>; title="no rel", garbage; rel=next, <https://x.example/ok>; rel=next',
      ),
    ).toEqual([{ href: "https://x.example/ok", rel: ["next"] }]);
    expect(parseLinkHeader('<https://x.example/a>; rel=""', base)).toEqual([]);
    // A relative target without a base cannot be resolved.
    expect(parseLinkHeader("</relative>; rel=next")).toEqual([]);
    // Unterminated target or quote: nothing usable, no exception.
    expect(parseLinkHeader("<https://x.example/a; rel=next")).toEqual([]);
    expect(parseLinkHeader('<https://x.example/a>; rel="next')).toEqual([
      { href: "https://x.example/a", rel: ["next"] },
    ]);
    expect(parseLinkHeader("")).toEqual([]);
    expect(parseLinkHeader(null)).toEqual([]);
  });
});

describe('from: "response" links', () => {
  test("exposes parsed links and paginates on rel=next (GitHub-style)", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://api.example/items": json([{ id: 1 }, { id: 2 }], {
        headers: {
          link: '<https://api.example/items?page=2>; rel="next", <https://api.example/items?page=2>; rel="last"',
        },
      }),
      "https://api.example/items?page=2": json([{ id: 3 }], {
        headers: { link: '</items>; rel="first prev"' },
      }),
    });
    const definition: ScraperDefinition = {
      name: "items",
      source: {
        type: "json",
        url: "https://api.example/items",
        pagination: {
          type: "next",
          next: { from: "response", jsonata: "links['next' in rel][0].href" },
          maxPages: 5,
        },
      },
      extract: { all: true, fields: { id: { path: "/id" } } },
      example: null,
    };
    expect(await run(definition, { fetch })).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(calls).toHaveLength(2);

    const response = await run(
      {
        name: "response",
        source: { type: "json", url: "https://api.example/items?page=2" },
        extract: { from: "response", path: "/links" },
        example: null,
      },
      { fetch },
    );
    expect(response).toEqual([{ href: "https://api.example/items", rel: ["first", "prev"] }]);
  });
});
