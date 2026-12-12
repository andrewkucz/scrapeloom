import { describe, expect, test } from "vite-plus/test";
import {
  inspect,
  run,
  runWithReport,
  type ScraperDefinition,
  validateDefinition,
} from "../src/index.ts";
import { denormalizeJsonApi } from "../src/formats/jsonapi.ts";
import { parseLlmsTxt } from "../src/formats/llms-txt.ts";
import { failure, fixtureFetch, json, text } from "./helpers.ts";

const jsonApi = (value: unknown) =>
  json(value, { headers: { "content-type": "application/vnd.api+json" } });

/** The compound document from jsonapi.org's front page. */
const articles = {
  jsonapi: { version: "1.1" },
  links: {
    self: "https://api.example/articles",
    next: "https://api.example/articles?page[offset]=2",
  },
  data: [
    {
      type: "articles",
      id: "1",
      attributes: { title: "JSON:API paints my bikeshed!" },
      links: { self: "https://api.example/articles/1" },
      relationships: {
        author: {
          links: { related: "https://api.example/articles/1/author" },
          data: { type: "people", id: "9" },
        },
        comments: {
          data: [
            { type: "comments", id: "5" },
            { type: "comments", id: "12" },
          ],
        },
        tags: { links: { related: "https://api.example/articles/1/tags" } },
        editor: { data: null },
      },
    },
  ],
  included: [
    {
      type: "people",
      id: "9",
      attributes: { firstName: "Dan", lastName: "Gebhardt", twitter: "dgeb" },
      links: { self: "https://api.example/people/9" },
    },
    {
      type: "comments",
      id: "5",
      attributes: { body: "First!" },
      relationships: { author: { data: { type: "people", id: "2" } } },
    },
    {
      type: "comments",
      id: "12",
      attributes: { body: "I like XML better" },
      relationships: { author: { data: { type: "people", id: "9" } } },
    },
  ],
};

