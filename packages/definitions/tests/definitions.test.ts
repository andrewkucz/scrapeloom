import { readdirSync, readFileSync } from "node:fs";
import { run, validateDefinition } from "@scrapeloom/core";
import { assertScraper, loadFixtures, replayFetch } from "@scrapeloom/core/testing";
import { describe, expect, test } from "vite-plus/test";
import {
  breadcrumbs,
  catalog,
  definitions,
  getDefinition,
  githubRepository,
  npmPackage,
  type OutputOf,
  pageMetadata,
  product,
} from "../src/index.ts";

const fixturesOf = (name: string) =>
  loadFixtures(new URL(`./fixtures/${name}.json`, import.meta.url).pathname);
const entries = Object.entries(definitions);

describe("every curated definition", () => {
  test("is exported, and every JSON file is exported", () => {
    const files = readdirSync(new URL("../definitions/", import.meta.url))
      .map((file) => file.replace(/\.json$/, ""))
      .sort();
    expect(Object.keys(definitions).sort()).toEqual(files);
    for (const [name, definition] of entries) expect(definition.name).toBe(name);
  });

  test.each(entries)("%s is valid, versioned, and documented", (_name, definition) => {
    expect(validateDefinition(definition)).toEqual([]);
    expect(definition.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(definition.description?.length).toBeGreaterThan(40);
    expect(definition.exampleInputs).toBeDefined();
    expect(definition.example).not.toBeNull();
  });

  // The example is exactly what the definition returns on its recorded fixtures.
  test.each(entries)("%s matches its example exactly", async (name, definition) => {
    await assertScraper(definition, { fixtures: await fixturesOf(name), mode: "exact" });
  });
});

describe("fallbacks and variants", () => {
  test("product falls back to microdata", async () => {
    const data = await run<OutputOf<typeof product>>(product, {
      inputs: { url: "https://shop.example/products/camp-mug" },
      fetch: replayFetch(await fixturesOf("product")),
    });
    expect(data).toEqual({
      name: "Enamel Camp Mug",
      brand: "Hearth & Trail",
      sku: "MUG-12",
      gtin: null,
      description: null,
      price: 18.5,
      currency: "EUR",
      availability: "OutOfStock",
      rating: null,
      images: [],
      url: "https://shop.example/products/camp-mug",
    });
  });

  test("breadcrumbs fall back to HTML markup", async () => {
    const data = await run(breadcrumbs, {
      inputs: { url: "https://shop.example/products/camp-mug" },
      fetch: replayFetch(await fixturesOf("breadcrumbs")),
    });
    expect(data).toEqual([
      { position: 1, name: "Home", url: "https://shop.example/" },
      { position: 2, name: "Camping", url: "https://shop.example/camping" },
      { position: 3, name: "Camp Mug", url: null },
    ]);
  });

  test("page-metadata falls back to plain HTML", async () => {
    const data = await run<OutputOf<typeof pageMetadata>>(pageMetadata, {
      inputs: { url: "https://plain.example/" },
      fetch: async (url) => {
        const response = new Response(
          `<html><head><title>Plain page</title></head><body><h1>Heading</h1><time datetime="2024-01-02">Jan 2</time></body></html>`,
          { headers: { "content-type": "text/html" } },
        );
        Object.defineProperty(response, "url", { value: url });
        return response;
      },
    });
    expect(data).toMatchObject({
      url: "https://plain.example/",
      title: "Plain page",
      description: null,
      publishedAt: "2024-01-02T00:00:00.000Z",
      keywords: [],
      feeds: [],
      icon: null,
    });
  });

  test("github-repository: no release, and the token header", async () => {
    const fixtures = await fixturesOf("github-repository");
    const seen: Headers[] = [];
    const replay = replayFetch(fixtures);
    const data = await run<OutputOf<typeof githubRepository>>(githubRepository, {
      inputs: { owner: "octo-org", repo: "no-releases", token: "ghp_secret" },
      fetch: async (url, init) => {
        seen.push(new Headers(init?.headers));
        return replay(url, init);
      },
    });
    expect(data.latestRelease).toBeNull();
    expect(data.license).toBeNull();
    expect(seen.map((headers) => headers.get("authorization"))).toEqual([
      "Bearer ghp_secret",
      "Bearer ghp_secret",
    ]);
    expect(seen[0]!.get("x-github-api-version")).toBe("2022-11-28");

    // Without a token, no Authorization header is sent.
    const anonymous: Headers[] = [];
    await run(githubRepository, {
      inputs: { owner: "octo-org", repo: "hello-world" },
      fetch: async (url, init) => {
        anonymous.push(new Headers(init?.headers));
        return replay(url, init);
      },
    });
    expect(anonymous.every((headers) => !headers.has("authorization"))).toBe(true);
  });

  test("npm-package: scoped names and missing download counts", async () => {
    const data = await run<OutputOf<typeof npmPackage>>(npmPackage, {
      inputs: { name: "@scrapeloom/core" },
      fetch: replayFetch(await fixturesOf("npm-package")),
    });
    expect(data).toMatchObject({
      name: "@scrapeloom/core",
      version: "0.1.0",
      license: "MIT",
      weeklyDownloads: null,
    });
    await expect(run(npmPackage, { inputs: { name: "Not A Name" } })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});

describe("catalog", () => {
  test("summarizes every definition", () => {
    expect(catalog).toHaveLength(entries.length);
    expect(catalog.find((entry) => entry.name === "github-repository")).toEqual({
      name: "github-repository",
      description: expect.stringContaining("GitHub"),
      category: "api",
      tags: expect.arrayContaining(["github"]),
      inputs: [
        { name: "owner", required: true },
        { name: "repo", required: true },
        {
          name: "token",
          required: false,
          description: "Optional GitHub token (fine-grained or classic).",
        },
      ],
      requires: [],
    });
    expect(catalog.find((entry) => entry.name === "article-text")?.requires).toEqual([
      "@mozilla/readability",
      "linkedom",
    ]);
    expect(getDefinition("product")).toBe(product);
    expect(getDefinition("nope")).toBeUndefined();
  });

  test("the README lists every definition", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    for (const name of Object.keys(definitions)) expect(readme).toContain(`\`${name}\``);
  });
});

describe("URLs", () => {
  test("findDefinitions routes site URLs to their definitions, generic ones last", async () => {
    const { findDefinitions } = await import("../src/index.ts");
    const github = findDefinitions("https://github.com/octo-org/hello-world/tree/main");
    expect(github[0]).toMatchObject({
      name: "github-repository",
      match: "pattern",
      inputs: { owner: "octo-org", repo: "hello-world" },
    });
    expect(github.slice(1).every((match) => match.match === "input")).toBe(true);
    expect(
      findDefinitions("https://www.npmjs.com/package/@scrapeloom/core/v/0.1.0")[0],
    ).toMatchObject({
      name: "npm-package",
      inputs: { name: "@scrapeloom/core" },
    });
    expect(findDefinitions("https://en.m.wikipedia.org/wiki/Ada_Lovelace")[0]).toMatchObject({
      name: "wikipedia-summary",
      inputs: { lang: "en", title: "Ada_Lovelace" },
    });
    expect(findDefinitions("https://news.example/a").map((match) => match.match)).not.toContain(
      "pattern",
    );
    expect(findDefinitions("not a url")).toEqual([]);
  });

  test("run with a URL instead of inputs", async () => {
    const data = await run<OutputOf<typeof githubRepository>>(githubRepository, {
      url: "https://github.com/octo-org/hello-world",
      fetch: replayFetch(await fixturesOf("github-repository")),
    });
    expect(data.fullName).toBe("octo-org/hello-world");
    const meta = await run<OutputOf<typeof pageMetadata>>(pageMetadata, {
      url: "https://news.example/2024/05/solar-record",
      fetch: replayFetch(await fixturesOf("page-metadata")),
    });
    expect(meta.title).toBe("Solar output hits record high");
  });
});
