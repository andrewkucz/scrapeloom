/** Variants of the hypermedia and discovery-document definitions that the fixtures don't cover. */
import { run } from "@scrapeloom/core";
import { loadFixtures, replayFetch } from "@scrapeloom/core/testing";
import { describe, expect, test } from "vite-plus/test";
import {
  activitypubOutbox,
  findDefinitions,
  jsonapiCollection,
  llmsTxt,
  type OutputOf,
  webAppManifest,
} from "../src/index.ts";

/** Serves `routes` by URL (404 otherwise) and records request headers. */
function serve(routes: Record<string, [string, string]>) {
  const headers: Headers[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    headers.push(new Headers(init?.headers));
    const route = routes[url];
    const response = new Response(route?.[1] ?? "not found", {
      status: route ? 200 : 404,
      headers: { "content-type": route?.[0] ?? "text/plain" },
    });
    return Object.defineProperty(response, "url", { value: url });
  };
  return { fetch, headers };
}

const AS2 = "application/activity+json";

describe("hypermedia definitions", () => {
  test("jsonapi-collection asks for the JSON:API media type", async () => {
    const fixtures = await loadFixtures(
      new URL("./fixtures/jsonapi-collection.json", import.meta.url).pathname,
    );
    const replay = replayFetch(fixtures);
    const accept: (string | null)[] = [];
    await run(jsonapiCollection, {
      inputs: jsonapiCollection.exampleInputs,
      fetch: async (url, init) => {
        accept.push(new Headers(init?.headers).get("accept"));
        return replay(url, init);
      },
    });
    expect(accept).toEqual(["application/vnd.api+json", "application/vnd.api+json"]);
  });

  test("jsonapi-collection follows link-object next links and accepts bracketed URLs", async () => {
    const fixtures = await loadFixtures(
      new URL("./fixtures/jsonapi-collection.json", import.meta.url).pathname,
    );
    const data = (await run(jsonapiCollection, {
      inputs: { url: "https://cms.example/jsonapi/articles?include=author,tags&sort=-created" },
      fetch: replayFetch(fixtures),
    })) as { id: string; author: { name: string } }[];
    expect(data.map((article) => article.id)).toEqual(["3", "2", "1"]);
    expect(data[0]?.author.name).toBe("Lena Park");
    // JSON:API query parameters are bracketed (page[size], fields[type]), which strict `uri` rejects.
    await expect(
      run(jsonapiCollection, {
        inputs: { url: "https://cms.example/jsonapi/articles?page[size]=2" },
        fetch: async () => new Response(JSON.stringify({ data: [{ type: "articles", id: "9" }] })),
      }),
    ).resolves.toEqual([{ id: "9", type: "articles" }]);
  });

  test("activitypub-outbox: inline items, an embedded first page, and the Accept header", async () => {
    const actor = (outbox: string) =>
      JSON.stringify({
        id: "https://a.example/u/x",
        type: "Service",
        preferredUsername: "x",
        outbox,
      });
    const item = (id: number) => ({
      id: `https://a.example/a/${id}`,
      type: "Create",
      object: { id: `https://a.example/n/${id}`, type: "Note", content: `<p>${id}</p>` },
    });

    // A collection that lists its items directly (no paging).
    const inline = serve({
      "https://a.example/u/x": [AS2, actor("https://a.example/u/x/outbox")],
      "https://a.example/u/x/outbox": [
        AS2,
        JSON.stringify({ type: "OrderedCollection", totalItems: 1, orderedItems: [item(1)] }),
      ],
    });
    const data = await run<OutputOf<typeof activitypubOutbox>>(activitypubOutbox, {
      inputs: { url: "https://a.example/u/x" },
      fetch: inline.fetch,
    });
    expect(data.outbox.items.map((activity) => activity.objectId)).toEqual([
      "https://a.example/n/1",
    ]);
    expect(inline.headers.every((headers) => headers.get("accept")?.startsWith(AS2))).toBe(true);

    // An unordered collection whose first page is embedded, then linked pages.
    const embedded = serve({
      "https://a.example/u/x": [AS2, actor("/u/x/outbox")],
      "https://a.example/u/x/outbox": [
        AS2,
        JSON.stringify({
          type: "Collection",
          first: {
            id: "https://a.example/u/x/outbox?page=1",
            type: "CollectionPage",
            items: [item(2)],
          },
        }),
      ],
      "https://a.example/u/x/outbox?page=1": [
        AS2,
        JSON.stringify({
          type: "CollectionPage",
          items: [item(2)],
          next: "https://a.example/u/x/outbox?page=2",
        }),
      ],
      "https://a.example/u/x/outbox?page=2": [
        AS2,
        JSON.stringify({ type: "CollectionPage", items: [item(1)] }),
      ],
    });
    const paged = await run<OutputOf<typeof activitypubOutbox>>(activitypubOutbox, {
      inputs: { url: "https://a.example/u/x" },
      fetch: embedded.fetch,
    });
    expect(paged.outbox).toMatchObject({
      totalItems: null,
      items: [
        { objectId: "https://a.example/n/2", content: "<p>2</p>" },
        { objectId: "https://a.example/n/1" },
      ],
    });
  });

  test("web-app-manifest: browser defaults, a cross-origin start_url, and no manifest", async () => {
    const page = `<link rel="manifest" href="https://cdn.example/m.json">`;
    const { fetch } = serve({
      "https://app.example/a/b": ["text/html", page],
      "https://cdn.example/m.json": [
        "application/manifest+json",
        JSON.stringify({
          short_name: "App",
          start_url: "/start",
          display: "kiosk",
          icons: [{ src: "i.png" }, { sizes: "1x1" }],
        }),
      ],
      "https://app.example/none": ["text/html", "<title>No manifest</title>"],
    });
    const data = await run<OutputOf<typeof webAppManifest>>(webAppManifest, {
      inputs: { url: "https://app.example/a/b" },
      fetch,
    });
    expect(data).toMatchObject({
      manifestUrl: "https://cdn.example/m.json",
      // start_url resolves to the manifest's origin, which is not the page's: the page URL is used.
      startUrl: "https://app.example/a/b",
      id: "https://app.example/a/b",
      scope: "https://app.example/a/",
      display: "browser",
      dir: "auto",
      name: null,
      shortName: "App",
      icons: [{ src: "https://cdn.example/i.png", sizes: null, type: null, purpose: "any" }],
      shortcuts: [],
      preferRelatedApplications: false,
    });
    await expect(
      run(webAppManifest, { inputs: { url: "https://app.example/none" }, fetch }),
    ).rejects.toMatchObject({ code: "MISSING_VALUE" });
  });

  test("llms-txt: llms.txt URLs route to it, other URLs don't", () => {
    expect(findDefinitions("https://docs.example/llms.txt")[0]).toMatchObject({
      name: "llms-txt",
      match: "pattern",
      inputs: { url: "https://docs.example/llms.txt" },
    });
    expect(findDefinitions("https://docs.example/guide").map((match) => match.name)).not.toContain(
      "llms-txt",
    );
    expect(llmsTxt.output).toBeDefined();
  });
});