describe("jsonApi transform", () => {
  test("denormalizes a compound document", async () => {
    const definition: ScraperDefinition = {
      name: "articles",
      source: { type: "json", url: "https://api.example/articles" },
      extract: { transform: "jsonApi" },
      example: null,
    };
    expect(validateDefinition(definition)).toEqual([]);
    const { fetch } = fixtureFetch({ "https://api.example/articles": jsonApi(articles) });
    expect(await run(definition, { fetch })).toEqual([
      {
        id: "1",
        type: "articles",
        title: "JSON:API paints my bikeshed!",
        author: {
          id: "9",
          type: "people",
          firstName: "Dan",
          lastName: "Gebhardt",
          twitter: "dgeb",
          links: { self: "https://api.example/people/9" },
        },
        comments: [
          // Not included: the identifier stays.
          { id: "5", type: "comments", body: "First!", author: { id: "2", type: "people" } },
          {
            id: "12",
            type: "comments",
            body: "I like XML better",
            author: {
              id: "9",
              type: "people",
              firstName: "Dan",
              lastName: "Gebhardt",
              twitter: "dgeb",
              links: { self: "https://api.example/people/9" },
            },
          },
        ],
        // Relationships without `data` (links only) are left out; `data: null` is null.
        editor: null,
        links: { self: "https://api.example/articles/1" },
      },
    ]);
  });

  test("single resources, null data, and fields extracted after the transform", async () => {
    const { fetch } = fixtureFetch({
      "https://api.example/articles/1": jsonApi({ ...articles, data: articles.data[0] }),
      "https://api.example/articles/404": jsonApi({ data: null }),
    });
    const definition: ScraperDefinition = {
      name: "article",
      inputs: { type: "object", properties: { id: { type: "string" } } },
      source: { type: "json", url: "https://api.example/articles/{id}" },
      extract: {
        pipe: [
          { transform: "jsonApi" },
          {
            fields: {
              title: { path: "/title" },
              author: { jsonata: "author.(firstName & ' ' & lastName)" },
              comments: { jsonata: "comments.body", all: true },
            },
          },
        ],
      },
      example: null,
    };
    expect(await run(definition, { fetch, inputs: { id: "1" } })).toEqual({
      title: "JSON:API paints my bikeshed!",
      author: "Dan Gebhardt",
      comments: ["First!", "I like XML better"],
    });
    expect(
      await run(
        { ...definition, extract: { transform: "jsonApi", default: "gone" } },
        { fetch, inputs: { id: "404" } },
      ),
    ).toBe("gone");
  });

  test("cycles become identifiers, and reserved or unsafe names are handled", () => {
    const document = {
      data: {
        type: "people",
        id: "1",
        attributes: { name: "Ada", id: "spoofed", __proto__: { polluted: true } },
        relationships: {
          friend: { data: { type: "people", id: "2" } },
          self: { data: { type: "people", id: "1" } },
        },
        meta: { rank: 1 },
      },
      included: [
        {
          type: "people",
          id: "2",
          attributes: { name: "Grace", meta: "an attribute named meta" },
          relationships: { friend: { data: { type: "people", id: "1" } } },
          meta: { rank: 2 },
        },
      ],
    };
    const parsed = JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
    const { value, truncated } = denormalizeJsonApi(parsed);
    expect(truncated).toBe(false);
    expect(value).toEqual({
      id: "1",
      type: "people",
      name: "Ada",
      friend: {
        id: "2",
        type: "people",
        name: "Grace",
        // The attribute wins over the resource's meta member.
        meta: "an attribute named meta",
        friend: { id: "1", type: "people" },
      },
      self: { id: "1", type: "people" },
      meta: { rank: 1 },
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("lid identifiers and the resource cap", () => {
    const document = {
      data: [
        {
          type: "a",
          lid: "x",
          relationships: { next: { data: { type: "b", id: "1" } } },
        },
      ],
      included: [
        { type: "b", id: "1", relationships: { next: { data: { type: "b", id: "2" } } } },
        { type: "b", id: "2", attributes: { last: true } },
      ],
    };
    expect(denormalizeJsonApi(document).value).toEqual([
      {
        lid: "x",
        type: "a",
        next: { id: "1", type: "b", next: { id: "2", type: "b", last: true } },
      },
    ]);
    expect(denormalizeJsonApi(document, 2)).toEqual({
      value: [{ lid: "x", type: "a", next: { id: "1", type: "b", next: { id: "2", type: "b" } } }],
      truncated: true,
    });
  });

  test("densely connected documents stay bounded", async () => {
    // Every person befriends every other: without a cap the tree grows factorially.
    const people = Array.from({ length: 12 }, (_, index) => ({
      type: "people",
      id: String(index),
      relationships: {
        friends: {
          data: Array.from({ length: 12 }, (_, other) => ({ type: "people", id: String(other) })),
        },
      },
    }));
    const { fetch } = fixtureFetch({
      "https://api.example/people": jsonApi({ data: people, included: [] }),
    });
    const report = await runWithReport(
      {
        name: "people",
        source: { type: "json", url: "https://api.example/people" },
        extract: { transform: "jsonApi" },
        example: null,
      },
      { fetch },
    );
    expect(report.data).toHaveLength(12);
    expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: "LIMIT_REACHED" }));
  });

  test("error documents and other values fail clearly", async () => {
    const { fetch } = fixtureFetch({
      "https://api.example/errors": jsonApi({
        errors: [{ status: "403", title: "Forbidden", detail: "Token expired" }],
      }),
      "https://api.example/plain": json({ items: [] }),
    });
    const definition = (url: string): ScraperDefinition => ({
      name: "errors",
      source: { type: "json", url },
      extract: { transform: "jsonApi" },
      example: null,
    });
    const error = await failure(run(definition("https://api.example/errors"), { fetch }));
    expect(error).toMatchObject({ code: "TRANSFORM_FAILED" });
    expect(error.message).toContain("403 Forbidden Token expired");
    expect(
      (await failure(run(definition("https://api.example/plain"), { fetch }))).message,
    ).toContain('expected a JSON:API document (an object with "data")');
  });
});

describe("link objects", () => {
  test("next pagination follows JSON:API links: strings, link objects, then null", async () => {
    const page = (offset: number, next: unknown) =>
      jsonApi({
        links: { next },
        data: [{ type: "articles", id: String(offset), attributes: { title: `#${offset}` } }],
      });
    const { fetch, calls } = fixtureFetch({
      "https://api.example/articles": page(1, "/articles?page%5Boffset%5D=2"),
      "https://api.example/articles?page%5Boffset%5D=2": page(2, {
        href: "https://api.example/articles?page%5Boffset%5D=3",
        meta: { count: 1 },
      }),
      "https://api.example/articles?page%5Boffset%5D=3": page(3, null),
    });
    const data = await run(
      {
        name: "articles",
        source: {
          type: "json",
          url: "https://api.example/articles",
          pagination: { type: "next", next: { path: "/links/next" } },
        },
        extract: { transform: "jsonApi" },
        example: null,
      },
      { fetch },
    );
    expect(data).toEqual([
      { id: "1", type: "articles", title: "#1" },
      { id: "2", type: "articles", title: "#2" },
      { id: "3", type: "articles", title: "#3" },
    ]);
    expect(calls).toHaveLength(3);
  });

  test("follow accepts href, @id, and absolute id links, and skips other ids", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://api.example/index": json({
        links: [
          { href: "/a" },
          { "@id": "https://api.example/b" },
          { id: "https://api.example/c", type: "Note" },
          { id: "42" },
        ],
      }),
      "https://api.example/a": json({ name: "a" }),
      "https://api.example/b": json({ name: "b" }),
      "https://api.example/c": json({ name: "c" }),
    });
    const report = await runWithReport(
      {
        name: "links",
        source: { type: "json", url: "https://api.example/index" },
        extract: {
          follow: { type: "json", url: { path: "/links" } },
          extract: { path: "/name" },
        },
        example: null,
      },
      { fetch },
    );
    expect(report.data).toEqual(["a", "b", "c"]);
    expect(calls.map((call) => call.url)).not.toContain("https://api.example/42");
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: "UNPARSABLE_VALUE", message: expect.stringContaining("42") }),
    );
  });
});

