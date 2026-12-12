# Inspecting pages

`inspect()` is the fastest way to start a definition. Give it a URL (or content you already have). It reports everything ScrapeLoom can extract from the page, and proposes **ready-to-run definitions**. Each suggestion has been run against the page, so its `example` is real output.

```ts
import { inspect } from "@scrapeloom/core";

const report = await inspect("https://shop.example/collections/shoes");

for (const suggestion of report.suggestions) {
  console.log(suggestion.title, "→", JSON.stringify(suggestion.definition.example).slice(0, 80));
}
// JSON-LD ItemList → {"@context":"https://schema.org","@type":"ItemList",...}
// Next.js __NEXT_DATA__ (__NEXT_DATA__) → {"collection":{"title":"Shoes",...}}
// List of 24 items (ul.product-grid > li.product-card) → [{"title":"Trail Runner 3","url":...}]
// Table with 6 rows (table.size-chart) → [{"US":"8","EU":"41",...}]
// Page metadata → {"title":"Shoes – Example Outfitters",...}

const definition = report.suggestions[0]!.definition; // valid, runnable, with a real example
```

## What it looks at

| Report field                        | Contents                                                                                                                                                                                                                                                                                                   |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`                            | `html`, `json`, `xml`, `feed`, `sitemap`, `rsc`, `csv`, `sse`, `ical`, or `text` (from `Content-Type` and content sniffing).                                                                                                                                                                               |
| `status`, `finalUrl`                | The response status (error pages are reported, not thrown) and the URL after redirects.                                                                                                                                                                                                                    |
| `botProtection`                     | `{ provider, reason }` when the response is a challenge or block page (Cloudflare, Akamai, DataDome, ...), else `null`.                                                                                                                                                                                    |
| `title`                             | The page title.                                                                                                                                                                                                                                                                                            |
| `embedded`                          | Every embedded payload (`json-ld`, `next-data`, `nuxt`, `sveltekit`, `shopify`, script state, ...) with a one-line summary and the `selector` that picks it.                                                                                                                                               |
| `jsonLd`                            | JSON-LD nodes by `@type`.                                                                                                                                                                                                                                                                                  |
| `microdata`, `rdfa`, `microformats` | Item types and property names.                                                                                                                                                                                                                                                                             |
| `openGraph`                         | Open Graph, grouped into objects.                                                                                                                                                                                                                                                                          |
| `feeds`                             | RSS/Atom/JSON Feed links: candidates for a `feed` source.                                                                                                                                                                                                                                                  |
| `rsc`                               | Counts of React Server Component elements and props, when the page is a Next.js App Router page.                                                                                                                                                                                                           |
| `lists`                             | **Repeated structures** (product grids, result lists, cards): an item selector, the number of elements it matches (`count`), and proposed fields (`title`, `url`, `image`, `price`). Selectors are checked to match exactly one container, with a positional path as the fallback.                         |
| `tables`                            | Tables with their selectors, row counts, and column names.                                                                                                                                                                                                                                                 |
| `pagination`                        | "Next page" links (`rel=next`, "Next ›" labels, `.next` classes), with an extractor and the URL each resolves to.                                                                                                                                                                                          |
| `frameworks`                        | Server-rendered UI frameworks: Livewire (version, components with name, id, and parent, update endpoint), Phoenix LiveView (views, LiveComponent count, stream containers), and Hotwire Turbo (frames with their `src` and `loading`, stream actions, live stream sources). Each has a one-line `summary`. |
| `jsonArrays`                        | For JSON responses: arrays of objects, by JSON Pointer, with their item keys.                                                                                                                                                                                                                              |
| `skipped`                           | Payloads that looked like data but could not be decoded.                                                                                                                                                                                                                                                   |
| `suggestions`                       | Verified definitions, most useful first (structured data → framework state, including one per Livewire component name → Turbo Stream actions → RSC → lists → tables → metadata).                                                                                                                           |

## Suggestions

Every suggestion is `{ title, description, definition }`. The definition:

- is valid (`validateDefinition()` returns no issues);
- was **executed against the fetched content**, and `example` is its output, trimmed to three items per array and 200 characters per string;
- uses the URL you inspected as a literal `source.url`. Replace the variable parts with template variables and add `inputs`;
- declares the [definition format version](./definitions.md#format-version) with a versioned `$schema` URL, so it can be stored as is;
- for the top list, includes `next`-link `pagination` (with `maxPages: 5`) when the page has a next link. Pagination is added **after** verification, because it needs pages `inspect()` did not fetch, so test it before relying on it.

Some formats are recognised and get a suggestion of their own, ahead of the generic ones:

| Format                             | Recognised by                                                                     | Suggestion                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| JSON:API                           | `application/vnd.api+json`, a `jsonapi` member, or resource objects in `data`     | `"transform": "jsonApi"`, with `next` pagination on `/links/next` when there is a next link |
| ActivityStreams collection or page | the ActivityStreams `@context` or `application/activity+json`, with inline items  | `orderedItems` / `items`, with `next` pagination on `/next`                                 |
| Hydra collection                   | `hydra:member` (or `member` with a JSON-LD `@context`)                            | the members, with `next` pagination on `hydra:view`'s next link                             |
| Web App Manifest                   | `application/manifest+json`, or a `name`/`short_name` with `start_url` or `icons` | name, start URL, display, colors, and icons, with URLs resolved against the manifest        |
| llms.txt                           | a URL ending in `llms.txt`, or Markdown with an H1 and H2 sections of links       | `"transform": "llmsTxt"`                                                                    |

Proposals that fail or produce nothing are dropped, so `suggestions` only lists things that work on this page. A typical workflow:

```ts
const report = await inspect("https://shop.example/products/trail-runner");
const draft = report.suggestions.find((s) => s.title.startsWith("JSON-LD Product"))!.definition;

// Generalize: the URL becomes an input.
const product = {
  ...draft,
  name: "product",
  inputs: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  exampleInputs: { url: "https://shop.example/products/trail-runner" },
  source: { ...draft.source, url: "{+url}" },
};
```

## Inspecting content you already have

Pass `{ content, url?, contentType? }` to analyse text without making a request. This is handy for saved pages, browser-rendered HTML, or API responses:

```ts
const report = await inspect({
  content: await page.content(), // e.g. from Playwright
  url: page.url(),
  contentType: "text/html",
});
```

## Options

| Option         | Description                                                                         |
| -------------- | ----------------------------------------------------------------------------------- |
| `fetch`        | A custom fetch (proxy, cache, fixtures).                                            |
| `fetchOptions` | `RequestInit` merged into the request, as with `run()`.                             |
| `request`      | Declarative request settings for the page fetch: `headers`, `timeout`, `retry`, ... |
| `limit`        | Maximum suggestions (default `8`).                                                  |

`inspect()` makes exactly one request, the page itself. Suggestions are verified against that response; nothing else is fetched. For the same reason, Turbo Frames that load from a `src` are reported in `frameworks` rather than proposed; follow them as in [Lazy Turbo Frames](./examples.md#43-lazy-turbo-frames).

## How list detection works

For every element with three or more children, the children are grouped by tag and stable class name. The largest group of similar siblings is a candidate. Candidates are scored by item count, text length, how many items contain links, images, and headings, and how distinct the items' texts are. Lists inside `nav`, `header`, or `footer` are heavily penalized. Fields are proposed from the first item and kept only when most items have them. Selectors avoid generated class names (CSS-in-JS hashes, utility classes with numbers).

Treat list suggestions as a starting point. They work on the page you inspected, and often on similar pages, but review the selectors before relying on them.
