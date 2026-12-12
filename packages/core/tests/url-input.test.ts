import { describe, expect, test } from "vite-plus/test";
import {
  inputsFromUrl,
  matchDefinitionUrl,
  run,
  type ScraperDefinition,
  validateDefinition,
} from "../src/index.ts";
import { testScraper } from "../src/testing/index.ts";
import { failure, fixtureFetch, html, json } from "./helpers.ts";

const repo: ScraperDefinition = {
  name: "repo",
  urlPattern: ["https://github.com/:owner/:repo{/*}?"],
  inputs: {
    type: "object",
    properties: { owner: { type: "string" }, repo: { type: "string" }, token: { type: "string" } },
    required: ["owner", "repo"],
  },
  request: { headers: { Authorization: { jsonata: "token ? 'Bearer ' & token" } } },
  source: { type: "json", url: "https://api.github.com/repos/{owner}/{repo}" },
  extract: { path: "/full_name" },
  example: "octo-org/hello-world",
  exampleUrl: "https://github.com/octo-org/hello-world",
};

const api = fixtureFetch({
  "https://api.github.com/repos/octo-org/hello-world": json({ full_name: "octo-org/hello-world" }),
  "https://shop.example/p/42?page=2": html("<h1>Widget 42</h1>"),
  "https://shop.example/p/42": html("<h1>Widget 42</h1>"),
  "https://news.example/a": html("<title>A</title>"),
});

describe("run(definition, { url })", () => {
  test("urlPattern groups become inputs; explicit inputs are added and win", async () => {
    expect(
      await run(repo, {
        url: "https://github.com/octo-org/hello-world/tree/main?tab=readme",
        fetch: api.fetch,
      }),
    ).toBe("octo-org/hello-world");
    await run(repo, {
      url: "https://github.com/octo-org/hello-world",
      inputs: { token: "t" },
      fetch: api.fetch,
    });
    expect(api.calls.at(-1)!.headers.get("authorization")).toBe("Bearer t");
    expect(inputsFromUrl(repo, "https://github.com/octo-org/hello-world")).toEqual({
      owner: "octo-org",
      repo: "hello-world",
    });
  });

  test("a URL that matches no pattern is rejected before any request", async () => {
    const before = api.calls.length;
    const error = await failure(run(repo, { url: "https://gitlab.com/a/b", fetch: api.fetch }));
    expect(error.code).toBe("INVALID_INPUT");
    expect(error.message).toMatch(/does not match the urlPattern/);
    expect(api.calls.length).toBe(before);
    expect((await failure(run(repo, { url: "ftp://github.com/a/b", fetch: api.fetch }))).code).toBe(
      "INVALID_INPUT",
    );
  });

  test("a declared url input receives the URL", async () => {
    const generic: ScraperDefinition = {
      name: "title",
      inputs: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
      source: { type: "html", url: "{+url}" },
      extract: { css: "title" },
      example: "A",
    };
    expect(await run(generic, { url: "https://news.example/a", fetch: api.fetch })).toBe("A");
    expect(matchDefinitionUrl(generic, "https://anything.example/")).toEqual({
      inputs: { url: "https://anything.example/" },
      match: "input",
    });
  });

  test("the source URL template is matched in reverse, with schema-typed coercion", async () => {
    const product: ScraperDefinition = {
      name: "product",
      inputs: {
        type: "object",
        properties: { id: { type: "integer" }, page: { type: "integer" } },
        required: ["id"],
        additionalProperties: false,
      },
      source: { type: "html", url: "https://shop.example/p/{id}{?page}" },
      extract: {
        fields: {
          title: { css: "h1" },
          id: { from: "inputs", path: "/id" },
          page: { from: "inputs", path: "/page" },
        },
      },
      example: { title: "Widget", id: 1, page: 1 },
    };
    expect(
      await run(product, { url: "https://shop.example/p/42?page=2", fetch: api.fetch }),
    ).toEqual({
      title: "Widget 42",
      id: 42,
      page: 2,
    });
    expect(matchDefinitionUrl(product, "https://shop.example/p/42")).toEqual({
      inputs: { id: 42 },
      match: "template",
    });
    expect(matchDefinitionUrl(product, "https://other.example/p/42")).toBeUndefined();
    // Schema validation still applies to URL-derived values.
    expect(
      (await failure(run(product, { url: "https://shop.example/p/abc", fetch: api.fetch }))).code,
    ).toBe("INVALID_INPUT");
  });

  test("templates that cannot be reversed get a clear error", async () => {
    const exploded: ScraperDefinition = {
      name: "tags",
      source: { type: "json", url: "https://x.example/search{?tags*}" },
      extract: {},
      example: null,
    };
    const error = await failure(run(exploded, { url: "https://x.example/search?tags=a" }));
    expect(error.message).toMatch(/cannot take a URL: declare "urlPattern"/);
  });

  test("percent-encoded groups are decoded", () => {
    const wiki: ScraperDefinition = {
      name: "wiki",
      urlPattern: "https://:lang.wikipedia.org/wiki/:title",
      inputs: {
        type: "object",
        properties: { lang: { type: "string" }, title: { type: "string" } },
      },
      source: {
        type: "json",
        url: "https://{lang}.wikipedia.org/api/rest_v1/page/summary/{title}",
      },
      extract: {},
      example: null,
    };
    expect(inputsFromUrl(wiki, "https://en.wikipedia.org/wiki/Ada%20Lovelace")).toEqual({
      lang: "en",
      title: "Ada Lovelace",
    });
  });
});

describe("validation and testing", () => {
  test("urlPattern syntax and exampleUrl are validated", () => {
    expect(
      validateDefinition({ ...repo, urlPattern: "https://x/:a(" }).map((issue) => issue.pointer),
    ).toEqual(["/urlPattern"]);
    expect(
      validateDefinition({ ...repo, exampleUrl: "https://gitlab.com/a/b" }).map(
        (issue) => issue.pointer,
      ),
    ).toEqual(["/exampleUrl"]);
    expect(validateDefinition(repo)).toEqual([]);
  });

  test("testScraper runs exampleUrl by default", async () => {
    expect(await testScraper(repo, { fetch: api.fetch, mode: "exact" })).toMatchObject({
      pass: true,
    });
  });
});
