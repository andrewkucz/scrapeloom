/**
 * Server-rendered UI frameworks: Laravel Livewire (component snapshots),
 * Hotwire Turbo (Streams and Frames), and Phoenix LiveView (detection; the
 * rendered HTML is extracted with CSS).
 */
import { describe, expect, test } from "vite-plus/test";
import { decodeLivewireData } from "../src/embedded/livewire.ts";
import {
  discoverEmbeddedData,
  inspect,
  run,
  runWithReport,
  type ScraperDefinition,
  validateDefinition,
} from "../src/index.ts";
import { fixtureFetch, html, text } from "./helpers.ts";

const def = (definition: Omit<ScraperDefinition, "name" | "example">): ScraperDefinition =>
  ({ name: "test", example: null, ...definition }) as ScraperDefinition;

/** PHP `htmlspecialchars()` (ENT_QUOTES), as Blade's `{{ }}` escapes attribute JSON. */
const escapeAttribute = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/\//g, "\\/") // PHP json_encode escapes slashes by default.
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

// ---------------------------------------------------------------------------
// Livewire 3 fixtures: snapshots as Livewire's HandleComponents dehydrates them.

const postsSnapshot = {
  data: {
    search: "laravel",
    perPage: 10,
    sort: [["published_at", "desc"], { s: "arr" }],
    filters: [{ status: "published", tags: [["php", "laravel"], { s: "arr" }] }, { s: "arr" }],
    publishedAfter: ["2024-01-15T00:00:00.000000Z", { type: "carbon", s: "cbn" }],
    status: ["published", { class: "App\\Enums\\PostStatus", s: "enm" }],
    author: [null, { class: "App\\Models\\User", key: 42, s: "mdl" }],
    featured: [
      null,
      { keys: [3, 9], class: "App\\Models\\Post", modelClass: "App\\Models\\Post", s: "elcln" },
    ],
    form: [
      { title: "Draft <b>title</b>", body: 'It\'s "quoted" & escaped' },
      { class: "App\\Livewire\\Forms\\PostForm", s: "form" },
    ],
    posts: [
      [
        [{ id: 1, title: "Hello Livewire", url: "/posts/hello-livewire" }, { s: "arr" }],
        [{ id: 2, title: "Synthesizers", url: "/posts/synthesizers" }, { s: "arr" }],
      ],
      { class: "Illuminate\\Support\\Collection", s: "clctn" },
    ],
    stats: [{ views: 1200, likes: 31 }, { s: "std" }],
  },
  memo: {
    id: "x7Yb2kLmQp9RtVw3ZaCd",
    name: "posts.index",
    path: "posts",
    method: "GET",
    children: { "lw-3290158440-0": ["div", "Ab12Cd34Ef56Gh78Ij90"] },
    scripts: [],
    assets: [],
    errors: [],
    locale: "en",
  },
  checksum: "4f1c3b2a9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a",
};

const counterSnapshot = (id: string, count: number) => ({
  data: { count },
  memo: {
    id,
    name: "like-button",
    path: "posts",
    method: "GET",
    children: [],
    scripts: [],
    assets: [],
    errors: [],
    locale: "en",
  },
  checksum: `checksum-${id}`,
});