describe("ActivityStreams collections", () => {
  const as2 = (value: unknown) =>
    json(
      { "@context": "https://www.w3.org/ns/activitystreams", ...(value as object) },
      {
        headers: {
          "content-type": 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
        },
      },
    );
  const note = (id: number) => ({
    id: `https://social.example/users/ada/statuses/${id}/activity`,
    type: "Create",
    object: { id: `https://social.example/users/ada/statuses/${id}`, content: `<p>Post ${id}</p>` },
  });

  test("collection → first → next pages, embedded or linked", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://social.example/users/ada/outbox": as2({
        id: "https://social.example/users/ada/outbox",
        type: "OrderedCollection",
        totalItems: 3,
        // An embedded first page: its `id` is followed.
        first: {
          id: "https://social.example/users/ada/outbox?page=true",
          type: "OrderedCollectionPage",
        },
      }),
      "https://social.example/users/ada/outbox?page=true": as2({
        type: "OrderedCollectionPage",
        next: { type: "Link", href: "https://social.example/users/ada/outbox?max_id=2&page=true" },
        orderedItems: [note(3), note(2)],
      }),
      "https://social.example/users/ada/outbox?max_id=2&page=true": as2({
        type: "OrderedCollectionPage",
        next: "https://social.example/users/ada/outbox?max_id=1&page=true",
        orderedItems: [note(1)],
      }),
      "https://social.example/users/ada/outbox?max_id=1&page=true": as2({
        type: "OrderedCollectionPage",
        orderedItems: [],
      }),
    });
    const definition: ScraperDefinition = {
      name: "outbox",
      request: { headers: { Accept: "application/activity+json" } },
      source: { type: "json", url: "https://social.example/users/ada/outbox" },
      extract: {
        follow: {
          type: "json",
          url: { path: "/first" },
          pagination: { type: "next", next: { path: "/next" }, maxPages: 10 },
        },
        extract: {
          path: "/orderedItems",
          all: true,
          fields: {
            id: { path: "/object/id" },
            text: { path: "/object/content", transform: "stripTags" },
          },
        },
      },
      example: null,
    };
    expect(await run(definition, { fetch })).toEqual([
      { id: "https://social.example/users/ada/statuses/3", text: "Post 3" },
      { id: "https://social.example/users/ada/statuses/2", text: "Post 2" },
      { id: "https://social.example/users/ada/statuses/1", text: "Post 1" },
    ]);
    expect(calls.map((call) => call.headers.get("accept"))).toEqual(
      Array.from({ length: 4 }, () => "application/activity+json"),
    );
  });
});

