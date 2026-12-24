import { describe, expect, test } from "vite-plus/test";
import {
  inspect,
  run,
  validateDefinition,
  type FetchLike,
  type InspectReport,
} from "../src/index.ts";
import { fixtureFetch, html, json, text } from "./helpers.ts";

const page = (head: string, body = "<h1>Hello</h1>") =>
  html(`<!doctype html><html><head><title>Page</title>${head}</head><body>${body}</body></html>`);

const WP = "https://blog.example";
const wordpressHead = `
  <link rel="https://api.w.org/" href="${WP}/wp-json/">
  <link rel="alternate" title="JSON" type="application/json" href="${WP}/wp-json/wp/v2/posts/42">
  <link rel="alternate" type="application/json+oembed" href="${WP}/wp-json/oembed/1.0/embed?url=https%3A%2F%2Fblog.example%2Fhello-world%2F">
  <link rel="alternate" type="text/xml+oembed" href="${WP}/wp-json/oembed/1.0/embed?url=https%3A%2F%2Fblog.example%2Fhello-world%2F&#038;format=xml">
  <link rel="alternate" type="application/rss+xml" title="Feed" href="${WP}/feed/">
  <link rel="manifest" href="/site.webmanifest">`;

const post = (id: number, title: string) => ({
  id,
  date_gmt: "2024-05-10T08:00:00",
  modified_gmt: "2024-05-11T08:00:00",
  slug: title.toLowerCase().replace(/\W+/g, "-"),
  type: "post",
  link: `${WP}/${title.toLowerCase().replace(/\W+/g, "-")}/`,
  title: { rendered: `${title} &#8220;now&#8221;` },
  content: { rendered: `<p>About ${title}.</p>`, protected: false },
  excerpt: { rendered: `<p>About ${title} [&hellip;]</p>` },
  author: 2,
  categories: [5],
  tags: [],
});

const wordpressRoutes = {
  [`${WP}/hello-world/`]: page(wordpressHead),
  [`${WP}/wp-json/wp/v2/posts/42`]: json(post(42, "Hello world")),
  [`${WP}/wp-json/wp/v2/posts`]: json([post(42, "Hello world"), post(41, "Older")], {
    headers: { link: `<${WP}/wp-json/wp/v2/posts?page=2>; rel="next"` },
  }),
  [`${WP}/wp-json/oembed/1.0/embed?url=https%3A%2F%2Fblog.example%2Fhello-world%2F`]: json({
    version: "1.0",
    type: "rich",
    title: "Hello world",
    author_name: "Lena",
    author_url: `${WP}/author/lena/`,
    provider_name: "Example Blog",
    provider_url: WP,
    width: "600",
    height: 338,
    html: "<blockquote>Hello world</blockquote>",
  }),
  [`${WP}/site.webmanifest`]: text(
    JSON.stringify({
      name: "Example Blog",
      start_url: "/",
      icons: [{ src: "/icon.png", sizes: "192x192" }],
    }),
    "application/manifest+json",
  ),
};

const byName = (report: InspectReport, suffix: string) =>
  report.suggestions.find((suggestion) => suggestion.definition.name.endsWith(suffix));

/** Every endpoint suggestion is valid and reproduces its example with the same fetch. */
async function expectRunnable(report: InspectReport, fetch: FetchLike, names: string[]) {
  for (const name of names) {
    const suggestion = byName(report, name);
    expect(suggestion, name).toBeDefined();
    const definition = suggestion!.definition;
    expect(validateDefinition(definition)).toEqual([]);
    const output = await run({ ...definition, source: { ...definition.source } }, { fetch });
    expect(JSON.stringify(output)).toContain(JSON.stringify(definition.example).slice(1, 30));
  }
}

