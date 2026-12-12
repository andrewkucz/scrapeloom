# @scrapeloom/definitions

Curated, tested scraper definitions for [`@scrapeloom/core`](https://github.com/andrewkucz/scrapeloom/blob/main/packages/core/README.md).

Each definition is a plain JSON file. It works on any site that uses the same standard (schema.org JSON-LD, Open Graph, RSS, sitemaps, iCalendar, oEmbed, Web App Manifest, llms.txt, JSON:API, ActivityPub), the same platform (Shopify, WordPress), or the same public API. Every definition has:

- an `inputs` JSON Schema and `exampleInputs`;
- an `example` that is the definition's **exact** output on recorded fixture responses, checked in CI with `assertScraper(..., { mode: "exact" })`;
- fallbacks for sites that publish less structured data;
- a versioned `$schema` URL that records the [definition format version](https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md#format-version).

Definitions with a stable shape (`github-repository`, `npm-package`, `jsonapi-collection`, `llms-txt`) also carry an [`output` JSON Schema](https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md#output), checked against the result of every run.

```sh
npm install @scrapeloom/core @scrapeloom/definitions
```

```ts
import { run } from "@scrapeloom/core";
import { product, type OutputOf } from "@scrapeloom/definitions";

const data = await run<OutputOf<typeof product>>(product, {
  inputs: { url: "https://shop.example/products/trail-runner" },
});
// { name: "Trail Runner 3", brand: "Example Outfitters", price: 129, currency: "USD",
//   availability: "InStock", rating: { value: 4.6, count: 128 }, images: [...], ... }
```

## Catalog

| Definition           | Inputs                         | Returns                                                                                                                                                                            |
| -------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| -------------------  | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page-metadata`      | `url`                          | Title, description, image, site name, type, author, dates, canonical URL, language, keywords, icon, feeds. Falls back through Open Graph → Twitter → JSON-LD → Dublin Core → HTML. |
| `article`            | `url`                          | Headline, authors, dates, section, keywords, publisher, image, word count, paywall flag (schema.org Article JSON-LD, then Open Graph/HTML).                                        |
| `article-text`       | `url`                          | Readable main text and cleaned HTML (Mozilla Readability). Requires `@mozilla/readability` and `linkedom`.                                                                         |
| `product`            | `url`                          | Name, brand, SKU/GTIN, price, currency, availability, rating, images (JSON-LD → microdata → Open Graph → HTML).                                                                    |
| `recipe`             | `url`                          | Ingredients, step-by-step instructions, times, yield, cuisine, nutrition, rating (schema.org Recipe).                                                                              |
| `event`              | `url`                          | Every event on the page: dates, status, venue, address, organizer, performers, offers (schema.org Event).                                                                          |
| `job-posting`        | `url`                          | Title, company, locations, remote flag, employment type, salary range, dates (schema.org JobPosting).                                                                              |
| `breadcrumbs`        | `url`                          | Ordered `{ position, name, url }` trail (JSON-LD → microdata → breadcrumb markup).                                                                                                 |
| `feed`               | `url`                          | Any RSS, Atom, or JSON Feed, normalized.                                                                                                                                           |
| `sitemap-urls`       | `url`                          | Every URL in a sitemap, sitemap index, `.xml.gz`, or robots.txt.                                                                                                                   |
| `ical-events`        | `url`                          | Events from an iCalendar (`.ics`) file or `webcal://` feed: dates (ISO 8601), location, status, organizer, categories, raw recurrence rule.                                        |
| `oembed`             | `url`                          | oEmbed data, found through the page's discovery `<link>`.                                                                                                                          |
| `web-app-manifest`   | `url`                          | A site's Web App Manifest, found through `<link rel="manifest">`: name, id, start URL, scope, display, colors, icons, shortcuts, with URLs resolved as browsers do.                |
| `llms-txt`           | `url`                          | A site's llms.txt, parsed: title, summary, details, and each section's links (the "Optional" section flagged).                                                                     |
| `shopify-product`    | `store`, `handle`              | A Shopify product with variants, options, and images (public `/products/<handle>.js`).                                                                                             |
| `shopify-products`   | `store`, `limit?`              | A Shopify store's whole catalog, paginated (public `/products.json`).                                                                                                              |
| `wordpress-posts`    | `site`, `perPage?`, `search?`  | WordPress posts through the REST API, paginated.                                                                                                                                   |
| `jsonapi-collection` | `url`                          | Every resource of any JSON:API endpoint, following `links.next`, with attributes flattened and included relationships resolved.                                                    |
| `activitypub-outbox` | `url`                          | A fediverse account's profile and public posts (Mastodon and other ActivityPub servers), following the outbox's pages.                                                             |
| `hacker-news-top`    | `limit?`                       | Hacker News top stories (official API), fetched concurrently.                                                                                                                      |
| `github-repository`  | `owner`, `repo`, `token?`      | GitHub repository stats, license, topics, latest release (official REST API).                                                                                                      |
| `npm-package`        | `name`                         | npm package metadata and weekly downloads (registry plus downloads API).                                                                                                           |
| `wikipedia-summary`  | `title`, `lang?`, `userAgent?` | Wikipedia article summary (official REST API).                                                                                                                                     |

## Usage

### By URL

Pass a page URL instead of inputs, and let `findDefinitions()` pick the right definition:

```ts
import { run } from "@scrapeloom/core";
import { findDefinitions } from "@scrapeloom/definitions";

const url = "https://github.com/octo-org/hello-world/tree/main";
const [best] = findDefinitions(url);
// best.name === "github-repository" (urlPattern match), best.inputs === { owner: "octo-org", repo: "hello-world" }
const data = await run(best!.definition, { url, inputs: { token: process.env.GITHUB_TOKEN } });
```

`findDefinitions(url)` lists the site-specific definitions whose `urlPattern` matches first (`github-repository`, `npm-package`, `wikipedia-summary`). After them come the generic definitions that accept any page URL (`page-metadata`, `product`, `article`, ...). Every definition with a `url` input also takes `run(definition, { url })` directly.

### By name, or from JSON

```ts
import { catalog, definitions, getDefinition } from "@scrapeloom/definitions";

for (const entry of catalog)
  console.log(
    entry.name,
    entry.inputs.map((input) => input.name),
  );
const feed = getDefinition("feed");
```

Each definition is also exported as a JSON file, so you can use it outside TypeScript, copy it, or load it at runtime:

```ts
import productDefinition from "@scrapeloom/definitions/definitions/product.json" with { type: "json" };
```

### Typed results

`OutputOf<typeof definition>` and `InputsOf<typeof definition>` give you a definition's types. Definitions with an `output` schema validate their results on every run. For your own runtime validation and transforms, pass a Standard Schema (Zod, Valibot, ArkType) as usual; it runs after the definition's `output` schema:

```ts
import { z } from "zod";
const data = await run(recipe, {
  inputs: { url },
  schema: z.object({ name: z.string(), ingredients: z.array(z.string()).min(1) }),
});
```

### Headers and authentication

Definitions that call APIs set headers declaratively, at the top level (`request`) or per source. Some header values are computed from inputs:

```json
"request": {
  "headers": {
    "Accept": "application/vnd.github+json",
    "User-Agent": "scrapeloom-definitions",
    "Authorization": { "jsonata": "token ? 'Bearer ' & token" }
  }
}
```

```ts
await run(githubRepository, {
  inputs: { owner: "octo-org", repo: "hello-world", token: process.env.GITHUB_TOKEN },
});
```

If `token` is left out (or `undefined`, such as an unset environment variable), the header isn't sent. Secrets never appear in errors or request logs, and recorded fixtures keep only redacted URLs and no request headers. To add or override headers at runtime, such as a proxy's authentication, use `fetchOptions`:

```ts
await run(wikipediaSummary, {
  inputs: { title: "Ada Lovelace", userAgent: "my-app/1.0 (ops@my-app.example)" },
  fetchOptions: { headers: { "Accept-Language": "en" } },
});
```

### Customizing a definition

Definitions are plain data. Spread one and override the parts you need:

```ts
import { product } from "@scrapeloom/definitions";

const myProduct = {
  ...product,
  name: "my-product",
  extract: {
    ...product.extract,
    fields: { ...product.extract.fields, sku: { css: "[data-sku]", attr: "data-sku" } },
  },
};
```

## How these definitions are tested

Each definition has a fixture file at `tests/fixtures/<name>.json`, containing recorded responses in the `@scrapeloom/core/testing` format. The test suite:

1. validates every definition and checks its `version`, `description`, and `exampleInputs`;
2. replays the fixtures and asserts the output equals `example` **exactly** (and, with an `output` schema, that both the output and the example satisfy it);
3. exercises fallbacks, such as microdata-only products, HTML-only breadcrumbs, a repository without releases, and auth headers.

To add or change a definition:

```sh
# 1. Write definitions/<name>.json (with exampleInputs) and tests/fixtures/<name>.json.
#    Record real responses with recordFetch(), or write small representative ones by hand.
# 2. Regenerate the examples from the fixtures, then review the diff:
vp run update:examples <name>
# 3. Run the tests:
vp test
```

See [Testing definitions](https://github.com/andrewkucz/scrapeloom/blob/main/docs/testing.md) for the recording workflow.

## License

[MIT](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/LICENSE) © Andrew Kuczynski