describe("llmsTxt transform", () => {
  const llms = `# FastHTML

> FastHTML is a python library which brings together Starlette, Uvicorn, HTMX, and fastcore's \`FT\` "FastTags" into a library for creating server-rendered hypermedia applications.

Important notes:

- Although parts of its API are inspired by FastAPI, it is *not* compatible with FastAPI syntax
- FastHTML is compatible with JS-native web components

\`\`\`python
# not a heading
## not a section
\`\`\`

## Docs

- [FastHTML quick start](https://fastht.ml/docs/tutorials/quickstart_for_web_devs.html.md): A brief overview of many FastHTML features
- [HTMX reference](/docs/htmx.md "HTMX"): Brief description of all HTMX attributes
* [Surreal](https://github.com/AnswerDotAI/surreal/raw/main/README.md)
Some prose that is not a link.

## Optional

- [Starlette full documentation](https://gist.githubusercontent.com/jph00/starlette-sml.md): A subset of the Starlette documentation useful for FastHTML development.
`;

  test("parses the llmstxt.org outline", async () => {
    const { fetch } = fixtureFetch({
      "https://fastht.ml/llms.txt": text(llms, "text/markdown; charset=utf-8"),
    });
    const definition: ScraperDefinition = {
      name: "llms",
      source: { type: "text", url: "https://fastht.ml/llms.txt" },
      extract: { transform: "llmsTxt" },
      example: null,
    };
    expect(validateDefinition(definition)).toEqual([]);
    const result = (await run(definition, { fetch })) as Record<string, unknown>;
    expect(result).toEqual({
      title: "FastHTML",
      summary:
        'FastHTML is a python library which brings together Starlette, Uvicorn, HTMX, and fastcore\'s `FT` "FastTags" into a library for creating server-rendered hypermedia applications.',
      details: expect.stringMatching(/^Important notes:[\s\S]*## not a section\n```$/),
      sections: [
        {
          name: "Docs",
          optional: false,
          links: [
            {
              title: "FastHTML quick start",
              url: "https://fastht.ml/docs/tutorials/quickstart_for_web_devs.html.md",
              description: "A brief overview of many FastHTML features",
            },
            {
              title: "HTMX reference",
              url: "https://fastht.ml/docs/htmx.md",
              description: "Brief description of all HTMX attributes",
            },
            {
              title: "Surreal",
              url: "https://github.com/AnswerDotAI/surreal/raw/main/README.md",
              description: null,
            },
          ],
        },
        {
          name: "Optional",
          optional: true,
          links: [
            {
              title: "Starlette full documentation",
              url: "https://gist.githubusercontent.com/jph00/starlette-sml.md",
              description:
                "A subset of the Starlette documentation useful for FastHTML development.",
            },
          ],
        },
      ],
    });
  });

  test("edge cases: CRLF, no summary, closing hashes, and non-llms text", async () => {
    expect(parseLlmsTxt("﻿# Title #\r\n\r\n## A ##\r\n- [x](<https://x.example/a b>)\r\n")).toEqual({
      title: "Title",
      summary: null,
      details: null,
      sections: [{ name: "A", optional: false, links: [] }],
    });
    expect(parseLlmsTxt("## Links\n- [a](https://a.example/(x)): A")?.sections[0]!.links).toEqual([
      { title: "a", url: "https://a.example/(x)", description: "A" },
    ]);
    expect(parseLlmsTxt("just text")).toBeUndefined();

    const { fetch } = fixtureFetch({ "https://x.example/": text("not markdown", "text/plain") });
    const report = await runWithReport(
      {
        name: "llms",
        source: { type: "text", url: "https://x.example/" },
        extract: { transform: "llmsTxt" },
        example: null,
      },
      { fetch },
    );
    expect(report.data).toBeNull();
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: "UNPARSABLE_VALUE" }),
    );
  });
});

