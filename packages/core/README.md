# @scrapeloom/core

Declarative, JSON-serializable web scrapers for TypeScript and JavaScript.

Describe **where data lives** and **what you want**, as a JSON document; ScrapeLoom fetches, parses, extracts, and validates it. One definition format covers:

- **JSON and GraphQL APIs**, queried and reshaped with [JSONata](https://jsonata.org).
- **HTML and XML**, using CSS selectors or XPath 1.0, with nested objects, lists, tables (`rowspan`/`colspan`), fallbacks, and URL resolution.
- **Feeds, sitemaps, and CSV**: RSS/Atom/JSON Feed normalized into one shape; sitemap indexes, `.gz` files, and robots.txt; RFC 4180 CSV/TSV.
- **Streams and calendars**: server-sent events (`text/event-stream`, such as streaming AI APIs) and NDJSON streams, read incrementally with clean stop conditions; RFC 5545 iCalendar (`.ics`, `webcal://`) normalized to JSON events.
- **Embedded data**: JSON-LD, JSON scripts, Next.js `__NEXT_DATA__`, Nuxt, Remix, React Router, Apollo, Inertia, Astro, SvelteKit, Qwik, Angular, Gatsby, Shopify, Laravel Livewire, and `window.__STATE__` assignments. Scripts are parsed safely and never executed.
- **React Server Components**: Next.js App Router Flight payloads, decoded into queryable data.
- **Page metadata**: Open Graph (flat or grouped), Twitter Cards, microdata, RDFa Lite, microformats2, Dublin Core, links, and readable article text.
- **Hypermedia APIs and discovery documents**: JSON:API compound documents joined into nested objects (`"transform": "jsonApi"`), ActivityStreams/ActivityPub collections, Hydra, and HAL, whose link objects pagination and `follow` understand; llms.txt files (`"transform": "llmsTxt"`) and web app manifests.

Plus tools for writing and maintaining scrapers: **`inspect()`** proposes definitions verified against a page, **`runWithReport()`** reports per-field coverage and traces, **`checkScraper()`** tells you whether a definition still works against the live site, and **`@scrapeloom/core/testing`** tests definitions against their `example` with recorded fixtures. All of them are also available from a terminal with **[`@scrapeloom/cli`](https://github.com/andrewkucz/scrapeloom/blob/main/docs/cli.md)** (`scrapeloom run`, `inspect`, `check`, `test`, ...).

Built on standards: **RFC 6570** URI templates (Level 4, the full official test suite passes), **JSON Schema** 2020-12 inputs and outputs, **Standard Schema** output validation (Zod, Valibot, ArkType, ...), **JSONata**, **CSS selectors**, **RFC 6901** JSON Pointers, and the **Fetch API**.

`@scrapeloom/core` is the engine of the ScrapeLoom project. It is fully self-contained and needs no hosted service.

```bash
npm install @scrapeloom/core
```

Requires Node.js ≥ 22.18, or any runtime with `fetch`, `AbortSignal.any`, and `AbortSignal.timeout`. The package is ESM-only and ships its own TypeScript declarations.

## Quick start

```ts
import { defineScraper, run } from "@scrapeloom/core";

const products = defineScraper({
  name: "products",
  inputs: {
    type: "object",
    properties: { category: { type: "string" }, page: { type: "integer", default: 1 } },
    required: ["category"],
  },
  source: {
    type: "html",
    url: "https://shop.example/c/{category}{?page}",
    pagination: { type: "next", next: { css: "a[rel=next]", attr: "href" }, maxPages: 5 },
  },
  extract: {
    css: ".product",
    all: true,
    fields: {
      name: { css: "h2" },
      url: { css: "a", attr: "href" }, // resolved to an absolute URL
      price: { css: [".sale-price", ".price"], transform: "number" }, // "$1,299.00" → 1299
      inStock: { css: ".add-to-cart:not([disabled])", value: "exists" },
    },
  },
  example: [{ name: "Widget", url: "https://shop.example/p/widget", price: 19.99, inStock: true }],
});

const data = await run(products, { inputs: { category: "tools" } });
```

The same definition is plain JSON: store it in a database, generate it, or edit it with autocomplete through the published schema. The versioned `$schema` URL also records the definition format version, and an optional `output` JSON Schema is checked against the result of every run, so a stored definition carries its own contract:

```json
{
  "$schema": "https://andrewkucz.github.io/scrapeloom/schema/v2/definition.json",
  "name": "…"
}
```

See [Output](https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md#output) and [Format version](https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md#format-version).

## `run(definition, options?)`

```ts
const u = await run(definition, { url: "https://github.com/octo-org/hello-world" }); // inputs from the URL
const a = await run(definition); // unknown
const b = await run<Product>(definition, { inputs }); // Product: typed, not validated
const c = await run(definition, { inputs, schema: ProductSchema }); // validated; type inferred
const d = await run(definition, {
  inputs,
  fetchOptions: { headers: { Authorization: "Bearer …" }, signal: controller.signal },
  fetch: myFetch, // optional custom fetch (proxies, caching, fixtures)
});
```

| Option           | Description                                                                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `inputs`         | `Record<string, unknown>`. Validated against `definition.inputs` (JSON Schema 2020-12) before any request; schema `default`s are applied.                                                                                                                                            |
| `schema`         | Any [Standard Schema](https://standardschema.dev) validator, sync or async. The validator's output, transforms included, is returned, and its type is inferred. It runs after the definition's own `output` JSON Schema, if any.                                                     |
| `fetchOptions`   | A `RequestInit` merged over the definition's request settings for every request. Headers merge per name, and `signal` is combined with timeouts.                                                                                                                                     |
| `validateOutput` | `false` skips the definition's `output` JSON Schema check (default `true`). `schema` still applies.                                                                                                                                                                                  |
| `fetch`          | A custom `fetch` implementation.                                                                                                                                                                                                                                                     |
| `url`            | A page URL instead of (or with) `inputs`: matched against the definition's `urlPattern`, passed as its `url` input, or matched against its source URL template. See [Running with a URL](https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md#running-with-a-url). |

### `runWithReport(definition, options?)`

Takes the same arguments (plus `trace: true`) and returns `{ data, diagnostics, requests, fields, trace?, durationMs }`. `fields` reports per-field coverage across list items (`items[].price`: found 38/40, 2 fallbacks); `trace` logs every field evaluation with its status, document URL, and value preview. See [Run reports](https://github.com/andrewkucz/scrapeloom/blob/main/docs/reports.md).

### `inspect(url | { content, url?, contentType? }, options?)`

Fetches a page and reports what can be extracted from it: embedded payloads, JSON-LD, microdata, RDFa, microformats, Open Graph, RSC data, repeated lists, tables, pagination links, feeds, and JSON arrays. It also returns **suggestions**: complete definitions that were run against the page, with real `example` output. Suggestions read structured data; lists and tables in the markup are reported, not suggested. See [Inspecting pages](https://github.com/andrewkucz/scrapeloom/blob/main/docs/inspect.md).

```ts
const report = await inspect("https://shop.example/collections/shoes");
report.suggestions[0]?.definition; // e.g. the page's JSON-LD ItemList
```

### `checkScraper(definition, options?)`

Runs a definition with its `exampleInputs` / `exampleUrl`, compares the output with its `example` (`shape` by default), and returns a JSON-serializable result: `{ scraper, status, message, checkedAt, durationMs, differences, coverage, warnings, requests, botProtection?, error? }`. `status` is `ok`, `degraded` (coverage below `minCoverage`, or warnings), `broken` (output or extraction changed), `blocked` (bot protection, 401/403/429), `unreachable` (network, timeout, 5xx), or `invalid` (definition or inputs). It never throws for scrape failures, and works in edge runtimes. `checkScrapers(definitions, { concurrency })` checks many. See [Health checks](https://github.com/andrewkucz/scrapeloom/blob/main/docs/health-checks.md).

```ts
const result = await checkScraper(definition, { minCoverage: 0.9, timeout: 30_000 });
if (result.status !== "ok") console.warn(result.message);
```

### `@scrapeloom/core/testing`

```ts
import { assertScraper, loadFixtures, recordFetch, saveFixtures } from "@scrapeloom/core/testing";

await assertScraper(definition, { fixtures: await loadFixtures("fixtures/product.json") });
```

`testScraper()` / `assertScraper()` run a definition (with its `exampleInputs`) and compare the output with its `example` (`shape`, `subset`, or `exact`, with `ignore` patterns and `minCoverage`). `recordFetch()` records responses, with secrets redacted, and `replayFetch()` serves them back. See [Testing](https://github.com/andrewkucz/scrapeloom/blob/main/docs/testing.md).

### `@scrapeloom/core/yaml`

```ts
import { parseDefinition } from "@scrapeloom/core/yaml";

const definition = parseDefinition(await readFile("product.yaml", "utf8"));
```

`parseDefinition()` reads a definition from YAML (or JSON) text and validates it, reporting problems with their JSON Pointer, line, and column. YAML is parsed with the YAML 1.2 core schema, so `2024-05-01` stays a string. Requires the optional peer dependency `yaml`. See [Writing definitions in YAML](https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md#writing-definitions-in-yaml).

## Definitions at a glance

```json
{
  "name": "product",
  "inputs": {
    "type": "object",
    "properties": { "url": { "type": "string" } },
    "required": ["url"]
  },
  "source": { "type": "html", "url": "{+url}" },
  "extract": {
    "let": {
      "ld": { "from": { "embedded": { "kind": "json-ld", "match": "`@type` = 'Product'" } } }
    },
    "fields": {
      "name": { "first": [{ "from": { "var": "ld" }, "jsonata": "name" }, { "css": "h1" }] },
      "price": {
        "from": { "var": "ld" },
        "jsonata": "offers.price",
        "transform": "number",
        "missing": "error"
      },
      "images": { "css": ".gallery img", "attr": "src", "all": true, "transform": "unique" },
      "specs": { "css": "table.specs", "value": "table" },
      "reviews": {
        "follow": {
          "type": "json",
          "url": "https://api.shop.example/reviews{?sku}",
          "variables": { "sku": { "from": { "var": "ld" }, "jsonata": "sku" } }
        },
        "extract": {
          "jsonata": "items",
          "all": true,
          "fields": {
            "rating": { "jsonata": "stars" },
            "text": { "jsonata": "body", "transform": "collapseWhitespace" }
          }
        }
      }
    }
  },
  "example": { "name": "Widget", "price": 19.99, "images": [], "specs": [], "reviews": [] }
}
```

- **Sources:** `json` (with JSON, NDJSON, JSONP, turbo-stream, and Remix deferred formats), `graphql`, `html`, `embedded-json`, `rsc`, `xml`, `feed`, `sitemap`, `csv`, `sse` (server-sent events, NDJSON streams), `ical` (iCalendar), `text`. Plus named `sources`, fetched lazily and once.
- **Extractor kinds:** `css`, `xpath`, `jsonata`, `path` (JSON Pointer), `const`, `first` (fallbacks), `merge`, `if`/`then`/`else`, `pipe` (multi-stage), `follow` (dependent requests), and `$ref` (reusable, recursive fragments).
- **Modifiers:** `from`, `let`, `all`, `fields`, `extract`, `filter`, `transform`, `default`, `missing` (`null` | `omit` | `error`).
- **Transforms:** `trim`, `number`, `date`, `boolean`, `url`, `regex`, `replace`, `split`, `join`, `unique`, `map`, `jsonata`, and more.
- **Requests:** method, headers (static or computed from inputs, e.g. API tokens), JSON/form/text bodies, every JSON-serializable `RequestInit` option, timeout, retries with backoff and `Retry-After`, `acceptStatus`, bot-protection detection, and limits. Set them once for the whole definition (top-level `request`) or per source. See [Requests](https://github.com/andrewkucz/scrapeloom/blob/main/docs/requests.md).
- **Pagination:** `next` link, `increment` (page or offset), `cursor`, with `stopWhen`, `maxPages`, and loop detection.

## Errors

Every error extends `ScraperError` and has a stable `code`: `ScraperDefinitionError`, `ScraperInputError`, `ScraperTemplateError`, `ScraperFetchError`, `ScraperSourceError`, `ScraperExtractionError`, `ScraperOutputValidationError`. Errors carry structured `issues`, the extraction `path`, a redacted `url`, the HTTP `status`, and the underlying `cause`. Missing data is never an error unless you mark it `missing: "error"`.

```ts
import { isScraperError } from "@scrapeloom/core";

try {
  await run(definition, { inputs });
} catch (error) {
  if (isScraperError(error, "HTTP_ERROR") && error.status === 404) return null;
  throw error;
}
```

## Documentation

- [Documentation index](https://github.com/andrewkucz/scrapeloom/blob/main/docs/README.md)
- [Definition reference](https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md)
- [Examples](https://github.com/andrewkucz/scrapeloom/blob/main/docs/examples.md) (32 tested examples)
- [Requests, headers, and authentication](https://github.com/andrewkucz/scrapeloom/blob/main/docs/requests.md)
- [Inspecting pages](https://github.com/andrewkucz/scrapeloom/blob/main/docs/inspect.md)
- [Run reports, coverage, and tracing](https://github.com/andrewkucz/scrapeloom/blob/main/docs/reports.md)
- [Testing definitions](https://github.com/andrewkucz/scrapeloom/blob/main/docs/testing.md)
- [Health checks](https://github.com/andrewkucz/scrapeloom/blob/main/docs/health-checks.md)
- [Command line (`@scrapeloom/cli`)](https://github.com/andrewkucz/scrapeloom/blob/main/docs/cli.md)
- [Curated definitions (`@scrapeloom/definitions`)](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md)
- [Architecture](https://github.com/andrewkucz/scrapeloom/blob/main/docs/architecture.md)
- [Standards](https://github.com/andrewkucz/scrapeloom/blob/main/docs/standards.md)
- [Research](https://github.com/andrewkucz/scrapeloom/blob/main/docs/research.md)

## Optional features

`from: "article"` (readable article text) uses the optional peer dependencies `@mozilla/readability` and `linkedom`:

```bash
npm install @mozilla/readability linkedom
```

`@scrapeloom/core/yaml` (definitions in YAML) uses the optional peer dependency `yaml`:

```bash
npm install yaml
```

## License

[MIT](https://github.com/andrewkucz/scrapeloom/blob/main/packages/core/LICENSE) © Andrew Kuczynski
