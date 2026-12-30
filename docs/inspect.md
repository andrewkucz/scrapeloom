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
// Page metadata → {"title":"Shoes – Example Outfitters",...}

const definition = report.suggestions[0]!.definition; // valid, runnable, with a real example
```

## What it looks at

| Report field                        | Contents                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`                            | `html`, `json`, `xml`, `feed`, `sitemap`, `rsc`, `csv`, `sse`, `ical`, or `text` (from `Content-Type` and content sniffing).                                                                                                                                                                                                                             |
| `status`, `finalUrl`                | The response status (error pages are reported, not thrown) and the URL after redirects.                                                                                                                                                                                                                                                                  |
| `botProtection`                     | `{ provider, reason }` when the response is a challenge or block page (Cloudflare, Akamai, DataDome, ...), else `null`.                                                                                                                                                                                                                                  |
| `title`                             | The page title.                                                                                                                                                                                                                                                                                                                                          |
| `embedded`                          | Every embedded payload (`json-ld`, `next-data`, `nuxt`, `sveltekit`, `shopify`, script state, ...) with a one-line summary and the `selector` that picks it.                                                                                                                                                                                             |
| `jsonLd`                            | JSON-LD nodes by `@type`.                                                                                                                                                                                                                                                                                                                                |
| `microdata`, `rdfa`, `microformats` | Item types and property names.                                                                                                                                                                                                                                                                                                                           |
| `openGraph`                         | Open Graph, grouped into objects.                                                                                                                                                                                                                                                                                                                        |
| `feeds`                             | RSS/Atom/JSON Feed links: candidates for a `feed` source.                                                                                                                                                                                                                                                                                                |
| `rsc`                               | Counts of React Server Component elements and props, when the page is a Next.js App Router page.                                                                                                                                                                                                                                                         |
| `lists`                             | **Repeated structures** (product grids, result lists, cards): an item selector, the number of elements it matches (`count`), and proposed fields (`title`, `url`, `image`, `price`). Selectors are checked to match exactly one container, with a positional path as the fallback. Reported, never suggested: see [Lists and tables](#lists-and-tables). |
| `tables`                            | Tables with their selectors, row counts, and column names. Reported, never suggested.                                                                                                                                                                                                                                                                    |
| `pagination`                        | "Next page" links (`rel=next`, "Next ›" labels, `.next` classes), with an extractor and the URL each resolves to.                                                                                                                                                                                                                                        |
| `frameworks`                        | Server-rendered UI frameworks: Livewire (version, components with name, id, and parent, update endpoint), Phoenix LiveView (views, LiveComponent count, stream containers), and Hotwire Turbo (frames with their `src` and `loading`, stream actions, live stream sources). Each has a one-line `summary`.                                               |
| `routeData`                         | Endpoints that serve the page's data as a separate response (Next.js data routes, Nuxt `_payload.json`, SvelteKit `__data.json`, React Router `.data`, Remix `?_data=`, Gatsby `page-data.json`), as `{ framework, url, format, summary, status }`. See [Route-data endpoints](#route-data-endpoints).                                                   |
| `linkedEndpoints`                   | Machine-readable endpoints the page links to with `<link>` elements or the `Link` response header (oEmbed, WordPress REST API, ActivityPub, Web App Manifest, other JSON alternates), as `{ kind, url, rel, type?, title?, sources, summary, status }`. See [Linked endpoints](#linked-endpoints).                                                       |
| `jsonArrays`                        | For JSON responses: arrays of objects, by JSON Pointer, with their item keys.                                                                                                                                                                                                                                                                            |
| `skipped`                           | Payloads that looked like data but could not be decoded.                                                                                                                                                                                                                                                                                                 |
| `suggestions`                       | Verified definitions, most useful first (structured data → framework state, including one per Livewire component name and a TanStack Query cache ahead of the payload holding it, then script calls with GA4 ecommerce events first → Turbo Stream actions → RSC → metadata).                                                                            |

## Suggestions

Every suggestion is `{ title, description, definition }`. The definition:

- is valid (`validateDefinition()` returns no issues);
- was **executed against the fetched content**, and `example` is its output, trimmed to three items per array and 200 characters per string;
- uses the URL you inspected as a literal `source.url`. Replace the variable parts with template variables and add `inputs`;
- declares the [definition format version](./definitions.md#format-version) with a versioned `$schema` URL, so it can be stored as is;
- includes `next`-link `pagination` when a JSON response has a next link (a `Link` header, or its format's own). Pagination is added **after** verification, because it needs pages `inspect()` did not fetch, so test it before relying on it.

Some formats are recognised and get a suggestion of their own, ahead of the generic ones:

| Format                             | Recognised by                                                                           | Suggestion                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| JSON:API                           | `application/vnd.api+json`, a `jsonapi` member, or resource objects in `data`           | `"transform": "jsonApi"`, with `next` pagination on `/links/next` when there is a next link |
| ActivityStreams collection or page | the ActivityStreams `@context` or `application/activity+json`, with inline items        | `orderedItems` / `items`, with `next` pagination on `/next`                                 |
| Hydra collection                   | `hydra:member` (or `member` with a JSON-LD `@context`)                                  | the members, with `next` pagination on `hydra:view`'s next link                             |
| Web App Manifest                   | `application/manifest+json`, or a `name`/`short_name` with `start_url` or `icons`       | name, start URL, display, colors, and icons, with URLs resolved against the manifest        |
| llms.txt                           | a URL ending in `llms.txt`, or Markdown with an H1 and H2 sections of links             | `"transform": "llmsTxt"`                                                                    |
| TanStack Query dehydrated state    | a `queries` array of `{ queryKey, state }` objects in embedded data, JSON, or RSC props | the state's path with `"transform": "dehydratedQueries"`, one per payload                   |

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

| Option           | Description                                                                                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetch`          | A custom fetch (proxy, cache, fixtures).                                                                                                                                                                                                  |
| `fetchOptions`   | `RequestInit` merged into the request, as with `run()`.                                                                                                                                                                                   |
| `request`        | Declarative request settings for the page fetch: `method`, `body`, `headers`, `timeout`, `retry`, ... See [Non-GET pages](#non-get-pages).                                                                                                |
| `limit`          | Maximum suggestions (default `8`).                                                                                                                                                                                                        |
| `fetchEndpoints` | Also fetch the endpoints in `routeData` and `linkedEndpoints` (at most 5 requests) and propose definitions that read them (default `false`). See [Route-data endpoints](#route-data-endpoints) and [Linked endpoints](#linked-endpoints). |

By default `inspect()` makes exactly one request, the page itself. Suggestions are verified against that response; nothing else is fetched. For the same reason, Turbo Frames that load from a `src` are reported in `frameworks` rather than proposed; follow them as in [Lazy Turbo Frames](./examples.md#43-lazy-turbo-frames). `fetchEndpoints: true` is the one exception: it adds one request per [route-data](#route-data-endpoints) or [linked](#linked-endpoints) endpoint, **at most 5** in all. Route-data endpoints come first, then linked endpoints in the order listed; each URL is requested once, and endpoints beyond the cap keep `status: null` and are named in `skipped`.

### Non-GET pages

Search forms, RPC-style APIs, and GraphQL-over-POST endpoints answer only to a `POST` (or another method). Pass the method and body in `request` (or a raw `fetchOptions.body`) and `inspect()` sends them with the page request. The suggestions that read the page itself carry them in `source.request` (a raw string body becomes a `text` body with the request's `Content-Type`), so they repeat the same request when they run. Endpoint requests made by `fetchEndpoints` are always plain `GET`s.

```ts
const report = await inspect("https://api.example/search", {
  request: { method: "POST", body: { type: "json", value: { query: "lamps", page: 1 } } },
});
report.suggestions[0]?.definition.source.request;
// { method: "POST", body: { type: "json", value: { query: "lamps", page: 1 } } }
```

## Route-data endpoints

SSR frameworks serve the data behind a page as a separate response, used for client-side navigation. It is often a cleaner target than the HTML, and the same URL pattern works for every page of the site. `inspect()` derives the endpoint for the inspected page and lists it in `routeData`, only when the page shows that the endpoint exists:

| `framework`    | Endpoint                                                                                                        | Evidence in the page                                                                                                   | `format`       |
| -------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------- |
| `next`         | `[basePath]/_next/data/<buildId>[/<locale>]<path>.json[?query]` (`/index.json` for the root)                    | `__NEXT_DATA__` with `gssp` or `gsp` (`getServerSideProps` / `getStaticProps`); not for `autoExport` or fallback pages | `json`         |
| `nuxt`         | `<path>/_payload.json?<hash>`                                                                                   | `__NUXT_DATA__`'s `data-src`, or a `preload`/`prefetch`/`modulepreload` link to this page's payload                    | `devalue`      |
| `sveltekit`    | `<path without trailing slash>/__data.json[?query]` (`/__data.json` for the root)                               | server `load` data in the start script                                                                                 | `devalue`      |
| `react-router` | `<path>.data[?query]` (`/_root.data` for the root, under the `basename`)                                        | `__reactRouterContext`, unless `isSpaMode`                                                                             | `turbo-stream` |
| `remix`        | `?_data=<route id>` (the deepest route in `loaderData`), or `<path>.data` with the `v3_singleFetch` future flag | `__remixContext`                                                                                                       | `json`         |
| `gatsby`       | `/page-data/<path>/page-data.json`                                                                              | `window.pagePath` (the `gatsby` embedded kind)                                                                         | `json`         |

Nothing is guessed. A Nuxt page without a `data-src` or payload link has no `_payload.json` (only prerendered routes do), and a Next.js page whose path does not end with its route (a rewrite) is skipped, because its data route cannot be derived.

Listing an endpoint does not fetch it, so `status` is `null`. With `fetchEndpoints: true`, `inspect()` fetches each endpoint with the same `fetch`, `fetchOptions`, and `request` settings as the page, but always as a `GET` without a body (asking for JSON unless `request.headers` sets `Accept`), records its `status`, and proposes a definition that reads it. The proposal is verified like every other suggestion, against the endpoint's response, and appears right after the page's own framework data. An endpoint that fails (an error status, a network error, or a response the source cannot decode) gets no suggestion; it never fails `inspect()`.

```ts
const report = await inspect("https://shop.example/products/widget", { fetchEndpoints: true });
report.routeData;
// [{ framework: "next", url: "https://shop.example/_next/data/x7Kd.../products/widget.json",
//    format: "json", status: 200, summary: "Next.js data route (getServerSideProps): ..." }]
```

The Next.js build id changes on every deploy, so a definition with the data URL written out breaks at the next deploy. The suggestion fetches the page instead, reads the build id from its `__NEXT_DATA__`, and follows the data route:

```json
{
  "name": "shop-example-next-route-data",
  "source": { "type": "html", "url": "https://shop.example/products/widget" },
  "extract": {
    "follow": {
      "type": "json",
      "url": "https://shop.example/_next/data/{buildId}/products/widget.json",
      "variables": { "buildId": { "from": "nextData", "path": "/buildId" } }
    },
    "extract": { "path": "/pageProps" }
  },
  "example": null
}
```

To read sibling pages, keep the page fetch (any page of the site carries the build id, so a cheap one works) and make the path after `{buildId}` an input. The other frameworks' endpoints contain nothing deploy-specific (Nuxt's `?<hash>` query is a cache key), so their suggestions read the endpoint directly with a `json` source and the `format` from the table; the `devalue` and `turbo-stream` formats decode to the same shape as the matching [embedded kind](./definitions.md#embedded-data).

## Linked endpoints

Pages advertise other representations of their data: an oEmbed endpoint, the WordPress REST API resource behind a post, an ActivityPub actor or note, the site's Web App Manifest. `inspect()` reads the page's `<link>` elements and the `Link` response header ([RFC 8288](./standards.md#rfc-8288-web-linking), with quoted parameters, several links, and relative URLs resolved), merges the two, and lists what it recognises in `linkedEndpoints`, most useful first:

| `kind`               | Link                                                                                                                                   | Request (`fetchEndpoints`)                                   | Suggestion                                                                                  | Curated definition   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | -------------------- |
| `oembed`             | `type="application/json+oembed"` (`text/xml+oembed` is listed, not fetched)                                                            | the endpoint                                                 | type, title, author, provider, thumbnail, size, and embed HTML                              | `oembed`             |
| `wordpress-resource` | `rel="alternate" type="application/json"` under the API root (or a `/wp-json/` or `?rest_route=` URL)                                  | the resource                                                 | a post or page: title, content, excerpt, link, slug, dates, author, category and tag ids    | `wordpress-posts`    |
| `wordpress-api`      | `rel="https://api.w.org/"` (the REST API root)                                                                                         | `<root>wp/v2/posts` (`?rest_route=/wp/v2/posts`)             | the posts collection, with `next` pagination on the `Link` header when there is a next page | `wordpress-posts`    |
| `activitypub`        | `rel="alternate" type="application/activity+json"` (or `application/ld+json` with the ActivityStreams profile)                         | the representation, with `Accept: application/activity+json` | an actor (with its outbox URL), an object such as a `Note`, or a collection's items         | `activitypub-outbox` |
| `manifest`           | `rel="manifest"`                                                                                                                       | the manifest                                                 | name, start URL, display, colors, and icons                                                 | `web-app-manifest`   |
| `alternate`          | any other `rel="alternate"` with a JSON media type (`application/json`, `application/ld+json`, `application/*+json`), except JSON Feed | the alternate, asking for its type                           | a recognised format (JSON:API, ActivityStreams, Hydra, manifest) or the whole document      |                      |

Each entry is `{ kind, url, rel, type?, title?, sources, summary, status }`. `sources` says where the link was found (`["html"]`, `["header"]`, or both), and header links about another resource (an `anchor`) are ignored. Feeds stay in `feeds`.

As with route data, listing an endpoint does not fetch it. With `fetchEndpoints: true`, each fetchable endpoint is requested once, as a `GET` with the same `fetch`, `fetchOptions`, and `request` settings as the page and an `Accept` header for its kind (unless `request.headers` sets one), and its `status` is recorded (for `wordpress-api`, the posts collection's). The suggestion reads the endpoint directly with a `json` source and is verified against its response; it is placed after the page's embedded and route data. A failed request gets no suggestion and never fails `inspect()`: ActivityPub servers in authorized-fetch mode answer unsigned requests with `401`, providers without oEmbed for a page answer `404`, and non-JSON responses are skipped.

The oEmbed suggestion's URL carries the page URL in its query, so it reads one page. To read any page of a provider, start from the matching curated definition in `@scrapeloom/definitions`, which the suggestion's description names: `oembed` and `web-app-manifest` discover the endpoint from the page, `wordpress-posts` takes the site URL, and `activitypub-outbox` follows an actor's outbox.

```ts
const report = await inspect("https://blog.example/hello-world/", { fetchEndpoints: true });
report.linkedEndpoints.map(({ kind, status }) => [kind, status]);
// [["oembed", 200], ["oembed", null], ["wordpress-resource", 200], ["wordpress-api", 200], ["manifest", 200]]
report.suggestions.map((s) => s.title);
// [..., "oEmbed rich (Example Blog)", "WordPress REST API post (id 42)", "WordPress posts (10+)", "Web app manifest", ...]
```

The `Link` header matters for API responses too: when a JSON response has a `Link: <...>; rel="next"` header, the suggestions for its top-level array paginate on it (see [Link headers](./definitions.md#link-headers)).

## Lists and tables

`inspect()` doesn't propose definitions with selectors guessed from the page's markup. Which elements matter, and which selectors keep matching them, can't be told reliably from one page. What it finds is still in `lists`, `tables`, and `pagination`, as a starting point for selectors you (or a model) check:

```ts
const [list] = report.lists;
const definition = {
  name: "shoes",
  source: { type: "html", url: report.url },
  extract: { css: list.selector, all: true, fields: list.fields },
  example: null,
};
```

For every element with three or more children, the children are grouped by tag and stable class name. The largest group of similar siblings is a candidate. Candidates are scored by item count, text length, how many items contain links, images, and headings, and how distinct the items' texts are. Lists inside `nav`, `header`, or `footer` are heavily penalized. Fields are proposed from the first item and kept only when most items have them. Selectors avoid generated class names (CSS-in-JS hashes, utility classes with numbers).

Selectors that work on the page you inspected may not on similar pages, so review them before relying on them.