describe("inspect recognises hypermedia formats", () => {
  test("JSON:API with next pagination", async () => {
    const report = await inspect({
      content: JSON.stringify(articles),
      url: "https://api.example/articles",
      contentType: "application/vnd.api+json",
    });
    const suggestion = report.suggestions[0]!;
    expect(suggestion.title).toBe("JSON:API resources (1)");
    expect(suggestion.definition.extract).toEqual({ transform: "jsonApi" });
    expect(suggestion.definition.source.pagination).toEqual({
      type: "next",
      next: { path: "/links/next" },
      maxPages: 5,
    });
    expect(suggestion.definition.example).toMatchObject([
      { id: "1", type: "articles", author: { firstName: "Dan" } },
    ]);
    expect(validateDefinition(suggestion.definition)).toEqual([]);
  });

  test("ActivityStreams pages and Hydra collections", async () => {
    const page = await inspect({
      content: JSON.stringify({
        "@context": ["https://www.w3.org/ns/activitystreams", { sensitive: "as:sensitive" }],
        type: "OrderedCollectionPage",
        next: "https://social.example/users/ada/outbox?max_id=1&page=true",
        orderedItems: [{ id: "https://social.example/1", type: "Create" }],
      }),
      url: "https://social.example/users/ada/outbox?page=true",
      contentType: "application/activity+json",
    });
    expect(page.suggestions[0]).toMatchObject({
      title: "ActivityStreams OrderedCollectionPage items (1)",
      definition: {
        extract: { first: [{ path: "/orderedItems" }, { path: "/items" }], all: true },
        source: { pagination: { type: "next", next: { path: "/next" } } },
        example: [{ id: "https://social.example/1", type: "Create" }],
      },
    });

    const hydra = await inspect({
      content: JSON.stringify({
        "@context": "/contexts/Book",
        "@id": "/books",
        "@type": "hydra:Collection",
        "hydra:totalItems": 2,
        "hydra:member": [
          { "@id": "/books/1", title: "A" },
          { "@id": "/books/2", title: "B" },
        ],
        "hydra:view": { "@id": "/books?page=1", "hydra:next": "/books?page=2" },
      }),
      url: "https://api.example/books",
      contentType: "application/ld+json",
    });
    expect(hydra.suggestions[0]).toMatchObject({
      title: "Hydra collection members (2)",
      definition: {
        extract: { path: "/hydra:member", all: true },
        source: { pagination: { next: { path: "/hydra:view/hydra:next" } } },
      },
    });
  });

  test("web app manifests and llms.txt", async () => {
    const manifest = await inspect({
      content: JSON.stringify({
        name: "Weather",
        start_url: "../?source=pwa",
        icons: [{ src: "icons/192.png", sizes: "192x192", type: "image/png" }],
      }),
      url: "https://app.example/static/manifest.json",
      contentType: "application/manifest+json",
    });
    expect(manifest.suggestions[0]).toMatchObject({
      title: "Web app manifest",
      definition: {
        example: {
          name: "Weather",
          startUrl: "https://app.example/?source=pwa",
          icons: [
            {
              src: "https://app.example/static/icons/192.png",
              sizes: "192x192",
              type: "image/png",
            },
          ],
        },
      },
    });

    const llms = await inspect({
      content: "# Docs\n\n> Summary\n\n## Guides\n\n- [Start](/start.md): Begin here\n",
      url: "https://docs.example/llms.txt",
      contentType: "text/plain",
    });
    expect(llms.format).toBe("text");
    expect(llms.suggestions[0]).toMatchObject({
      title: "llms.txt (Docs)",
      definition: {
        extract: { transform: "llmsTxt" },
        example: {
          title: "Docs",
          sections: [
            {
              name: "Guides",
              links: [{ title: "Start", url: "https://docs.example/start.md" }],
            },
          ],
        },
      },
    });
  });
});