describe("inspect: linked endpoints", () => {
  test("lists linked endpoints without fetching them by default", async () => {
    const { fetch, calls } = fixtureFetch(wordpressRoutes);
    const report = await inspect(`${WP}/hello-world/`, { fetch });
    expect(calls).toHaveLength(1);
    expect(report.linkedEndpoints).toEqual([
      {
        kind: "oembed",
        url: `${WP}/wp-json/oembed/1.0/embed?url=https%3A%2F%2Fblog.example%2Fhello-world%2F`,
        rel: ["alternate"],
        type: "application/json+oembed",
        sources: ["html"],
        summary: expect.stringContaining("oEmbed JSON"),
        status: null,
      },
      {
        kind: "oembed",
        url: `${WP}/wp-json/oembed/1.0/embed?url=https%3A%2F%2Fblog.example%2Fhello-world%2F&format=xml`,
        rel: ["alternate"],
        type: "text/xml+oembed",
        sources: ["html"],
        summary: expect.stringContaining("not fetched"),
        status: null,
      },
      {
        kind: "wordpress-resource",
        url: `${WP}/wp-json/wp/v2/posts/42`,
        rel: ["alternate"],
        type: "application/json",
        title: "JSON",
        sources: ["html"],
        summary: expect.any(String),
        status: null,
      },
      {
        kind: "wordpress-api",
        url: `${WP}/wp-json/`,
        rel: ["https://api.w.org/"],
        sources: ["html"],
        summary: `WordPress REST API root. The posts collection is ${WP}/wp-json/wp/v2/posts.`,
        status: null,
      },
      {
        kind: "manifest",
        url: `${WP}/site.webmanifest`,
        rel: ["manifest"],
        sources: ["html"],
        summary: expect.any(String),
        status: null,
      },
    ]);
    // The RSS alternate stays a feed (and is not a linked endpoint).
    expect(report.feeds.map((feed) => feed.href)).toContain(`${WP}/feed/`);
    expect(report.suggestions.some((item) => item.definition.source.type === "json")).toBe(false);
  });

  test("WordPress: oEmbed, the post, the posts collection, and the manifest, verified", async () => {
    const { fetch, calls } = fixtureFetch(wordpressRoutes);
    const report = await inspect(`${WP}/hello-world/`, {
      fetch,
      fetchEndpoints: true,
      limit: 20,
      request: { headers: { "X-Test": "1" } },
    });
    // The page, then one request per fetchable endpoint (not the XML oEmbed).
    expect(calls.map((call) => call.url).sort()).toEqual(
      [
        `${WP}/hello-world/`,
        `${WP}/site.webmanifest`,
        `${WP}/wp-json/oembed/1.0/embed?url=https%3A%2F%2Fblog.example%2Fhello-world%2F`,
        `${WP}/wp-json/wp/v2/posts`,
        `${WP}/wp-json/wp/v2/posts/42`,
      ].sort(),
    );
    for (const call of calls) expect(call.headers.get("x-test")).toBe("1");
    const manifestCall = calls.find((call) => call.url.endsWith(".webmanifest"))!;
    expect(manifestCall.headers.get("accept")).toContain("application/manifest+json");
    expect(report.linkedEndpoints.map((item) => [item.kind, item.status])).toEqual([
      ["oembed", 200],
      ["oembed", null],
      ["wordpress-resource", 200],
      ["wordpress-api", 200],
      ["manifest", 200],
    ]);

    const oembed = byName(report, "-oembed")!;
    expect(oembed.title).toBe("oEmbed rich (Example Blog)");
    expect(oembed.description).toContain('"oembed" definition in @scrapeloom/definitions');
    expect(oembed.definition.source).toEqual({
      type: "json",
      url: `${WP}/wp-json/oembed/1.0/embed?url=https%3A%2F%2Fblog.example%2Fhello-world%2F`,
    });
    // The curated oembed definition's output shape.
    expect(oembed.definition.example).toEqual({
      type: "rich",
      title: "Hello world",
      authorName: "Lena",
      authorUrl: `${WP}/author/lena/`,
      providerName: "Example Blog",
      providerUrl: WP,
      thumbnailUrl: null,
      width: 600,
      height: 338,
      html: "<blockquote>Hello world</blockquote>",
    });

    const current = byName(report, "-wordpress-post")!;
    expect(current.title).toBe("WordPress REST API post (id 42)");
    expect(current.definition.example).toEqual({
      id: 42,
      title: "Hello world “now”",
      excerpt: "About Hello world […]",
      link: `${WP}/hello-world/`,
      slug: "hello-world",
      publishedAt: "2024-05-10T08:00:00.000Z",
      modifiedAt: "2024-05-11T08:00:00.000Z",
      author: 2,
      categories: [5],
      tags: [],
      content: "<p>About Hello world.</p>",
    });

    const posts = byName(report, "-wordpress-posts")!;
    expect(posts.title).toBe("WordPress posts (2+)");
    expect(posts.description).toContain('"wordpress-posts" definition');
    expect(posts.definition.source).toEqual({
      type: "json",
      url: `${WP}/wp-json/wp/v2/posts`,
      pagination: {
        type: "next",
        next: { from: "response", jsonata: "links['next' in rel][0].href" },
        maxPages: 5,
      },
    });
    expect(posts.definition.example).toHaveLength(2);

    const manifest = byName(report, "-manifest")!;
    expect(manifest.description).toContain('"web-app-manifest" definition');
    expect(manifest.definition.example).toMatchObject({
      name: "Example Blog",
      startUrl: `${WP}/`,
      icons: [{ src: `${WP}/icon.png`, sizes: "192x192", type: null }],
    });

    // Linked-endpoint suggestions come before the page's generic ones (metadata).
    const names = report.suggestions.map((item) => item.definition.name);
    expect(names.indexOf("blog-example-oembed")).toBeLessThan(
      names.indexOf("blog-example-metadata"),
    );
    await expectRunnable(report, fetch, ["-oembed", "-wordpress-post", "-manifest"]);
  });

  test("Link header links merge with <link> elements", async () => {
    const { fetch, calls } = fixtureFetch({
      [`${WP}/hello-world/`]: page(
        `<link rel="alternate" type="application/json" href="${WP}/wp-json/wp/v2/posts/42">`,
        "",
      ),
      ...Object.fromEntries(
        Object.entries(wordpressRoutes).filter(([url]) => url.includes("/wp/v2/")),
      ),
    });
    const pageResponse = page("");
    const { fetch: headerFetch } = fixtureFetch({
      [`${WP}/hello-world/`]: {
        ...pageResponse,
        body: `<!doctype html><html><head><link rel="alternate" type="application/json" href="${WP}/wp-json/wp/v2/posts/42"></head><body></body></html>`,
        headers: {
          ...pageResponse.headers,
          link: '</wp-json/>; rel="https://api.w.org/", </wp-json/wp/v2/posts/42>; rel="alternate"; title="JSON"; type="application/json", </?p=42>; rel=shortlink, <https://other.example/x.json>; rel=alternate; type="application/json"; anchor="https://other.example/"',
        },
      },
    });
    const report = await inspect(`${WP}/hello-world/`, { fetch: headerFetch });
    expect(report.linkedEndpoints).toEqual([
      expect.objectContaining({
        kind: "wordpress-resource",
        url: `${WP}/wp-json/wp/v2/posts/42`,
        sources: ["html", "header"],
        title: "JSON",
      }),
      expect.objectContaining({
        kind: "wordpress-api",
        url: `${WP}/wp-json/`,
        sources: ["header"],
      }),
    ]);

    // Without the API root, a /wp-json/ alternate is still recognised.
    const htmlOnly = await inspect(`${WP}/hello-world/`, { fetch, fetchEndpoints: true });
    expect(htmlOnly.linkedEndpoints.map((item) => item.kind)).toEqual(["wordpress-resource"]);
    expect(calls).toHaveLength(2);
    expect(byName(htmlOnly, "-wordpress-post")).toBeDefined();
  });

  test("ActivityPub: actor and note, requested as application/activity+json", async () => {
    const actorPage = "https://social.example/@lena";
    const notePage = "https://social.example/@lena/105";
    const { fetch, calls } = fixtureFetch({
      [actorPage]: page(
        `<link href="https://social.example/users/lena" rel="alternate" type="application/activity+json">`,
      ),
      [notePage]: page(
        `<link href="https://social.example/users/lena/statuses/105" rel="alternate" type='application/ld+json; profile="https://www.w3.org/ns/activitystreams"'>`,
      ),
      "https://social.example/users/lena": text(
        JSON.stringify({
          "@context": ["https://www.w3.org/ns/activitystreams"],
          id: "https://social.example/users/lena",
          type: "Person",
          preferredUsername: "lena",
          name: "Lena Park",
          summary: "<p>Photographer.</p>",
          url: "https://social.example/@lena",
          icon: { type: "Image", url: "https://files.social.example/lena.jpg" },
          published: "2022-11-05T00:00:00Z",
          outbox: "https://social.example/users/lena/outbox",
        }),
        "application/activity+json; charset=utf-8",
      ),
      "https://social.example/users/lena/statuses/105": text(
        JSON.stringify({
          "@context": ["https://www.w3.org/ns/activitystreams"],
          id: "https://social.example/users/lena/statuses/105",
          type: "Note",
          url: "https://social.example/@lena/105",
          attributedTo: "https://social.example/users/lena",
          published: "2024-05-12T05:40:00Z",
          content: "<p>Sunrise</p>",
          summary: null,
          sensitive: false,
          inReplyTo: null,
          attachment: [{ type: "Document", mediaType: "image/jpeg", url: "https://f/x.jpg" }],
        }),
        "application/activity+json",
      ),
    });
    const report = await inspect(actorPage, { fetch, fetchEndpoints: true });
    expect(report.linkedEndpoints).toEqual([
      expect.objectContaining({ kind: "activitypub", status: 200 }),
    ]);
    expect(calls[1]!.headers.get("accept")).toMatch(/^application\/activity\+json/);
    const actor = byName(report, "-activitypub")!;
    expect(actor.title).toBe("ActivityPub actor (Person)");
    expect(actor.description).toContain('"activitypub-outbox" definition');
    expect(actor.definition.source).toEqual({
      type: "json",
      url: "https://social.example/users/lena",
      request: { headers: { Accept: expect.stringContaining("application/activity+json") } },
    });
    expect(actor.definition.example).toEqual({
      id: "https://social.example/users/lena",
      type: "Person",
      username: "lena",
      name: "Lena Park",
      summary: "Photographer.",
      url: "https://social.example/@lena",
      icon: "https://files.social.example/lena.jpg",
      published: "2022-11-05T00:00:00.000Z",
      outbox: "https://social.example/users/lena/outbox",
    });
    await expectRunnable(report, fetch, ["-activitypub"]);

    const note = await inspect(notePage, { fetch, fetchEndpoints: true });
    expect(byName(note, "-activitypub")!.definition.example).toMatchObject({
      type: "Note",
      url: "https://social.example/@lena/105",
      attributedTo: "https://social.example/users/lena",
      content: "<p>Sunrise</p>",
      attachments: [{ type: "Document", mediaType: "image/jpeg", url: "https://f/x.jpg" }],
    });
  });

  test("failed endpoints (401 ActivityPub, 404 oEmbed, network errors) get no suggestion", async () => {
    const { fetch } = fixtureFetch({
      "https://social.example/@lena": page(`
        <link href="https://social.example/users/lena" rel="alternate" type="application/activity+json">
        <link rel="alternate" type="application/json+oembed" href="https://social.example/api/oembed?url=x">
        <link rel="manifest" href="https://social.example/manifest.json">`),
      "https://social.example/users/lena": { status: 401, body: "Request not signed" },
      "https://social.example/manifest.json": () => {
        throw new TypeError("fetch failed");
      },
    });
    const report = await inspect("https://social.example/@lena", { fetch, fetchEndpoints: true });
    expect(report.status).toBe(200);
    expect(report.linkedEndpoints.map((item) => [item.kind, item.status])).toEqual([
      ["oembed", 404],
      ["activitypub", 401],
      ["manifest", null],
    ]);
    expect(report.suggestions.some((item) => item.definition.source.type === "json")).toBe(false);
    expect(report.suggestions.map((item) => item.title)).toContain("Page metadata");
  });

  test("generic JSON alternates, recognised formats, and non-JSON responses", async () => {
    const { fetch } = fixtureFetch({
      "https://api.example/articles": page(`
        <link rel="alternate" type="application/vnd.api+json" href="/api/articles">
        <link rel="alternate" type="application/ld+json" title="Data" href="/articles.jsonld">
        <link rel="alternate" type="application/json" href="/broken.json">
        <link rel="alternate" type="application/feed+json" href="/feed.json">
        <link rel="alternate" type="text/html" hreflang="fr" href="/fr/articles">`),
      "https://api.example/api/articles": text(
        JSON.stringify({ data: [{ type: "articles", id: "1", attributes: { title: "Hi" } }] }),
        "application/vnd.api+json",
      ),
      "https://api.example/articles.jsonld": text(
        JSON.stringify({ "@context": "https://schema.org", "@type": "ItemList", name: "All" }),
        "application/ld+json",
      ),
      "https://api.example/broken.json": html("<p>not json</p>"),
    });
    const report = await inspect("https://api.example/articles", {
      fetch,
      fetchEndpoints: true,
      limit: 20,
    });
    expect(report.linkedEndpoints.map((item) => [item.url, item.type, item.status])).toEqual([
      ["https://api.example/api/articles", "application/vnd.api+json", 200],
      ["https://api.example/articles.jsonld", "application/ld+json", 200],
      ["https://api.example/broken.json", "application/json", 200],
    ]);
    const jsonApi = report.suggestions.find((item) => item.title.startsWith("JSON:API"))!;
    expect(jsonApi.title).toBe("JSON:API resources (1) (linked alternate)");
    expect(jsonApi.definition.extract).toEqual({ transform: "jsonApi" });
    expect(jsonApi.definition.example).toEqual([{ id: "1", type: "articles", title: "Hi" }]);
    const ld = report.suggestions.find((item) => item.title.startsWith("Linked JSON alternate"))!;
    expect(ld.title).toBe('Linked JSON alternate (application/ld+json, "Data")');
    expect(ld.definition.example).toMatchObject({ "@type": "ItemList" });
    expect(
      report.suggestions.filter((item) => item.definition.source.type === "json"),
    ).toHaveLength(2);
  });

  test("extra requests are capped at 5, route data first", async () => {
    const alternates = Array.from(
      { length: 7 },
      (_, index) => `<link rel="alternate" type="application/json" href="/data/${index}.json">`,
    ).join("");
    const { fetch, calls } = fixtureFetch({
      "https://many.example/": page(alternates),
      "https://many.example/data/*": json({ ok: true }),
    });
    const report = await inspect("https://many.example/", { fetch, fetchEndpoints: true });
    expect(calls).toHaveLength(6);
    expect(report.linkedEndpoints.map((item) => item.status)).toEqual([
      200,
      200,
      200,
      200,
      200,
      null,
      null,
    ]);
    expect(report.skipped).toEqual([
      "endpoint https://many.example/data/5.json: not fetched (fetchEndpoints makes at most 5 requests)",
      "endpoint https://many.example/data/6.json: not fetched (fetchEndpoints makes at most 5 requests)",
    ]);
  });

  test("an endpoint at the page's own URL (content negotiation) is verified against its response", async () => {
    const url = "https://social.example/notes/1";
    const { fetch } = fixtureFetch({
      [url]: (_, init) =>
        new Headers(init?.headers).get("accept")?.startsWith("application/activity+json")
          ? text(
              JSON.stringify({ id: url, type: "Note", content: "<p>Hi</p>" }),
              "application/activity+json",
            )
          : page(`<link rel="alternate" type="application/activity+json" href="${url}">`),
    });
    const report = await inspect(url, { fetch, fetchEndpoints: true });
    expect(byName(report, "-activitypub")!.definition.example).toMatchObject({
      id: url,
      type: "Note",
      content: "<p>Hi</p>",
    });
  });

  test("JSON responses with a Link rel=next header get next pagination", async () => {
    const { fetch } = fixtureFetch({
      "https://api.example/repos": json(
        [
          { id: 1, name: "a" },
          { id: 2, name: "b" },
        ],
        {
          headers: { link: '<https://api.example/repos?page=2>; rel="next"' },
        },
      ),
    });
    const report = await inspect("https://api.example/repos", { fetch });
    const items = report.suggestions.find((item) => item.title.startsWith("JSON array"))!;
    expect(items.definition.source).toMatchObject({
      pagination: { type: "next", next: { from: "response" } },
    });
  });

  test("a POST page: suggestions keep the method and body, endpoints are plain GETs", async () => {
    const { fetch, calls } = fixtureFetch(wordpressRoutes);
    const report = await inspect(`${WP}/hello-world/`, {
      fetch,
      fetchEndpoints: true,
      limit: 20,
      request: { method: "post", body: { type: "form", value: { q: "hello" } } },
    });
    const pageCall = calls.find((call) => call.url === `${WP}/hello-world/`)!;
    expect(pageCall.init?.method).toBe("POST");
    expect(pageCall.body).toBe("q=hello");
    for (const call of calls.filter((call) => call !== pageCall)) {
      expect(call.init?.method ?? "GET").toBe("GET");
      expect(call.body).toBeUndefined();
    }
    const pageSuggestions = report.suggestions.filter(
      (item) => item.definition.source.url === `${WP}/hello-world/`,
    );
    expect(pageSuggestions.length).toBeGreaterThan(0);
    for (const item of pageSuggestions) {
      expect(item.definition.source.request).toMatchObject({
        method: "POST",
        body: { type: "form", value: { q: "hello" } },
      });
      expect(validateDefinition(item.definition)).toEqual([]);
    }
    const endpointSuggestions = report.suggestions.filter(
      (item) => item.definition.source.url !== `${WP}/hello-world/`,
    );
    expect(endpointSuggestions.length).toBeGreaterThan(0);
    for (const item of endpointSuggestions) {
      expect(item.definition.source.request?.method).toBeUndefined();
    }
  });

  test("a raw fetchOptions body is carried as a text body", async () => {
    const { fetch } = fixtureFetch({ "https://api.example/search": json({ items: [{ id: 1 }] }) });
    const report = await inspect("https://api.example/search", {
      fetch,
      fetchOptions: {
        method: "POST",
        body: '{"q":"x"}',
        headers: { "Content-Type": "application/json" },
      },
    });
    expect(report.suggestions[0]?.definition.source.request).toEqual({
      method: "POST",
      body: { type: "text", value: '{"q":"x"}', contentType: "application/json" },
    });
  });
});