const livewirePage = `<!DOCTYPE html>
<html lang="en"><head>
  <meta name="csrf-token" content="pQkD8WvC1o2n3m4l5k6j7h8g9f0e">
  <title>Posts</title>
  <link href="/livewire/livewire.css" rel="stylesheet">
</head><body>
  <div wire:snapshot="${escapeAttribute(postsSnapshot)}" wire:effects="{&quot;listeners&quot;:[&quot;post-created&quot;],&quot;url&quot;:{&quot;search&quot;:{&quot;as&quot;:&quot;q&quot;,&quot;use&quot;:&quot;push&quot;,&quot;alwaysShow&quot;:false,&quot;except&quot;:null}}}" wire:id="x7Yb2kLmQp9RtVw3ZaCd">
    <input type="search" wire:model.live="search">
    <ul>
      <li class="post"><a href="/posts/hello-livewire">Hello Livewire</a>
        <div wire:snapshot="${escapeAttribute(counterSnapshot("Ab12Cd34Ef56Gh78Ij90", 7))}" wire:effects="[]" wire:id="Ab12Cd34Ef56Gh78Ij90"><button wire:click="like">7 likes</button></div>
      </li>
      <li class="post"><a href="/posts/synthesizers">Synthesizers</a>
        <div wire:snapshot="${escapeAttribute(counterSnapshot("Zz98Yy76Xx54Ww32Vv10", 3))}" wire:effects="[]" wire:id="Zz98Yy76Xx54Ww32Vv10"><button wire:click="like">3 likes</button></div>
      </li>
    </ul>
  </div>
  <aside id="sidebar">
    <div wire:snapshot="{&quot;data&quot;:[],&quot;memo&quot;:{&quot;id&quot;:&quot;Nn11Mm22&quot;,&quot;name&quot;:&quot;newsletter&quot;,&quot;path&quot;:&quot;posts&quot;,&quot;method&quot;:&quot;GET&quot;,&quot;children&quot;:[],&quot;scripts&quot;:[],&quot;assets&quot;:[],&quot;errors&quot;:[],&quot;locale&quot;:&quot;en&quot;},&quot;checksum&quot;:&quot;abc&quot;}" wire:effects="[]" wire:id="Nn11Mm22"><form wire:submit="subscribe"></form></div>
  </aside>
  <script src="/livewire/livewire.js?id=cc800bf4" data-csrf="pQkD8WvC1o2n3m4l5k6j7h8g9f0e" data-update-uri="/livewire/update" data-navigate-once="true"></script>
</body></html>`;

describe("Livewire", () => {
  test("Livewire 3: one candidate per component, synthesized values decoded", () => {
    const candidates = discoverEmbeddedData(livewirePage, { kinds: ["livewire"] });
    expect(
      candidates.map((candidate) => [candidate.name, (candidate.value as { id: string }).id]),
    ).toEqual([
      ["posts.index", "x7Yb2kLmQp9RtVw3ZaCd"],
      ["like-button", "Ab12Cd34Ef56Gh78Ij90"],
      ["like-button", "Zz98Yy76Xx54Ww32Vv10"],
      ["newsletter", "Nn11Mm22"],
    ]);
    const posts = candidates[0]!.value as Record<string, unknown>;
    expect(posts).toMatchObject({
      name: "posts.index",
      id: "x7Yb2kLmQp9RtVw3ZaCd",
      version: 3,
      parent: null,
      effects: {
        listeners: ["post-created"],
        url: { search: { as: "q", use: "push", alwaysShow: false, except: null } },
      },
    });
    expect(posts.data).toEqual({
      search: "laravel",
      perPage: 10,
      sort: ["published_at", "desc"],
      filters: { status: "published", tags: ["php", "laravel"] },
      publishedAfter: "2024-01-15T00:00:00.000000Z",
      status: "published",
      author: { class: "App\\Models\\User", key: 42 },
      featured: { keys: [3, 9], class: "App\\Models\\Post", modelClass: "App\\Models\\Post" },
      form: { title: "Draft <b>title</b>", body: 'It\'s "quoted" & escaped' },
      posts: [
        { id: 1, title: "Hello Livewire", url: "/posts/hello-livewire" },
        { id: 2, title: "Synthesizers", url: "/posts/synthesizers" },
      ],
      stats: { views: 1200, likes: 31 },
    });
    // The raw snapshot (memo, checksum, tuples) stays available.
    expect(posts.snapshot).toEqual(postsSnapshot);

    // Nested components point at their parent; PHP's empty `[]` becomes `{}`.
    expect(candidates[1]!.value).toMatchObject({
      parent: "x7Yb2kLmQp9RtVw3ZaCd",
      data: { count: 7 },
      effects: {},
    });
    expect(candidates[3]!.value).toMatchObject({ parent: null, data: {} });
  });

  test("embedded-json source and `from: { embedded }` select components by name", async () => {
    const { fetch } = fixtureFetch({ "https://blog.example/posts": html(livewirePage) });
    expect(
      await run(
        def({
          source: {
            type: "embedded-json",
            url: "https://blog.example/posts",
            kind: "livewire",
            match: "name = 'posts.index'",
          },
          extract: {
            fields: {
              search: { path: "/data/search" },
              titles: { jsonata: "data.posts.title", all: true },
              author: { path: "/data/author/key" },
            },
          },
        }),
        { fetch },
      ),
    ).toEqual({ search: "laravel", titles: ["Hello Livewire", "Synthesizers"], author: 42 });

    expect(
      await run(
        def({
          source: { type: "html", url: "https://blog.example/posts" },
          extract: {
            from: { embedded: { kind: "livewire", match: "name = 'like-button'", all: true } },
            all: true,
            fields: {
              id: { path: "/id" },
              likes: { path: "/data/count" },
              parent: { path: "/parent" },
            },
          },
        }),
        { fetch },
      ),
    ).toEqual([
      { id: "Ab12Cd34Ef56Gh78Ij90", likes: 7, parent: "x7Yb2kLmQp9RtVw3ZaCd" },
      { id: "Zz98Yy76Xx54Ww32Vv10", likes: 3, parent: "x7Yb2kLmQp9RtVw3ZaCd" },
    ]);
  });

  test("`selector` scopes discovery to component root elements", () => {
    const candidates = discoverEmbeddedData(livewirePage, {
      kinds: ["livewire"],
      selector: "#sidebar [wire\\:snapshot]",
    });
    expect(candidates.map((candidate) => candidate.name)).toEqual(["newsletter"]);
  });

  test("a malformed snapshot is skipped with a diagnostic; the others still decode", async () => {
    const page = `<div wire:snapshot="{&quot;data&quot;:{&quot;count&quot;:1},&quot;memo&quot;:{&quot;id&quot;:&quot;ok1&quot;,&quot;name&quot;:&quot;counter&quot;}}" wire:id="ok1"></div>
      <div wire:snapshot="{&quot;data&quot;:{&quot;count&quot;:&quot;memo&quot;:" wire:id="broken1"></div>
      <div wire:snapshot="{&quot;data&quot;:{},&quot;checksum&quot;:&quot;x&quot;}" wire:id="nomemo"></div>
      <div wire:snapshot="{&quot;data&quot;:{&quot;count&quot;:2},&quot;memo&quot;:{&quot;id&quot;:&quot;ok2&quot;,&quot;name&quot;:&quot;counter&quot;}}" wire:id="ok2"></div>`;
    const { fetch } = fixtureFetch({ "https://lw.example/": html(page) });
    const report = await runWithReport(
      def({
        source: { type: "embedded-json", url: "https://lw.example/", kind: "livewire", all: true },
        extract: { jsonata: "data.count", all: true },
      }),
      { fetch },
    );
    expect(report.data).toEqual([1, 2]);
    const skipped = report.diagnostics.filter((item) => item.code === "CANDIDATE_SKIPPED");
    expect(skipped.map((item) => item.message)).toEqual([
      expect.stringMatching(/^Skipped malformed livewire payload "broken1": wire:snapshot: /),
      'Skipped malformed livewire payload "nomemo": wire:snapshot is not a Livewire snapshot (expected an object with "data" and "memo")',
    ]);
  });

  test("Livewire 2 `wire:initial-data`", () => {
    const page = `<div wire:id="YxBGeC3VIyXbWQyLHxXZ" wire:initial-data="{&quot;fingerprint&quot;:{&quot;id&quot;:&quot;YxBGeC3VIyXbWQyLHxXZ&quot;,&quot;name&quot;:&quot;search-posts&quot;,&quot;locale&quot;:&quot;en&quot;,&quot;path&quot;:&quot;posts&quot;,&quot;method&quot;:&quot;GET&quot;,&quot;v&quot;:&quot;acj&quot;},&quot;effects&quot;:{&quot;listeners&quot;:[&quot;postAdded&quot;]},&quot;serverMemo&quot;:{&quot;children&quot;:[],&quot;errors&quot;:[],&quot;htmlHash&quot;:&quot;7c5a8f1e&quot;,&quot;data&quot;:{&quot;query&quot;:&quot;php&quot;,&quot;page&quot;:1,&quot;results&quot;:[{&quot;id&quot;:5,&quot;title&quot;:&quot;PHP 8.3&quot;}]},&quot;dataMeta&quot;:[],&quot;checksum&quot;:&quot;9d1b2c3a&quot;}}">
        <input wire:model="query"></div>`;
    expect(discoverEmbeddedData(page, { kinds: ["livewire"] })).toEqual([
      {
        kind: "livewire",
        name: "search-posts",
        value: {
          name: "search-posts",
          id: "YxBGeC3VIyXbWQyLHxXZ",
          version: 2,
          parent: null,
          data: { query: "php", page: 1, results: [{ id: 5, title: "PHP 8.3" }] },
          snapshot: expect.objectContaining({
            fingerprint: expect.any(Object),
            serverMemo: expect.any(Object),
          }),
          effects: { listeners: ["postAdded"] },
        },
      },
    ]);
  });

  test("is part of automatic discovery and the `embedded` representation", () => {
    expect(discoverEmbeddedData(livewirePage).filter((c) => c.kind === "livewire")).toHaveLength(4);
  });

  test("decodeLivewireData: tuples only, prototype-safe, unknown synths unwrapped", () => {
    expect(decodeLivewireData([1, 2])).toEqual([1, 2]);
    expect(decodeLivewireData([["a"], { s: "arr" }])).toEqual(["a"]);
    expect(decodeLivewireData([{ x: 1 }, { s: "future-synth", extra: true }])).toEqual({ x: 1 });
    expect(decodeLivewireData(["x", { notS: 1 }])).toEqual(["x", { notS: 1 }]);
    const decoded = decodeLivewireData(
      JSON.parse('[{"__proto__":{"polluted":true}},{"s":"arr"}]'),
    ) as Record<string, unknown>;
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(Object.hasOwn(decoded, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Hotwire Turbo

const TURBO_STREAM = "text/vnd.turbo-stream.html; charset=utf-8";

const streamResponse = `<turbo-stream action="append" target="messages"><template><div id="message_42" class="message">
  <span class="author">Ann</span><p class="body">Hello &amp; welcome</p>
</div></template></turbo-stream>
<turbo-stream action="append" target="messages"><template><div id="message_43" class="message">
  <span class="author">Bo</span><p class="body">Hi!</p>
</div></template></turbo-stream>
<turbo-stream action="replace" target="message_counter" method="morph"><template><span id="message_counter">43</span></template></turbo-stream>
<turbo-stream action="update" targets=".unread-badge"><template>0</template></turbo-stream>
<turbo-stream action="remove" target="message_7"></turbo-stream>
<turbo-stream action="refresh" request-id="a1b2c3"></turbo-stream>`;

describe("Turbo Streams", () => {
  test("template content is selectable with CSS and XPath", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://chat.example/rooms/1/messages": text(streamResponse, TURBO_STREAM),
    });
    const definition = def({
      source: {
        type: "html",
        url: "https://chat.example/rooms/1/messages",
        request: { headers: { Accept: "text/vnd.turbo-stream.html, text/html" } },
      },
      extract: {
        fields: {
          appended: {
            css: 'turbo-stream[action="append"][target="messages"] > template > .message',
            all: true,
            fields: {
              id: { css: ":scope", attr: "id" },
              author: { css: ".author" },
              body: { css: ".body" },
            },
          },
          counter: { xpath: "//turbo-stream[@target='message_counter']/template/span" },
          removed: { css: 'turbo-stream[action="remove"]', attr: "target", all: true },
          actions: {
            css: "turbo-stream",
            all: true,
            fields: {
              action: { css: ":scope", attr: "action" },
              target: { css: ":scope", attr: "target" },
              targets: { css: ":scope", attr: "targets" },
              html: { css: ":scope > template", value: "html" },
            },
          },
        },
      },
    });
    const data = (await run(definition, { fetch })) as Record<string, unknown>;
    expect(calls[0]!.headers.get("accept")).toBe("text/vnd.turbo-stream.html, text/html");
    expect(data.appended).toEqual([
      { id: "message_42", author: "Ann", body: "Hello & welcome" },
      { id: "message_43", author: "Bo", body: "Hi!" },
    ]);
    expect(data.counter).toBe("43");
    expect(data.removed).toEqual(["message_7"]);
    expect(data.actions).toEqual([
      expect.objectContaining({ action: "append", target: "messages", targets: null }),
      expect.objectContaining({ action: "append", target: "messages" }),
      {
        action: "replace",
        target: "message_counter",
        targets: null,
        html: '<span id="message_counter">43</span>',
      },
      { action: "update", target: null, targets: ".unread-badge", html: "0" },
      { action: "remove", target: "message_7", targets: null, html: null },
      { action: "refresh", target: null, targets: null, html: null },
    ]);
  });

  test("`action` is resolved as a URL on <form> only", async () => {
    const { fetch } = fixtureFetch({
      "https://chat.example/rooms/1": html(
        `<form action="/rooms/1/messages"></form><turbo-stream action="prepend" target="list"></turbo-stream>`,
      ),
    });
    expect(
      await run(
        def({
          source: { type: "html", url: "https://chat.example/rooms/1" },
          extract: {
            fields: {
              form: { css: "form", attr: "action" },
              stream: { css: "turbo-stream", attr: "action" },
              streamXpath: { xpath: "//turbo-stream/@action" },
              formXpath: { xpath: "//form/@action" },
            },
          },
        }),
        { fetch },
      ),
    ).toEqual({
      form: "https://chat.example/rooms/1/messages",
      stream: "prepend",
      streamXpath: "prepend",
      formXpath: "https://chat.example/rooms/1/messages",
    });
  });

  test("template HTML in a string (e.g. from JSON) is selectable too", async () => {
    const { fetch } = fixtureFetch({
      "https://chat.example/": html(`<template id="row"><li class="row"><b>A</b></li></template>`),
    });
    expect(
      await run(
        def({
          source: { type: "html", url: "https://chat.example/" },
          extract: {
            fields: {
              direct: { css: "template#row > li.row > b" },
              outer: { css: "template#row", value: "outerHtml" },
              viaString: { css: "template#row", value: "html", extract: { css: "li > b" } },
            },
          },
        }),
        { fetch },
      ),
    ).toEqual({
      direct: "A",
      outer: '<template id="row"><li class="row"><b>A</b></li></template>',
      viaString: "A",
    });
  });
});

describe("Turbo Frames", () => {
  const page = `<!DOCTYPE html><html><head>
    <meta name="turbo-refresh-method" content="morph">
    <script type="module" src="/assets/application-1a2b3c.js" data-turbo-track="reload"></script>
  </head><body>
    <turbo-cable-stream-source channel="Turbo::StreamsChannel" signed-stream-name="ImdpZDovL2Jsb2cvUG9zdC8xIg==--7e1f"></turbo-cable-stream-source>
    <turbo-frame id="post_1"><article><h1>Hello Turbo</h1></article></turbo-frame>
    <turbo-frame id="comments" src="/posts/1/comments" loading="lazy"><p>Loading comments…</p></turbo-frame>
  </body></html>`;
  // turbo-rails renders frame requests with a minimal layout: just the frame.
  const frame = `<html><head><meta name="csrf-token" content="t0k3n"></head><body>
    <turbo-frame id="comments">
      <div id="comment_1" class="comment"><p class="author">Ann</p><p class="body">Great post</p></div>
      <div id="comment_2" class="comment"><p class="author">Bo</p><p class="body">Thanks!</p></div>
    </turbo-frame></body></html>`;

  test("follow a lazy frame's src with the Turbo-Frame header", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://blog.example/posts/1": html(page),
      "https://blog.example/posts/1/comments": html(frame),
    });
    const data = await run(
      def({
        source: { type: "html", url: "https://blog.example/posts/1" },
        extract: {
          fields: {
            title: { css: "turbo-frame#post_1 h1" },
            comments: {
              css: "turbo-frame#comments[src]",
              extract: {
                follow: {
                  type: "html",
                  url: { css: ":scope", attr: "src" },
                  variables: { frame: { css: ":scope", attr: "id" } },
                  request: { headers: { "Turbo-Frame": { jsonata: "frame" } } },
                },
                extract: {
                  css: "turbo-frame#comments > .comment",
                  all: true,
                  fields: { author: { css: ".author" }, body: { css: ".body" } },
                },
              },
            },
          },
        },
      }),
      { fetch },
    );
    expect(data).toEqual({
      title: "Hello Turbo",
      comments: [
        { author: "Ann", body: "Great post" },
        { author: "Bo", body: "Thanks!" },
      ],
    });
    expect(calls[1]!.url).toBe("https://blog.example/posts/1/comments");
    expect(calls[1]!.headers.get("turbo-frame")).toBe("comments");
  });

  test("inspect() reports frames, stream sources, and Turbo markers", async () => {
    const report = await inspect({
      content: page,
      url: "https://blog.example/posts/1",
      contentType: "text/html",
    });
    expect(report.frameworks).toEqual([
      {
        framework: "turbo",
        summary: expect.stringMatching(/^Hotwire Turbo: 2 frames \(1 loaded from a src/),
        frames: [
          { id: "post_1", src: null, loading: "eager", selector: "turbo-frame#post_1" },
          {
            id: "comments",
            src: "https://blog.example/posts/1/comments",
            loading: "lazy",
            selector: "turbo-frame#comments",
          },
        ],
        streams: [],
        streamSources: 1,
      },
    ]);
  });
});

describe("inspect() with server-rendered UI frameworks", () => {
  test("Livewire: components reported, one verified suggestion per component name", async () => {
    const report = await inspect({
      content: livewirePage,
      url: "https://blog.example/posts",
      contentType: "text/html",
    });
    expect(report.frameworks).toEqual([
      {
        framework: "livewire",
        summary: expect.stringContaining(
          "Livewire 3: 4 components (posts.index, like-button, newsletter)",
        ),
        version: 3,
        components: [
          { name: "posts.index", id: "x7Yb2kLmQp9RtVw3ZaCd", parent: null },
          { name: "like-button", id: "Ab12Cd34Ef56Gh78Ij90", parent: "x7Yb2kLmQp9RtVw3ZaCd" },
          { name: "like-button", id: "Zz98Yy76Xx54Ww32Vv10", parent: "x7Yb2kLmQp9RtVw3ZaCd" },
          { name: "newsletter", id: "Nn11Mm22", parent: null },
        ],
        updateUri: "/livewire/update",
      },
    ]);
    const livewire = report.suggestions.filter((s) => s.title.startsWith("Livewire component"));
    expect(livewire.map((s) => s.title)).toEqual([
      "Livewire component (posts.index)",
      "Livewire component (like-button)",
      "Livewire component (newsletter)",
    ]);
    expect(livewire[0]!.definition.source).toMatchObject({
      kind: "livewire",
      match: 'name = "posts.index"',
    });
    expect(livewire[0]!.definition.example).toMatchObject({
      name: "posts.index",
      data: { search: "laravel" },
    });
    expect(livewire[1]!.definition.source).toMatchObject({ all: true });
    expect(livewire[1]!.definition.example).toHaveLength(2);
    for (const suggestion of livewire)
      expect(validateDefinition(suggestion.definition)).toEqual([]);
  });

  test("Turbo Stream response: format html, verified stream-actions suggestion", async () => {
    const { fetch } = fixtureFetch({
      "https://chat.example/rooms/1/messages": text(streamResponse, TURBO_STREAM),
    });
    const report = await inspect("https://chat.example/rooms/1/messages", { fetch });
    expect(report.format).toBe("html");
    expect(report.frameworks[0]).toMatchObject({
      framework: "turbo",
      streams: [
        { action: "append", target: "messages", targets: null },
        { action: "append", target: "messages", targets: null },
        { action: "replace", target: "message_counter", targets: null },
        { action: "update", target: null, targets: ".unread-badge" },
        { action: "remove", target: "message_7", targets: null },
        { action: "refresh", target: null, targets: null },
      ],
    });
    const suggestion = report.suggestions.find((s) => s.title === "Turbo Stream actions (6)")!;
    expect(suggestion.definition.source).toMatchObject({
      type: "html",
      request: { headers: { Accept: "text/vnd.turbo-stream.html, text/html" } },
    });
    expect((suggestion.definition.example as unknown[])[0]).toMatchObject({
      action: "append",
      target: "messages",
      html: expect.stringContaining('<div id="message_42" class="message">'),
    });
    expect(validateDefinition(suggestion.definition)).toEqual([]);
  });

  test("Phoenix LiveView: detection only; the rendered HTML is extracted with CSS", async () => {
    const page = `<!DOCTYPE html><html lang="en"><head>
      <meta name="csrf-token" content="Ag1BCxUtHRAKMH4ZDAkTJDs8BRI-AhkDhQ2fe7Cx">
      <script defer phx-track-static type="text/javascript" src="/assets/app-2f3c.js"></script>
    </head><body>
      <div id="phx-GBsi_6M7paYhySQj" data-phx-main data-phx-session="SFMyNTY.g2gDaAJhBXQAAAAIZAACaWRtAAAAFHBoeC1HQnNpXzZNN3BhWWh5U1Fq.Fz8vRzB0" data-phx-static="SFMyNTY.g2gDaAJhBXQAAAADZAAKYXNzaWduX25ldw.qZ1c">
        <header><h1>Products</h1></header>
        <div id="products" phx-update="stream">
          <div id="products-1" class="product"><h2>Widget</h2><span class="price">$5.00</span></div>
          <div id="products-2" class="product"><h2>Gadget</h2><span class="price">$7.50</span></div>
        </div>
        <div id="cart" data-phx-component="1"><span class="count">2</span></div>
        <div id="phx-GBsi_7NchildView" data-phx-session="SFMyNTY.g2gDaAJhBXQ.child" data-phx-static="" data-phx-parent-id="phx-GBsi_6M7paYhySQj"><p>Live chat</p></div>
      </div>
    </body></html>`;
    const report = await inspect({
      content: page,
      url: "https://shop.example/products",
      contentType: "text/html",
    });
    expect(report.frameworks).toEqual([
      {
        framework: "phoenix-liveview",
        summary: expect.stringContaining(
          "Phoenix LiveView: 2 LiveViews, 1 LiveComponent, 1 stream.",
        ),
        views: [
          { id: "phx-GBsi_6M7paYhySQj", main: true, parent: null, sticky: false },
          {
            id: "phx-GBsi_7NchildView",
            main: false,
            parent: "phx-GBsi_6M7paYhySQj",
            sticky: false,
          },
        ],
        components: 1,
        streams: ["products"],
      },
    ]);
    // No fake "data" kind: the session tokens are not decoded or reported as embedded data.
    expect(report.embedded).toEqual([]);

    const { fetch } = fixtureFetch({ "https://shop.example/products": html(page) });
    expect(
      await run(
        def({
          source: { type: "html", url: "https://shop.example/products" },
          extract: {
            css: '[data-phx-main] [phx-update="stream"] > [id]',
            all: true,
            fields: {
              id: { css: ":scope", attr: "id" },
              name: { css: "h2" },
              price: { css: ".price", transform: "number" },
            },
          },
        }),
        { fetch },
      ),
    ).toEqual([
      { id: "products-1", name: "Widget", price: 5 },
      { id: "products-2", name: "Gadget", price: 7.5 },
    ]);
  });

  test("pages without these frameworks report none", async () => {
    const report = await inspect({ content: "<h1>Plain</h1>", contentType: "text/html" });
    expect(report.frameworks).toEqual([]);
  });
});
