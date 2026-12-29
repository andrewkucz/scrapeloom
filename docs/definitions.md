# Definition reference

A ScrapeLoom definition is a JSON document that describes **where data comes from** (`source`, `sources`) and **how to turn it into output** (`extract`). Definitions contain no functions, so they can be stored, versioned, generated, and validated like any other data.

- TypeScript types: `ScraperDefinition` and friends, exported from `@scrapeloom/core`.
- JSON Schema (draft-07, generated from the types): `@scrapeloom/core/schema.json`, also published at `https://andrewkucz.github.io/scrapeloom/schema/v2/definition.json`. Reference it with `"$schema"` for editor autocomplete and to declare the [format version](#format-version).
- Runtime validation: `validateDefinition(definition)` returns every issue with an RFC 6901 JSON Pointer. `run()` validates automatically and throws `ScraperDefinitionError`.
- YAML: definitions can also be written in YAML and loaded with `parseDefinition()` from `@scrapeloom/core/yaml`. See [Writing definitions in YAML](#writing-definitions-in-yaml).

Contents:

1. [Top level](#top-level): [format version](#format-version)
2. [Inputs](#inputs)
3. [Output](#output)
4. [Sources](#sources): `json`, `html`, `embedded-json`, `rsc`, `xml`, `text`, `graphql`, `sitemap`, `feed`, `csv`
5. [Requests](#requests)
6. [Pagination](#pagination)
7. [Extractors](#extractors): `css`, `xpath`, `jsonata`, `path`, `const`, `first`, `merge`, `if`, `pipe`, `follow`, `$ref`
8. [Data references (`from`)](#data-references-from)
9. [Transforms](#transforms): [JSON:API documents](#jsonapi-documents), [llms.txt files](#llmstxt-files), [TanStack Query dehydrated state](#tanstack-query-dehydrated-state)
10. [Missing values](#missing-values)
11. [Embedded data](#embedded-data): [server-rendered UI frameworks](#server-rendered-ui-frameworks) (Livewire, Hotwire Turbo, Phoenix LiveView, Stimulus)
12. [React Server Components](#react-server-components)
13. [Hypermedia APIs and discovery documents](#hypermedia-apis-and-discovery-documents)
14. [Limits](#limits)
15. [Execution order and semantics](#execution-order-and-semantics)
16. [Writing definitions in YAML](#writing-definitions-in-yaml)

---

## Top level

```json
{
  "$schema": "https://andrewkucz.github.io/scrapeloom/schema/v2/definition.json",
  "name": "product-page",
  "description": "Product details from a shop page",
  "version": "1",
  "inputs": {
    "type": "object",
    "properties": { "slug": { "type": "string" } },
    "required": ["slug"]
  },
  "source": { "type": "html", "url": "https://shop.example/products/{slug}" },
  "extract": { "fields": { "title": { "css": "h1" } } },
  "output": {
    "type": "object",
    "properties": { "title": { "type": "string", "minLength": 1 } },
    "required": ["title"]
  },
  "example": { "title": "Widget" }
}
```

| Property                 | Required | Description                                                                                                                           |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                   | ✓        | Identifier used in errors and diagnostics.                                                                                            |
| `source`                 | ✓        | The primary [source](#sources). Its document is the root extraction context.                                                          |
| `extract`                | ✓        | The root [extractor](#extractors).                                                                                                    |
| `example`                | ✓        | A JSON illustration of the output. Documentation only: it never validates results and never determines types. `null` is allowed.      |
| `inputs`                 |          | A JSON Schema for runtime inputs. See [Inputs](#inputs).                                                                              |
| `output`                 |          | A JSON Schema the extracted result must satisfy, checked at the end of every run. See [Output](#output).                              |
| `sources`                |          | Named additional sources, fetched lazily when referenced with `"from": { "source": "<name>" }`.                                       |
| `fragments`              |          | Reusable extractors, referenced with `{ "$ref": "#/fragments/<name>" }`.                                                              |
| `request`                |          | Default [request settings](#requests) for **every** request (headers, retries, timeouts, ...). Sources' own `request` merges over it. |
| `exampleInputs`          |          | The inputs that produce `example`. Checked against `inputs`; used by `testScraper()` and tooling.                                     |
| `exampleUrl`             |          | A URL that produces `example` (alternative to `exampleInputs`; merged under it). Checked against `urlPattern`/`inputs`.               |
| `urlPattern`             |          | WHATWG URLPattern string(s) for the URLs this definition handles. See [Running with a URL](#running-with-a-url).                      |
| `limits`                 |          | [Execution limits](#limits).                                                                                                          |
| `$schema`                |          | The definition schema URL. Its version declares the [format version](#format-version).                                                |
| `description`, `version` |          | Strings, ignored at runtime. `version` is your own version of the definition, not the format version.                                 |
| `metadata`               |          | A free-form object, ignored at runtime.                                                                                               |

Any key starting with `x-` is allowed anywhere, as a vendor extension (as in OpenAPI). Any other unknown key is a validation error, which catches typos such as `"atr"`.

### Format version

A definition declares the format it is written in through its `"$schema"` URL, the way a JSON Schema names its dialect (`https://json-schema.org/draft/2020-12/schema`). The format version is the `v2` in the URL:

```text
https://andrewkucz.github.io/scrapeloom/schema/v2/definition.json
```

It is separate from the version of `@scrapeloom/core`, and changes only when the format changes incompatibly, which happens only in a major release. A published version keeps its URL and stays compatible. When you store definitions (in a database, a repository, or a registry), keep a versioned `$schema` on them, so a later release can recognize the format and migrate them.

- Format 2 is format 1 unchanged, so definitions that declare version 1 run too.
- A definition whose `$schema` declares an unsupported version fails validation with an issue at `/$schema`: a newer version asks you to upgrade `@scrapeloom/core`, an older one to migrate the definition.
- Definitions written before the format had its own URL name the npm package instead, such as `https://unpkg.com/@scrapeloom/core@1/schema/…`. They keep working: in any URL or path containing `@scrapeloom/core@<version>/` (unpkg, jsDelivr, esm.sh, ...), the major version is the format version. `<version>` can be a major (`1`), an exact version (`1.4.0`), or a range (`^1.2`).
- A definition with no `$schema`, an unversioned URL (`https://unpkg.com/@scrapeloom/core/schema/…`, used before 1.x declared versions), a dist-tag (`@latest`), or any other URL is read as the current format. Existing definitions keep working unchanged.
- `DEFINITION_FORMAT_VERSION` (`2`) and `DEFINITION_SCHEMA_URL` are exported to stamp definitions you generate: `{ $schema: DEFINITION_SCHEMA_URL, ...definition }`. `definitionFormatVersion(definition)` returns the declared version, or `undefined`. [`inspect()`](./inspect.md) suggestions already carry the current `$schema`.

## Inputs

`inputs` is a **JSON Schema, draft 2020-12**, describing the `inputs` object passed to `run()`:

```json
{
  "type": "object",
  "properties": {
    "query": { "type": "string", "minLength": 1 },
    "page": { "type": "integer", "minimum": 1, "default": 1 },
    "tags": { "type": "array", "items": { "type": "string" } }
  },
  "required": ["query"],
  "additionalProperties": false
}
```

- When `inputs` is present, validation **always** runs, before any request. Failures throw `ScraperInputError`, whose `issues` are `{ instancePath, schemaPath, keyword, message }`.
- **Defaults:** `default` values on `properties` are applied to missing keys, recursively through nested `properties` and `items`, before validation. Defaults are not applied through `$ref`, `allOf`/`anyOf`/`oneOf`, or `if`/`then`.
- **No coercion:** `"2"` does not satisfy `"type": "integer"`.
- Without an `inputs` schema, inputs are passed through unvalidated (and default to `{}`).
- Inputs are available as URI template variables, as `$inputs` in JSONata, and through `"from": "inputs"`.
- An input whose value is `undefined` (for example an unset environment variable) is treated as absent.

### Running with a URL

Instead of (or in addition to) `inputs`, pass a page URL: `run(definition, { url })`. The URL is turned into inputs, which are then validated as usual:

1. **`urlPattern`**: the first matching [URLPattern](https://urlpattern.spec.whatwg.org) provides inputs from its named groups. A URL that matches none fails with `INVALID_INPUT` before any request.

   ```json
   {
     "urlPattern": "https://github.com/:owner/:repo{/*}?",
     "inputs": {
       "type": "object",
       "properties": { "owner": { "type": "string" }, "repo": { "type": "string" } },
       "required": ["owner", "repo"]
     },
     "source": { "type": "json", "url": "https://api.github.com/repos/{owner}/{repo}" }
   }
   ```

   `run(definition, { url: "https://github.com/octo-org/hello-world/tree/main" })` runs with `{ owner: "octo-org", repo: "hello-world" }`. Groups are percent-decoded, and unnamed wildcard groups are ignored. Pass an array for several patterns. The URL itself is also set as the `url` input when the schema declares one (or when there is no schema).

2. **A `url` input:** without `urlPattern`, a definition that declares a `url` input receives the URL. This is the generic pattern: `"source": { "url": "{+url}" }`.
3. **The source URL template, in reverse:** otherwise the root `source.url` template is matched against the URL. `https://shop.example/p/{id}{?page}` and `https://shop.example/p/42?page=2` give `{ id: "42", page: "2" }`. This works for templates built from literals and `{var}`, `{+var}`, `{#var}`, `{/var}`, `{.var}`, `{?a,b}`, `{&c}` (no `*` explode or `:n` prefix modifiers).
4. Otherwise the definition cannot take a URL, and the run fails with `INVALID_INPUT`, explaining why.

URL-derived values are strings. They are converted to numbers or booleans **only** where the inputs schema declares `integer`, `number`, or `boolean` (explicit inputs are never coerced). Explicit `inputs` win over URL-derived values, so you can pass a URL plus a token: `run(definition, { url, inputs: { token } })`.

`matchDefinitionUrl(definition, url)` returns `{ inputs, match: "pattern" | "input" | "template" }`, or `undefined`, without throwing; it is useful for routing a URL to one of several definitions. `inputsFromUrl(definition, url)` throws the same `ScraperInputError` that `run()` would.

## Output

`output` is a **JSON Schema, draft 2020-12**, describing the result of the definition. It makes a stored definition self-contained: whoever runs it later gets the same guarantee about its data, without code.

```json
{
  "name": "store-locations",
  "source": { "type": "json", "url": "https://api.shop.example/stores" },
  "extract": {
    "path": "/stores",
    "all": true,
    "fields": {
      "id": { "path": "/id" },
      "city": { "path": "/address/city" },
      "openNow": { "path": "/open", "default": false }
    }
  },
  "output": {
    "type": "array",
    "items": {
      "type": "object",
      "properties": {
        "id": { "type": "string", "minLength": 1 },
        "city": { "type": ["string", "null"] },
        "openNow": { "type": "boolean" }
      },
      "required": ["id", "city", "openNow"],
      "additionalProperties": false
    }
  },
  "example": [{ "id": "s-1", "city": "Lyon", "openNow": true }]
}
```

- When `output` is present, **every run** validates its result against it, after extraction and before returning. Failures throw `ScraperOutputValidationError` with `origin: "definition"`. Its `issues` are `{ instancePath, schemaPath, keyword, message, path }`: the same JSON Pointer locations as input issues, plus a Standard Schema `path` (`[1, "price"]`). `error.output` holds the rejected value.
- The value validated is the final result, including `null` when the root extractor found nothing. Allow it with `"type": ["array", "null"]` when that is expected.
- **Validation only:** nothing is coerced, and `default` is an annotation here. It is **not** applied, unlike in `inputs`. Use an extractor's `default` to fill in values.
- **With `options.schema`:** the definition's `output` is checked first, then the [Standard Schema](./standards.md#standard-schema) passed to `run()`, which receives the same, untransformed value and may transform it. A failure of the runtime schema has `origin: "runtime"`. Use `output` for the definition's own, portable contract, and `options.schema` for your application's types and transforms.
- `run(definition, { validateOutput: false })` skips the `output` check (for example, to inspect what a site now returns). `options.schema` still applies.
- `validateDefinition()` checks that `output` is a well-formed draft 2020-12 schema: keyword types, `type` names, regular expressions, and `$ref`s, which must resolve inside the schema (remote schemas are never fetched). It does not check `example` against `output`; [`testScraper()`](./testing.md#output-schemas) does.
- Supported keywords, `format` assertions, and limits are the same as for [`inputs`](./standards.md#json-schema-inputs-and-output).

## Sources

Every source has a `type` and an RFC 6570 `url` template:

| Property     | Description                                                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`       | `json`, `html`, `embedded-json`, `rsc`, `xml`, `text`, `graphql`, `sitemap`, `feed`, `csv`, `sse`, or `ical`.                                                                                                              |
| `url`        | An [RFC 6570](./standards.md#rfc-6570-uri-template) Level 4 URI template, e.g. `https://api.example/items/{id}{?page,tags*}`. Variables come from inputs, `variables`, and the pagination variable.                        |
| `variables`  | Extra template variables: `{ "name": <extractor> }`, evaluated against the inputs object (or, inside `follow`, against the current context). They override inputs of the same name, and missing values are left undefined. |
| `request`    | [Request settings](#requests).                                                                                                                                                                                             |
| `pagination` | [Pagination](#pagination).                                                                                                                                                                                                 |

### `json`

The response body is parsed into the root context.

| `format`         | Behaviour                                                                                                                                                                                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto` (default) | Detected from `Content-Type`: `text/x-script` → `turbo-stream`, `text/remix-deferred` → `remix-deferred`, `text/sveltekit-data` → `devalue`, `application/x-ndjson` / `jsonl` / `json-seq` → `ndjson`, JavaScript with a `callback(` body → `jsonp`. Otherwise JSON. |
| `json`           | `JSON.parse`, after stripping a BOM and anti-hijacking prefixes (`)]}'`, `while(1);`, `for(;;);`).                                                                                                                                                                   |
| `ndjson`         | One JSON value per line, giving an array. RFC 7464 record separators are stripped.                                                                                                                                                                                   |
| `jsonp`          | Unwraps `callback({...})`.                                                                                                                                                                                                                                           |
| `turbo-stream`   | React Router 7 / Remix single-fetch `.data` responses.                                                                                                                                                                                                               |
| `remix-deferred` | Remix v1/v2 `defer()` responses. Deferred keys are resolved; rejected ones become `{ name, message }`.                                                                                                                                                               |
| `devalue`        | [devalue](https://github.com/sveltejs/devalue) responses: Nuxt `_payload.json` and SvelteKit `__data.json`. See below.                                                                                                                                               |

**devalue.** Nuxt 3+ writes a prerendered route's payload to `<route>/_payload.json`, and SvelteKit serves a page's server `load` data at `<route>/__data.json` (`/__data.json` for the root). Both are devalue-encoded, so a plain JSON parse gives an array of indices. `"format": "devalue"` decodes them to the same shape as the matching [embedded kind](#embedded-data), so a definition can switch between the page and its data endpoint without changing its extractor:

- A devalue array (Nuxt `_payload.json`) decodes like the `nuxt` kind: Nuxt reactivity wrappers (`Reactive`, `ShallowReactive`, `Ref`, …) are unwrapped, `EmptyRef` becomes `undefined`, `Date` becomes an ISO string, `Map` an object, and `Set` an array.
- A SvelteKit envelope (`{ "type": "data", "nodes": [...] }`) decodes like the `sveltekit` kind, to `{ nodes, data }`: `nodes` holds each layout's and page's data in order (`null` for skipped or absent nodes), and `data` merges them, page data last.
- When `load` returns promises, SvelteKit streams the response as `text/sveltekit-data`, one JSON value per line. Later `chunk` lines settle the promises, which are replaced by their values; a rejected promise becomes `{ name: "Error", message, ... }`, and one that never settles becomes `undefined`.
- A SvelteKit redirect (`{ "type": "redirect", "location": ... }`) or a failed `load` in any node fails the source with `PARSE_FAILED`, naming the location or the error. The redirect is not followed.

`auto` selects `devalue` only for `text/sveltekit-data`. A devalue array is otherwise indistinguishable from ordinary JSON, and `__data.json` is usually served as `application/json`, so set `"format": "devalue"` explicitly.

### `html`

The response is parsed with parse5 (WHATWG HTML tree construction, so implied `<tbody>` elements exist, as in browsers), and the document root is the context. The document base URL honours `<base href>`. All [`from`](#data-references-from) representations are available.

Any markup response is accepted, including HTML fragments such as Turbo Stream responses (`text/vnd.turbo-stream.html`). `<template>` content is part of the tree: browsers keep it in a separate, inert fragment that `querySelector` skips, but here `template > li` and `turbo-stream > template > .message` match like any other markup (CSS and XPath), and `html`/`outerHtml` serialize it unchanged. See [Server-rendered UI frameworks](#server-rendered-ui-frameworks).

### `embedded-json`

Structured data embedded in the page becomes the root context. The source also accepts every [embedded selector](#embedded-data) option (`kind`, `selector`, `attribute`, `variable`, `match`, `all`):

```json
{
  "type": "embedded-json",
  "url": "https://shop.example/p/1",
  "kind": "json-ld",
  "match": "`@type` = 'Product'"
}
```

- JSON responses are used as a single candidate.
- JavaScript responses (`application/javascript`) are scanned as one script.
- If nothing is found, or nothing matches, the source throws `ScraperSourceError` with code `DATA_NOT_FOUND`.

### `rsc`

Decoded React Server Component (React Flight) data becomes the root context. Accepts every [RSC selector](#react-server-components) option, plus `mode`:

| `mode`             | Behaviour                                                                            |
| ------------------ | ------------------------------------------------------------------------------------ |
| `inline` (default) | Fetches HTML and decodes Next.js App Router `self.__next_f.push(...)` data.          |
| `standalone`       | Sends `RSC: 1` and `Accept: text/x-component`, and decodes the Flight body directly. |

The response format is auto-detected either way. A page without Flight data throws `DATA_NOT_FOUND`; malformed Flight data throws `PARSE_FAILED`.

### `xml`

Parsed in XML mode (case-sensitive, CDATA, self-closing tags; DTD entities are not expanded). It is queried with CSS selectors. Escape namespace colons: `"css": "dc\\:creator"`.

Prefer [`xpath`](#xpath) extractors for XML with namespaces: `{ "xpath": "//dc:creator", "namespaces": { "dc": "http://purl.org/dc/elements/1.1/" } }`, or simply `//creator` (unprefixed names match any namespace).

### `text`

The decoded body string is the root context. Use transforms such as `regex`, or JSONata.

### `graphql`

Sends a GraphQL request and makes the response's `data` the root context.

```json
{
  "type": "graphql",
  "url": "https://api.example/graphql",
  "query": "query Product($id: ID!) { product(id: $id) { name price } }",
  "operationName": "Product",
  "queryVariables": { "jsonata": "{ 'id': id }" }
}
```

| Property         | Description                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`          | The GraphQL document. Required unless `persistedQuery` is set.                                                                                                                |
| `operationName`  | Sent as `operationName`.                                                                                                                                                      |
| `queryVariables` | GraphQL variables: a static object, or `{ "jsonata": "..." }` evaluated against the template variables (inputs, `variables`, and the pagination variable).                    |
| `persistedQuery` | `{ "sha256Hash": "<hex>", "version"?: 1 }`, sent as `extensions.persistedQuery` (Apollo automatic persisted queries).                                                         |
| `errors`         | `error` (default): a response with `errors` and no `data` fails with `GRAPHQL_ERROR`; partial data is kept with a `GRAPHQL_ERRORS` warning. `ignore`: never fail on `errors`. |

Requests are `POST` with a JSON body by default. With `"request": { "method": "GET" }`, `query`, `variables`, `operationName`, and `extensions` are sent as query parameters (useful for CDN-cached persisted queries). `request.body` is not allowed. Cursor pagination works through `queryVariables`: `"pagination": { "type": "cursor", "variable": "after", ... }` with `"queryVariables": { "jsonata": "{ 'after': after }" }`.

### `sitemap`

Reads a sitemap and returns its entries as an array:

```json
{
  "loc": "https://shop.example/p/1",
  "lastmod": "2024-05-09T12:00:00.000Z",
  "changefreq": "daily",
  "priority": 0.8,
  "images": [{ "loc": "…", "title": null, "caption": null }],
  "videos": [],
  "news": null,
  "alternates": [{ "hreflang": "de", "href": "…" }],
  "sitemap": "https://shop.example/sitemap.xml"
}
```

- Accepts `<urlset>` sitemaps, `<sitemapindex>` indexes, plain-text sitemaps (one URL per line), and **robots.txt** (its `Sitemap:` lines). `.gz` files served without `Content-Encoding` are decompressed (up to 50 MB inflated; larger bodies fail with `LIMIT_EXCEEDED`).
- With `recurse` (default `true`), child sitemaps of an index (or robots.txt) are fetched breadth-first, up to `maxSitemaps` (default `50`) documents. Child sitemaps that fail (HTTP error, timeout, network error, block page, bad XML) are skipped with a `SITEMAP_SKIPPED` warning; hitting the cap adds a `LIMIT_REACHED` warning. Child sitemaps on another origin are fetched without the definition's credentials (see [Requests](./requests.md#secrets)).
- Google's image, video, and news extensions and `xhtml:link` hreflang alternates are read. `lastmod` is normalized to ISO 8601.

### `feed`

Normalizes RSS 0.9x/2.0, RSS 1.0 (RDF), Atom 1.0, and JSON Feed 1.x into one shape:

```json
{
  "format": "rss",
  "version": "2.0",
  "title": "Blog",
  "link": "https://blog.example/",
  "feedUrl": "https://blog.example/rss",
  "description": "…",
  "language": "en",
  "updated": "2024-05-06T10:00:00.000Z",
  "image": null,
  "authors": [],
  "items": [
    {
      "id": "post-1",
      "title": "Hello",
      "link": "https://blog.example/hello",
      "summary": "…",
      "content": "<p>…</p>",
      "published": "2024-05-05T09:30:00.000Z",
      "updated": null,
      "authors": [{ "name": "Jane", "email": null, "url": null }],
      "categories": ["news"],
      "enclosures": [{ "url": "…", "type": "audio/mpeg", "length": 123 }],
      "image": "…"
    }
  ]
}
```

Common extensions are read: `content:encoded`, Dublin Core, Media RSS, and iTunes images. Dates become ISO 8601 and URLs are resolved (honouring `xml:base`). Anything that is not a feed fails with `PARSE_FAILED`.

### `csv`

RFC 4180 CSV (quoted fields, `""` escapes, embedded newlines, CRLF/LF, BOM). The root context is an array of rows.

| Property    | Default                                | Description                                                                                                                       |
| ----------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `delimiter` | detected                               | Tab for `text/tab-separated-values` responses and `.tsv` URLs; otherwise the most frequent of `,` `;` tab `\|` in the first line. |
| `header`    | `true` without `columns`, else `false` | Use the first row as column names (rows become objects). `false` gives arrays of strings (or objects keyed by `columns`).         |
| `columns`   |                                        | Explicit column names. The first row is then data, unless `header` is `true`.                                                     |

Duplicate or empty column names get suffixes (`name_2`, `column3`). Values are strings; use transforms (`number`, `date`, ...) to convert them.

### `sse`

Server-sent events (`text/event-stream`), parsed with the [WHATWG event stream rules](./standards.md#whatwg-server-sent-events), or an NDJSON stream. The root context is an array of events:

```json
[
  { "id": "41", "event": "message", "data": { "choices": [{ "delta": { "content": "Hel" } }] } },
  { "id": "42", "event": "update", "data": "plain text\non two lines", "retry": 3000 }
]
```

- `event` is the event type (`message` when the stream gave none). `data` joins the event's `data:` lines with `\n`. `id` is the last event ID (it carries over to later events, like `MessageEvent.lastEventId`) and is omitted while empty. `retry` appears on the event whose block set it.
- Comments (`: keep-alive`), unknown fields, and blocks without `data` produce no events. CRLF, LF, and CR line endings and a leading BOM are handled; bodies are always decoded as UTF-8.
- A complete body whose last event lacks the closing blank line keeps that event (with a `STREAM_UNTERMINATED` info diagnostic). Browsers drop it.

| Property    | Default    | Description                                                                                                                                                                                               |
| ----------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`    | `auto`     | `event-stream`, `ndjson` (one event per non-blank line, RFC 7464 separators stripped), or `auto`: NDJSON media types (`application/x-ndjson`, `jsonl`, `json-seq`) are `ndjson`, the rest `event-stream`. |
| `data`      | `auto`     | `auto` parses data that is a JSON object or array (any JSON value in NDJSON) and keeps the rest as text. `json` parses every event and fails with `PARSE_FAILED` otherwise. `text` never parses.          |
| `maxEvents` |            | Stop after this many events.                                                                                                                                                                              |
| `until`     |            | An event type (or an array of them): stop after the first such event, which is included. For example `"message_stop"`.                                                                                    |
| `done`      | `"[DONE]"` | A `data` value that ends the stream and is not returned (the OpenAI-style sentinel). `false` disables it.                                                                                                 |

**Bounded reading.** The body is read incrementally and the connection is closed as soon as `maxEvents`, `until`, or `done` is reached (an `info` `STREAM_STOPPED` diagnostic says which). A stream that never ends is cut off by the request [`timeout`](#requests) (default 30 seconds), and a connection error after the response arrived, or more than 50 MB of body, also ends it. In those cases the events received so far are returned, a partial last event is dropped, and a `STREAM_INCOMPLETE` warning is added: the run does not fail. Cancelling the run (`fetchOptions.signal`) still aborts it. With `"timeout": 0`, only the stop conditions, the 50 MB cap, or the server end the stream.

Requests use the usual [`request`](#requests) settings, so streaming APIs that expect `POST` with a JSON body work as is (see the [chat completion example](./examples.md#35-streaming-chat-completion-server-sent-events)). `Accept` defaults to `text/event-stream`. In `auto` mode, a JSON or HTML response (an API error reported with status 200, a login page) fails with `UNSUPPORTED_CONTENT_TYPE` and a snippet of the body; set `"format": "event-stream"` to parse such a response anyway. Non-2xx statuses fail with `HTTP_ERROR` as for other sources.

### `ical`

An iCalendar ([RFC 5545](./standards.md#rfc-5545-icalendar)) document, usually `text/calendar` (`.ics` files, calendar subscription feeds), normalized to:

```json
{
  "calendar": {
    "prodId": "-//Example//Calendar//EN",
    "version": "2.0",
    "method": "PUBLISH",
    "name": "Meetups",
    "description": null,
    "timezone": "Europe/Paris",
    "url": null
  },
  "events": [
    {
      "uid": "m-42@meetups.example",
      "summary": "TypeScript Paris #42",
      "description": "Talks, then drinks.",
      "location": "Station F, Paris",
      "url": "https://meetups.example/42",
      "start": "2024-06-12T16:30:00.000Z",
      "end": "2024-06-12T19:00:00.000Z",
      "duration": null,
      "allDay": false,
      "timezone": "Europe/Paris",
      "status": "CONFIRMED",
      "organizer": { "name": "Ann Lee", "email": "ann@meetups.example" },
      "attendees": [
        {
          "name": "Bo",
          "email": "bo@example.com",
          "role": "REQ-PARTICIPANT",
          "status": "ACCEPTED",
          "rsvp": true
        }
      ],
      "categories": ["Meetup", "TypeScript"],
      "rrule": "FREQ=MONTHLY;BYDAY=2WE",
      "rdates": [],
      "exdates": ["2024-08-14T16:30:00.000Z"],
      "recurrenceId": null,
      "geo": { "latitude": 48.834, "longitude": 2.37 },
      "class": null,
      "created": null,
      "lastModified": "2024-05-02T08:00:00.000Z",
      "sequence": 1,
      "transparency": null
    }
  ],
  "todos": [],
  "journals": []
}
```

- **Dates.** `DATE` values become `YYYY-MM-DD` with `allDay: true`. UTC date-times, and date-times whose `TZID` is an IANA time zone name (`Europe/Paris`, also inside Mozilla-style `/mozilla.org/.../Europe/Paris` ids), become ISO 8601 UTC strings, resolved with the runtime's `Intl` time-zone data (DST-aware; a time in a spring-forward gap uses the offset before the gap, and a repeated hour its first occurrence, as RFC 5545 specifies). Floating times and other `TZID`s (Windows names such as `Eastern Standard Time`, custom ids) stay local, without an offset (`2024-06-12T18:30:00`). `timezone` is the `TZID` of `DTSTART`, as given.
- **`end`** is `DTEND` (exclusive, so an all-day event on May 1 ends `2024-05-02`), else `DTSTART` plus `DURATION` (days and weeks are calendar days, hours to seconds exact), else what RFC 5545 implies: one day for all-day events, `start` otherwise. To-dos have `due`, `completed`, `percentComplete`, and `priority` instead of `end`, `duration`, and `transparency`; journal entries have neither.
- **Text** is unescaped (`\,` `\;` `\\` `\n`), lines are unfolded (also folds that split a UTF-8 character), parameter values may be quoted and use RFC 6868 `^` escapes, and `CATEGORIES` is split on unescaped commas (repeated properties are concatenated). `email` is the address of a `mailto:` value. Status-like values (`STATUS`, `CLASS`, `TRANSP`, `ROLE`, `PARTSTAT`) are upper-cased. Missing values are `null` (or `[]`), and unparsable dates or numbers become `null`.
- **Not supported:** recurrence expansion (`rrule` is the raw `RRULE` string, and `rdates`, `exdates`, and `recurrenceId` are listed as they are, so a recurring event is one entry plus one entry per overridden instance), `VTIMEZONE` rule evaluation (the `TZID` is resolved by name only), `VALARM`, `VFREEBUSY`, `VAVAILABILITY`, `ATTACH`, and other properties not listed above. Use a `text` source with transforms for anything else.
- Several `VCALENDAR`s in one body are merged (the first one's properties win), and bare `VEVENT`s without a `VCALENDAR` are accepted. A body without calendar components fails with `PARSE_FAILED`.
- `webcal://` (and `webcals://`) URLs, common in "Subscribe" links, are fetched over HTTPS, in `source`, `sources`, and `follow` alike, so `{ "follow": { "type": "ical", "url": { "css": "a[href^='webcal:']", "attr": "href" } } }` works on an events page.

### Bodies and charsets

Bodies are decoded using, in order: a byte-order mark, the `Content-Type` charset, or (for HTML/XML) a `<meta charset>` / XML declaration in the first 1024 bytes. The default is UTF-8.

## Requests

> See the [Requests, headers, and authentication guide](./requests.md) for worked examples.

Request settings can be given **for the whole definition** (top-level `request`) and **per source** (`source.request`, `sources.<name>.request`, `follow.request`). A source's settings merge over the definition's: headers merge per name (case-insensitively, the source wins), and every other field is replaced.

`request` is a JSON-serializable subset of the Fetch API's `RequestInit`, plus policies:

```json
{
  "method": "POST",
  "headers": { "Accept-Language": "en", "X-Query": { "jsonata": "$uppercase(query)" } },
  "body": { "type": "json", "jsonata": "{ 'query': query, 'page': page }" },
  "timeout": 10000,
  "retry": { "retries": 3, "backoff": 500, "factor": 2, "maxDelay": 10000 },
  "acceptStatus": [404],
  "detectBotProtection": true,
  "redirect": "follow",
  "cache": "no-store"
}
```

| Property                                                                                                       | Default                    | Description                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`                                                                                                       | `GET` (`POST` with a body) | HTTP method.                                                                                                                                                                                                                                                                     |
| `headers`                                                                                                      |                            | Values are strings or `{ "jsonata": "..." }` evaluated against the template variables.                                                                                                                                                                                           |
| `body`                                                                                                         |                            | `{ "type": "json" \| "form" \| "text", "value": ... }` or `{ "type": ..., "jsonata": "..." }`. `json` sets `Content-Type: application/json`; `form` encodes `application/x-www-form-urlencoded` (array values repeat the key); `text` uses `contentType` (default `text/plain`). |
| `timeout`                                                                                                      | `30000`                    | Per-attempt timeout in milliseconds. `0` disables it. For [`sse`](#sse) sources, a timeout after the response arrived ends the stream and keeps its events instead of failing.                                                                                                   |
| `retry`                                                                                                        | no retries                 | A number (retries), or a policy: `retries` (2), `backoff` ms (500), `factor` (2), `maxDelay` ms (10000), `statuses` (`[408, 425, 429, 500, 502, 503, 504]`), `respectRetryAfter` (true). Network errors and timeouts are retried too.                                            |
| `acceptStatus`                                                                                                 |                            | Non-2xx statuses to treat as success.                                                                                                                                                                                                                                            |
| `detectBotProtection`                                                                                          | `true`                     | Detect Cloudflare, Akamai, DataDome, HUMAN, Imperva, AWS WAF, Kasada, Sucuri, F5, Vercel, Anubis, Wordfence, and generic captcha pages, and fail with `BOT_PROTECTION`.                                                                                                          |
| `redirect`, `credentials`, `cache`, `mode`, `referrer`, `referrerPolicy`, `integrity`, `keepalive`, `priority` |                            | Passed to `fetch`.                                                                                                                                                                                                                                                               |

JSONata in `headers` and `body` receives the template variables (inputs + `variables` + pagination variable) as `$`, plus `$inputs` and `$page`.

A default `Accept` header is set per source type (for example `application/json` for `json`). No `User-Agent` is set, so your runtime's default is used; set one in `headers` or `fetchOptions` if needed.

### Merge policy with runtime `fetchOptions`

The options are applied in this order, later ones winning:

1. Library defaults: `Accept` per source type, `redirect: "follow"`.
2. The definition's top-level `request`.
3. The source's own `request` (method, headers, body, `RequestInit` fields).
4. Runtime `fetchOptions`, applied to **every** request in the run:
   - scalar fields (`method`, `cache`, `body`, ...) replace the definition's;
   - `headers` merge **per header name**, with the runtime winning;
   - `signal` is combined with the per-attempt timeout (whichever fires first aborts the request).

Responses to identical `GET` requests (same URL and headers) are shared within a run. For example, an `html` source and an `embedded-json` named source on the same URL make one request. `sse` sources share a response only with `sse` sources that have the same stop options.

## Pagination

```json
{ "type": "next", "next": { "css": "a[rel=next]", "attr": "href" }, "maxPages": 20 }
```

| Type        | Fields                              | Behaviour                                                                                                                                                                                                 |
| ----------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next`      | `next`: extractor                   | Extracts the next page URL (or a [link object](#link-objects)) from each page. Relative URLs are resolved against the page. Stops when the URL is missing or not http(s) (`javascript:`, `mailto:`, ...). |
| `increment` | `variable`, `start` (1), `step` (1) | Sets a numeric template variable (page number or offset). The variable must appear in the URL template.                                                                                                   |
| `cursor`    | `variable`, `cursor`: extractor     | Extracts a cursor from each page and sets it as a template variable for the next request. It is unset on the first request. Stops when the cursor is missing.                                             |

Shared options:

| Option          | Default  | Description                                                                                                                                                                                   |
| --------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxPages`      | `10`     | Hard cap on pages, including the first.                                                                                                                                                       |
| `stopWhen`      |          | Extractor evaluated against each page's document. A truthy result stops after that page.                                                                                                      |
| `stopWhenEmpty` | `true`   | Stop (and discard the page) when the page's extracted result is missing (`null`, `[]`, ...). The extractor's `default`/`missing` policy applies to the **combined** result, not to each page. |
| `combine`       | `concat` | `concat` flattens array results into one array (other results are appended). `pages` returns one entry per page.                                                                              |

Every pagination type stops when a page repeats, which prevents loops: for `next`, when its final URL repeats; for `increment` and `cursor`, when the final URL **and** the response body repeat. GraphQL and POST pages may share a URL, and this also catches redirects back to page 1 and page variables the request ignores. The reason pagination stopped is reported as a `PAGINATION_STOPPED` diagnostic. The page number is available to JSONata as `$page`.

Pagination works on the root source, on named sources, and inside `follow`. `increment` and `cursor` need a URI template, not an extracted URL.

### Link headers

Many APIs (GitHub, WordPress, most REST APIs with page links) put the next page in an HTTP `Link` header ([RFC 8288](./standards.md#rfc-8288-web-linking)) rather than in the body: `Link: <https://api.example/items?page=2>; rel="next", <https://api.example/items?page=9>; rel="last"`. `from: "response"` (and `$response` in JSONata) exposes the header parsed, as `links: [{ href, rel, type?, title?, hreflang?, media?, anchor? }]`: targets resolved against the response URL, `rel` split into lowercase relation types, quoted parameters unescaped. A `next` extractor reads the `next` link from each page's response:

```json
{
  "name": "repo-issues",
  "source": {
    "type": "json",
    "url": "https://api.example/repos/acme/widgets/issues?per_page=50",
    "pagination": {
      "type": "next",
      "next": { "from": "response", "jsonata": "links['next' in rel][0].href" },
      "maxPages": 10
    }
  },
  "extract": {
    "all": true,
    "fields": { "number": { "path": "/number" }, "title": { "path": "/title" } }
  },
  "example": [{ "number": 42, "title": "Crash on start" }]
}
```

The last page has no `next` link, which ends pagination. `headers.link` in the same object is the raw header with secret-looking query parameters redacted; `links` is parsed from the unredacted header so its URLs can be followed.

### Link objects

Hypermedia APIs often write links as objects rather than strings. Wherever an extractor produces a URL to fetch (`next` pagination and `follow` URLs), these values are accepted:

| Value                                         | Written by                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| `"https://..."` or a relative URL             | Everyone                                                                       |
| `{ "href": "..." }`                           | JSON:API 1.1 link objects, HAL `_links`, ActivityStreams `Link` objects        |
| `{ "@id": "..." }`                            | JSON-LD node references (Hydra)                                                |
| `{ "id": "https://..." }`, absolute URLs only | Embedded ActivityStreams objects, such as a collection's embedded `first` page |

A bare `id` must be an absolute http(s) URL: values such as `"42"` are database keys, not relative URLs, and are skipped like any other non-URL value. So `{ "path": "/links/next" }` follows a JSON:API `next` link whether it is a string, a link object, or `null` (which ends pagination). See [Hypermedia APIs and discovery documents](#hypermedia-apis-and-discovery-documents).

## Extractors

An extractor is an object. It has **at most one kind key**, which determines how it selects a value from the current context, plus shared modifiers.

### Kinds

| Kind                   | Example                                                           | Selects                                                                                                           |
| ---------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `css`                  | `{ "css": "h1" }`                                                 | Elements matching a CSS selector (or an ordered list of fallback selectors) among the context's descendants.      |
| `jsonata`              | `{ "jsonata": "items[price > 10].name" }`                         | The result of a JSONata expression with the context as `$`.                                                       |
| `path`                 | `{ "path": "/items/0/name" }`                                     | The value at an RFC 6901 JSON Pointer.                                                                            |
| `const`                | `{ "const": "USD" }`                                              | A literal value.                                                                                                  |
| `first`                | `{ "first": [ {...}, {...} ] }`                                   | The first alternative whose result is not missing (fallbacks).                                                    |
| `merge`                | `{ "merge": [ {...}, {...} ] }`                                   | Shallow-merged object results (later non-missing values win). If every result is an array, they are concatenated. |
| `if` / `then` / `else` | `{ "if": {...}, "then": {...}, "else": {...} }`                   | `then` when `if` is truthy, otherwise `else` (missing when there is no `else`).                                   |
| `pipe`                 | `{ "pipe": [ {...}, {...} ] }`                                    | Each stage's result becomes the next stage's context. Stops at the first missing result.                          |
| `follow`               | `{ "follow": { "type": "html", "url": {...} }, "fields": {...} }` | Fetches another document and extracts from it.                                                                    |
| `$ref`                 | `{ "$ref": "#/fragments/price" }`                                 | A reusable extractor elsewhere in the definition (a JSON Pointer). Recursion is allowed.                          |
| `xpath`                | `{ "xpath": "//li[@class='item']/a/@href", "all": true }`         | XPath 1.0 over HTML/XML: elements, attributes, text nodes, or a scalar (`count()`, `string()`, booleans).         |
| _(none)_               | `{ "fields": {...} }`                                             | The current context itself (or its `from` representation).                                                        |

### Modifiers (any kind)

| Modifier      | Description                                                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`        | Read from another [data representation](#data-references-from) instead of the current context.                                                                        |
| `let`         | `{ "name": <extractor> }`: values evaluated first, then exposed to nested JSONata as `$name` and to `"from": { "var": "name" }`. Later bindings can use earlier ones. |
| `all`         | Select every match or item. The result is always an array (`[]` when nothing matched), and `fields`/`extract` apply to each item.                                     |
| `fields`      | Build an object: `{ "key": <extractor> }`, each evaluated against the selected value.                                                                                 |
| `extract`     | Apply one nested extractor to the selected value. Cannot be combined with `fields`.                                                                                   |
| `filter`      | A JSONata predicate evaluated per item of an array result. Falsy items are removed.                                                                                   |
| `transform`   | A [transform](#transforms) step or a list of steps.                                                                                                                   |
| `default`     | The value used when the result is missing.                                                                                                                            |
| `missing`     | `null` (default), `omit`, or `error`. See [Missing values](#missing-values).                                                                                          |
| `description` | A string, ignored at runtime.                                                                                                                                         |

### `css`

```json
{
  "css": [".sale-price", ".price"],
  "attr": "content",
  "value": "text",
  "resolveUrls": true,
  "all": false
}
```

- `css`: a selector, or fallback selectors tried **in order** until one matches anything. A CSS comma list instead returns document order.
- Matching is against **descendants** of the context. Use `:scope` to refer to the context element itself: `":scope > li"`, `":scope.sold-out"`, `{ "css": ":scope", "attr": "data-id" }`.
- Without `all`, only the **first** match is used.
- `attr`: read an attribute. URL attributes are resolved against the document base URL unless `resolveUrls` is `false`: `href`, `src`, `action` (on `<form>` only, so a `<turbo-stream action="append">` stays `append`), `formaction`, `poster`, `cite`, `data`, `background`, `longdesc`, `manifest`, `codebase`, `itemid`, `data-src`, `data-href`, `data-url`, `data-original`, `data-lazy-src`, plus every candidate in `srcset`, `imagesrcset`, and `data-srcset`.
- `value` (cannot be combined with `attr`):

| `value`              | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text` (default)     | Text content, trimmed, with whitespace runs collapsed.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `rawText`            | Text content exactly as in the document.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ownText`            | Text of direct child text nodes only, collapsed.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `html` / `outerHtml` | Inner / outer HTML.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `tag`                | Lower-case tag name.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `attrs`              | All attributes as an object.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `exists`             | `true`/`false`. Never missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `count`              | Number of matches. Never missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `table`              | A `<table>` as rows. Cells are laid out on a grid, so `colspan` **and** `rowspan` cells repeat across what they cover. Header rows (`<thead>`, or leading rows of only `<th>`) key each row object; multi-row headers join with `" / "` (`"Price / Min"`); duplicate/empty headers get suffixes (`Name_2`, `column3`). Row spans end with their row group (`<thead>`/`<tbody>`/`<tfoot>`). Without headers, rows are arrays. Output is capped at 100,000 cells and 1,000 columns. |
| `element`            | The element itself, as context. This is the default when `fields` or `extract` is present.                                                                                                                                                                                                                                                                                                                                                                                        |

- If the context is a **string**, it is parsed as an HTML fragment. CSS can therefore query HTML found inside JSON, or the output of a `"value": "html"` stage.

### `xpath`

```json
{ "xpath": ["//h1[@itemprop='name']", "//h1"], "value": "text" }
```

XPath 1.0 (via the [`xpath`](https://www.npmjs.com/package/xpath) package) over the same parse5 tree CSS uses, so the two mix freely: an `xpath` extractor can select elements whose `fields` use `css`, and vice versa.

- `xpath`: an expression, or fallback expressions tried in order until one yields a non-empty result.
- **Node results** use the first node (or every node with `all`). Elements give their text (`value`: `text` (default), `rawText`, `html`, `outerHtml`, or `element`, the default with `fields`/`extract`). Attribute nodes give their value; URL attributes are resolved like `css` unless `resolveUrls` is `false`. Text nodes give their text.
- **Scalar results** are returned as is: `count(//li)` is a number, `boolean(//nav)` a boolean, `string(//h1)` / `normalize-space(//p)` a string.
- Relative expressions (`./a`, `.//span`) are evaluated against the context element; absolute ones (`//h1`) against its document.
- HTML name tests are case-insensitive. Unprefixed name tests match elements in **any** namespace (so `//entry` works on Atom); for explicit namespaces pass `"namespaces": { "atom": "http://www.w3.org/2005/Atom" }` and use `//atom:entry`.
- Invalid expressions are reported by `validateDefinition()`.

### `jsonata`

The expression receives the context as `$`. Bindings:

| Binding                        | Value                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `$inputs`                      | Validated inputs.                                                                                              |
| `$url`                         | The current document's final URL.                                                                              |
| `$response`                    | `{ url, status, headers, contentType, links }` (secret headers redacted; `links` is the parsed `Link` header). |
| `$page`                        | The current page number (1-based).                                                                             |
| `$<let name>`                  | `let` bindings.                                                                                                |
| `$resolveUrl(url, base?)`      | Resolve against the document base URL.                                                                         |
| `$parseNumber(text, decimal?)` | The same parser as the `number` transform.                                                                     |
| `$parseDate(value, unit?)`     | ISO 8601 string, or undefined (same rules as the `date` transform).                                            |
| `$collapseWhitespace(text)`    | Collapses whitespace.                                                                                          |

JSONata returns a single value when a path matches exactly one item. Use `all: true` (or `[]` in the expression) when you always want an array. JSONata cannot run against an HTML element; select a value first, or use `from`. Expressions have a time limit, a stack-depth limit (500), and a sequence-length limit; see [Limits](#limits).

**Gotcha:** missing fields built with `fields` are JSON `null`, and JSONata throws on comparisons such as `null > 10`. Guard with `$type(price) = 'number' and price > 10`, or use `"missing": "omit"`.

### `follow`

```json
{
  "follow": {
    "type": "json",
    "url": "https://api.example/reviews{?sku,limit}",
    "variables": { "sku": { "css": ":scope", "attr": "data-sku" } },
    "request": { "headers": { "Accept": "application/json" } }
  },
  "extract": { "jsonata": "reviews.rating" }
}
```

`follow` takes any source definition, with `url` replaced by either of these:

- **an RFC 6570 template**, expanded with inputs, `let` bindings, and `follow.variables` (evaluated against the current context). Relative results resolve against the current document.
- **an extractor** producing a URL, or an **array of URLs**. Each is resolved against the current document and fetched with bounded concurrency (`limits.concurrency`). [Link objects](#link-objects) (`{ "href" }`, `{ "@id" }`, an embedded object's absolute `{ "id" }`) are accepted too. Values that are not http(s) URLs (including `javascript:` and `mailto:` links) are skipped with a diagnostic.

`fields`/`extract` then apply to each followed document's root context. A single URL gives a single result; an array of URLs (or `all: true`) gives an array. Followed sources may paginate. Nesting depth is capped by `limits.maxDepth`.

### `$ref` and fragments

```json
{
  "fragments": {
    "comment": {
      "fields": {
        "text": { "css": ":scope > p" },
        "replies": {
          "css": ":scope > ul > li",
          "all": true,
          "extract": { "$ref": "#/fragments/comment" }
        }
      }
    }
  }
}
```

`$ref` must be a local JSON Pointer to an extractor under `#/fragments/...` or `#/extract`. Expansion depth is capped at 200, so a fragment that references itself without consuming data fails with `LIMIT_EXCEEDED`. A `$ref` extractor may add its own modifiers, which apply after the referenced extractor (for example `{ "$ref": "#/fragments/price", "transform": { "jsonata": "$ * 100" } }`).

## Data references (`from`)

| `from`                       | Value                                                                                                                                                                         | Requires              |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `"document"`                 | Root context of the current document (escapes nested scopes).                                                                                                                 |                       |
| `"response"`                 | `{ url, status, headers, contentType, links }`, with `links` parsed from the [`Link` header](#link-headers).                                                                  |                       |
| `"inputs"`                   | Validated inputs.                                                                                                                                                             |                       |
| `"jsonLd"`                   | Every JSON-LD node (`@graph` flattened; nodes inherit the `@context`).                                                                                                        | HTML                  |
| `"jsonScripts"`              | Every parsed `application/json`-style script value.                                                                                                                           | HTML                  |
| `"embedded"`                 | Every embedded candidate as `{ kind, name?, value }`.                                                                                                                         | HTML                  |
| `"nextData"`                 | Next.js `__NEXT_DATA__`.                                                                                                                                                      | HTML                  |
| `"rsc"`                      | Normalized RSC payload `{ root, chunks, elements, props }`.                                                                                                                   | HTML or Flight        |
| `"metadata"`                 | `{ url, title, description, canonical, lang, meta, openGraph, openGraphObjects, twitter, dublinCore, links, feeds, icons, jsonLd, microdata }`.                               | HTML                  |
| `"openGraph"`                | Open Graph-style properties (`og:*`, `article:*`, `product:*`, ...) as a flat object. Repeated properties become arrays.                                                      | HTML                  |
| `"openGraphObjects"`         | Open Graph grouped per [structured properties](https://ogp.me/#structured): `{ title, type, image: [{ url, width, height, alt }], article: { published_time, tag: [...] } }`. | HTML                  |
| `"microdata"`                | WHATWG microdata items.                                                                                                                                                       | HTML                  |
| `"microformats"`             | Microformats2 (`h-card`, `h-entry`, `h-product`, ..., plus classic microformats backcompat): `{ items, rels, "rel-urls" }`.                                                   | HTML                  |
| `"rdfa"`                     | RDFa Lite 1.1 items `{ type, id?, vocabulary?, properties }`, the document's own properties first (`type: []`).                                                               | HTML                  |
| `"article"`                  | Readable article `{ title, byline, excerpt, siteName, lang, dir, publishedTime, content, textContent, length }`.                                                              | HTML + optional peers |
| `{ "embedded": <selector> }` | Selected [embedded data](#embedded-data).                                                                                                                                     | HTML                  |
| `{ "rsc": <selector> }`      | Selected [RSC data](#react-server-components).                                                                                                                                | HTML or Flight        |
| `{ "source": "<name>" }`     | Root context of a named source (fetched once per run; pagination supported).                                                                                                  |                       |
| `{ "var": "<name>" }`        | A `let` binding.                                                                                                                                                              |                       |

`"article"` needs the optional peer dependencies `@mozilla/readability` and `linkedom`. Without them it fails with `OPTIONAL_DEPENDENCY_MISSING`.

`from` is resolved first; `let` and the kind then operate on the new context.

## Transforms

`transform` is a step or a list of steps, applied in order to non-missing values. **Scalar steps map over arrays element by element**. Array steps (`first`, `last`, `unique`, `compact`, `flatten`, `reverse`, `length`, `join`, `slice`) and `jsonata` operate on the whole value.

| Step                                                                                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"trim"`, `"collapseWhitespace"`, `"lowercase"`, `"uppercase"`                              | String cleanup.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `"stripTags"`                                                                               | Converts an HTML string to collapsed text. Block-level elements and `<br>` separate words (`<li>A</li><li>B</li>` → `A B`).                                                                                                                                                                                                                                                                                                                                                                  |
| `"string"`                                                                                  | Converts a value to a string (JSON for objects).                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `"number"`, `{ "number": { "decimal": "," } }`                                              | Parses the first number in the text: `"$1,299.99"`, `"1.299,99 €"`, `"12,5"`, `"1 234"`, `"-3.5%"`. A sign attached to a word is not a sign (`"SKU-123"` → 123), and space grouping must be real thousands groups (`"Sizes 10 12"` → 10). Without `decimal`, the separator is inferred: when both `.` and `,` appear, the last one is the decimal separator; a single separator followed by exactly three digits is a thousands separator, unless the integer part is `0` (`"0.500"` → 0.5). |
| `"integer"`                                                                                 | `number`, then truncated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `"boolean"`                                                                                 | `true/yes/y/on/1/checked/enabled` → `true`; `false/no/n/off/0/unchecked/disabled` → `false`.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `"date"`, `{ "date": { "picture": "[D01]/[M01]/[Y0001]" } }`, `{ "date": { "unit": "s" } }` | Gives an ISO 8601 UTC string. Accepts ISO 8601 / RFC 2822 (via `Date.parse`) and epoch numbers (numbers below 10¹¹ are seconds unless `unit` is set). Timestamps without a zone or offset are interpreted as **UTC**, so results never depend on the host timezone. Values outside the `Date` range are unparsable. `picture` uses XPath F&O picture strings through JSONata `$toMillis`.                                                                                                    |
| `"json"`                                                                                    | Parses a JSON string (tolerant: control characters, comments, trailing commas).                                                                                                                                                                                                                                                                                                                                                                                                              |
| `"url"`, `{ "url": { "base": "https://..." } }`                                             | Resolves a relative URL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `{ "regex": "...", "flags": "i", "group": 1, "all": false }`                                | Match. Returns `group` (a number or a name). Without `group`, returns group 1 if the pattern has groups, else the whole match. With `all`, returns every match.                                                                                                                                                                                                                                                                                                                              |
| `{ "replace": "...", "with": "$2, $1", "flags": "g" }`                                      | Regex replacement. Global by default.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `{ "split": "," }`                                                                          | Splits on a literal separator, trims parts, and drops empty parts.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `{ "join": ", " }`                                                                          | Joins array items, skipping missing ones.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `{ "slice": [start, end] }`                                                                 | `Array.prototype.slice`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `"first"`, `"last"`                                                                         | First/last non-missing item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `"unique"`, `"compact"`, `"flatten"`, `"reverse"`, `"length"`                               | Array utilities. `length` also counts string code points.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `{ "map": { "InStock": true }, "default": false }`                                          | Lookup table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `{ "jsonata": "$ * 100" }`                                                                  | Arbitrary JSONata over the value.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `"jsonApi"`                                                                                 | Denormalizes a [JSON:API document](#jsonapi-documents): its primary data as `{ id, type, ...attributes }` with relationships resolved from `included`.                                                                                                                                                                                                                                                                                                                                       |
| `"llmsTxt"`                                                                                 | Parses an [llms.txt file](#llmstxt-files) into `{ title, summary, details, sections }`.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `"dehydratedQueries"`                                                                       | Reads a [TanStack Query dehydrated state](#tanstack-query-dehydrated-state) (React Query, tRPC) into `[{ key, hash, status, data, error, updatedAt }]`, one item per query.                                                                                                                                                                                                                                                                                                                  |

Parse steps (`number`, `integer`, `boolean`, `date`, `json`, `url`, `llmsTxt`) that cannot parse their input produce a **missing** value plus an `UNPARSABLE_VALUE` warning diagnostic, so `default`/`missing` apply. Type errors (for example `uppercase` on an object, or `jsonApi` / `dehydratedQueries` on a value that is not in their format) and invalid regular expressions throw `ScraperExtractionError` with code `TRANSFORM_FAILED`.

### JSON:API documents

`"transform": "jsonApi"` turns a [JSON:API](https://jsonapi.org) (v1.0 or v1.1) document into plain objects. Its primary `data` (one resource, an array, or `null`) becomes:

```json
{
  "id": "1",
  "type": "articles",
  "title": "JSON:API paints my bikeshed!",
  "author": { "id": "9", "type": "people", "firstName": "Dan" },
  "comments": [{ "id": "5", "type": "comments", "body": "First!" }],
  "editor": null,
  "links": { "self": "https://api.example/articles/1" }
}
```

- `id` and `type` come first (`lid` replaces `id` for v1.1 local identifiers), then every attribute.
- Each relationship with `data` becomes the linked resource, built the same way, when the document contains it (in `included` or in the primary data). Resources that are not included stay identifiers, `{ "id", "type" }`. To-many relationships are arrays, and `"data": null` is `null`. Relationships without `data` (only `links` or `meta`) are left out.
- The resource's `links` and `meta` members are kept, unless an attribute has the same name.
- A resource that refers back to one it is nested in (`author` → `articles` → the same article) stays an identifier, so the result is always a finite tree. At most 10,000 resources are built per document; beyond that, relationships stay identifiers and a `LIMIT_REACHED` warning is reported.
- Top-level `meta`, `links`, and `jsonapi` are not part of the result. Read them from the document, for example `{ "path": "/meta/total" }`, or paginate with `{ "type": "next", "next": { "path": "/links/next" } }` ([link objects](#link-objects) work).
- A document with `errors` and no `data`, or any value without `data`, fails with `TRANSFORM_FAILED`.

Like other scalar steps, `jsonApi` maps over arrays, so it also works on a list of documents.

### llms.txt files

`"transform": "llmsTxt"` parses an [llms.txt](https://llmstxt.org) file (Markdown in a fixed outline) into:

```json
{
  "title": "FastHTML",
  "summary": "FastHTML is a python library which ...",
  "details": "Important notes:\n\n- Although parts of its API are inspired by FastAPI, ...",
  "sections": [
    {
      "name": "Docs",
      "optional": false,
      "links": [
        {
          "title": "FastHTML quick start",
          "url": "https://fastht.ml/docs/tutorials/quickstart_for_web_devs.html.md",
          "description": "A brief overview of many FastHTML features"
        }
      ]
    }
  ]
}
```

- `title` is the H1, `summary` the blockquote under it, and `details` the Markdown between them and the first H2 (or `null`).
- Each H2 starts a section. Its list items with a Markdown link (`- [title](url): notes`) become `links`; relative URLs are resolved against the document. Other lines in a section are ignored, and headings inside code fences are not headings.
- `optional` is `true` for the section named "Optional", whose links the spec marks as skippable when a shorter context is needed.
- Text with neither an H1 nor an H2 is unparsable: the value is missing, with an `UNPARSABLE_VALUE` warning.

### TanStack Query dehydrated state

Sites that render [TanStack Query](https://tanstack.com/query) (React Query v4–v5, and Vue, Svelte, and Solid Query) on the server send the prefetched query cache to the browser as a _dehydrated state_, `{ "mutations": [...], "queries": [{ "queryKey", "queryHash", "state": { "data", "dataUpdatedAt", "error", "status", ... } }] }`. It turns up in Next.js `pageProps.dehydratedState`, in `<HydrationBoundary state={...}>` props in an RSC payload, in tRPC's `trpcState`, in Remix and React Router loader data, in Nuxt payloads (Vue Query), and in custom globals such as `window.__REACT_QUERY_STATE__`.

`"transform": "dehydratedQueries"` turns it into a list with one item per query, in cache order:

```json
[
  {
    "key": ["product", "123"],
    "hash": "[\"product\",\"123\"]",
    "status": "success",
    "data": { "id": "123", "name": "Widget", "price": 19.99 },
    "error": null,
    "updatedAt": "2024-06-10T06:13:20.000Z"
  },
  {
    "key": ["reviews", { "id": "123", "page": 2 }],
    "hash": "[\"reviews\",{\"id\":\"123\",\"page\":2}]",
    "status": "pending",
    "data": null,
    "error": null,
    "updatedAt": null
  }
]
```

- The input is the state itself, or an object whose `dehydratedState`, `trpcState`, or `state` member is the state, so `pageProps`, tRPC page props, and `<HydrationBoundary>` props work as they are. A single dehydrated query gives a single item, and the `queries` array, like any array, is mapped item by item. Anything else fails with `TRANSFORM_FAILED`. Mutations are ignored.
- `key` is the query key as the application wrote it (an array). `hash` is `queryHash`: the key as JSON with object keys sorted, computed the same way when a state leaves it out.
- Every query is kept, whatever its `status`: `"success"`, `"error"`, or `"pending"` (v4's `"loading"` is reported as `"pending"`). Filter with JSONata, for example `$[status = 'success']`. `data` and `error` are `null` when the query has none. `updatedAt` is `dataUpdatedAt` as ISO 8601, or `null` before the first fetch.
- v5 can dehydrate pending queries with a `promise`. In an RSC payload, a promise the server resolved in the same response is its value: the query is reported as `"success"` with that data (or `"error"` when it was rejected). Unresolved promises, and promises serialized as JSON (`{}`), leave the query `"pending"`.
- [superjson](https://github.com/flightcontrolhq/superjson) wrappers, `{ "json": ..., "meta": ... }` (tRPC's transformer, or `serializeData: superjson.serialize`), are unwrapped around the whole state, around a query's `data`, and around a resolved promise: the result is the `json` half. `meta` is not applied, so values keep their JSON form: dates are already ISO 8601 strings, `Set`s and `Map`s are arrays (a `Map` as `[key, value]` pairs), `BigInt`s are strings, and `undefined` is `null` or left out. Only objects whose keys are exactly `json`, or `json` and an object `meta`, are taken for wrappers.

JSONata then picks queries by key. Here the product from a Next.js page:

```json
{
  "name": "product-from-query-cache",
  "source": {
    "type": "embedded-json",
    "url": "https://shop.example/products/123",
    "kind": "next-data"
  },
  "extract": {
    "path": "/props/pageProps/dehydratedState",
    "transform": [
      "dehydratedQueries",
      { "jsonata": "$[key[0] = 'product' and status = 'success'].data" }
    ]
  },
  "example": { "id": "123", "name": "Widget", "price": 19.99 }
}
```

`key[0]` is the first element of the key. tRPC keys are `[["post", "byId"], { "input": { "id": 1 }, "type": "query" }]`; match those on `hash`, for example `$contains(hash, '[["post","byId"]')`. `inspect()` finds dehydrated states in embedded data, JSON documents, and RSC props, and proposes this transform.

## Missing values

ScrapeLoom uses one definition of **missing** everywhere (defaults, fallbacks, pagination stop conditions): `undefined`, `null`, `""`, `NaN`, or `[]`. `false`, `0`, and `{}` are values.

When an extractor's result is missing:

1. If `default` is set, the default is used (with a `DEFAULT_USED` diagnostic).
2. Otherwise `missing` decides:
   - `"null"` (default): `null`, or `[]` with `all` (a `MISSING_VALUE` diagnostic).
   - `"omit"`: the key is left out of the parent object (or the item out of an array).
   - `"error"`: throws `ScraperExtractionError` with code `MISSING_VALUE` and the extraction `path`.

Output objects therefore always have a stable shape, unless you opt into `omit`. Expected missing data never throws. Unexpected failures always throw: invalid expressions, wrong context types, and failed requests.

## Embedded data

An embedded selector picks payloads from a page:

| Option      | Description                                                                                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`      | One kind or a list. All kinds by default.                                                                                                                                                                                   |
| `selector`  | A CSS selector restricting which elements are inspected.                                                                                                                                                                    |
| `attribute` | Reads JSON from this attribute (kind `attribute`). It implies the `attribute` kind when `kind` is not given.                                                                                                                |
| `variable`  | JavaScript assignment targets, e.g. `"window.__INITIAL_STATE__"` (kind `assignment`). It implies the `assignment` kind when `kind` is not given. `window.`, `self.`, `globalThis.`, and `["..."]` forms are equivalent.     |
| `callee`    | Functions whose call arguments to read, e.g. `"dataLayer.push"` (kind `call`). It implies the `call` kind when `kind` is not given; with `kind`, the list must include `call`. Callee forms are normalised like `variable`. |
| `match`     | A JSONata predicate. Only candidates for which it is truthy are kept.                                                                                                                                                       |
| `all`       | Return every matching candidate (an array) instead of the first.                                                                                                                                                            |

| Kind           | Discovers                                                                                                                                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json-ld`      | `<script type="application/ld+json">`. Top-level arrays and `@graph` are flattened into individual nodes. Repairs comments, trailing commas, raw newlines, comment/CDATA wrappers, and HTML-escaped quotes. Malformed blocks are skipped individually.                                                         |
| `json`         | `<script type="application/json">`, `application/*+json`, `text/json`. The candidate name is the `id` or `data-url`.                                                                                                                                                                                           |
| `next-data`    | Next.js Pages Router `<script id="__NEXT_DATA__">`.                                                                                                                                                                                                                                                            |
| `nuxt`         | Nuxt 3 `__NUXT_DATA__` (devalue format, with Nuxt reactivity wrappers unwrapped) and Nuxt 2 `window.__NUXT__` (literal-only IIFEs).                                                                                                                                                                            |
| `remix`        | `window.__remixContext`.                                                                                                                                                                                                                                                                                       |
| `react-router` | `window.__reactRouterContext`, merged with the streamed turbo-stream data from `streamController.enqueue(...)` calls.                                                                                                                                                                                          |
| `apollo`       | `window.__APOLLO_STATE__`.                                                                                                                                                                                                                                                                                     |
| `inertia`      | Inertia.js `data-page` attributes (and `<script data-page type="application/json">`).                                                                                                                                                                                                                          |
| `astro`        | `<astro-island props="...">`, decoded from Astro's prop serialization. The name is the component name.                                                                                                                                                                                                         |
| `assignment`   | `window.X = …`, `X = …`, and `var/let/const X = …` with a literal value. Automatic discovery accepts names starting with `__` and names like `INITIAL_STATE`, `PRELOADED_STATE`, `APP_DATA`, `SERVER_PROPS`, `PAGE_CONFIG`, but only for object/array values. With `variable`, exactly those names are read.   |
| `attribute`    | JSON in `attribute` on elements matching `selector`.                                                                                                                                                                                                                                                           |
| `sveltekit`    | SvelteKit server `load` data from the start script (`const data = [...]` / `kit.start(...)` / early `start({ hydrate })`), as `{ nodes, data }` (`data` merges layout and page data), plus `data-sveltekit-fetched` responses as `{ url, status, body }`.                                                      |
| `qwik`         | `<script type="qwik/json">` state, raw (Qwik's object graph is not resolved).                                                                                                                                                                                                                                  |
| `angular`      | Angular TransferState: `<script id="ng-state">` and legacy `<app>-state` scripts with `&q;` escaping. Without this kind, `ng-state` is a plain `json` candidate.                                                                                                                                               |
| `gatsby`       | `{ pagePath, pageDataUrl, compilationHash }` from `window.pagePath`. Gatsby keeps page data in `page-data.json`; `follow` the `pageDataUrl`.                                                                                                                                                                   |
| `shopify`      | `ShopifyAnalytics.meta` (product, variants, page type, currency) and `ProductJson-*` / `data-product-json` scripts.                                                                                                                                                                                            |
| `livewire`     | Laravel Livewire components: one candidate per component (`wire:snapshot` in Livewire 3, `wire:initial-data` in Livewire 2), as `{ name, id, version, parent, data, snapshot, effects }`, with Livewire 3 synthesized values decoded to plain JSON. The name is the component name. See [Livewire](#livewire). |
| `call`         | Literal arguments of function calls in inline scripts, e.g. `dataLayer.push({...})`, anywhere in the script (inside functions and IIFEs too). The name is the normalised callee. See [Script calls](#script-calls). Reported **after every other kind**.                                                       |

**Scripts are never executed.** JavaScript is parsed with acorn and only literal-shaped syntax is converted. That includes objects, arrays, strings, numbers, booleans, `null`, `undefined`, `NaN`, `Infinity`, `!0`/`!1`, unary `-`/`+`, string concatenation, template literals, `JSON.parse("<literal>")`, `new Date(<literal>)` (converted to an ISO string), `Object.freeze(...)`, and literal-only IIFEs such as `(function(a){return {x:a}})("v")`. Function values and non-literal expressions become `undefined` (dropped).

### Script calls

Many pages hand data to a function instead of assigning it: Google Tag Manager's `dataLayer.push({ event, ecommerce })`, GA4's `gtag("event", "view_item", {...})`, Drupal 7's `jQuery.extend(Drupal.settings, {...})`. A `call` candidate is one call expression whose callee is a plain dotted name:

- **Value:** the argument when the call has exactly one, else the array of arguments. A non-literal argument (an identifier, a function, a computed value) is `null` in its position, so positions stay stable: `jQuery.extend(Drupal.settings, {...})` gives `[null, {...}]`. Inside a literal argument, non-literal values are dropped as usual. A call with no literal argument at all is skipped.
- **With `callee`,** exactly those functions are read, whatever their arguments. `window.`, `self.`, `globalThis.`, and `["..."]` forms are equivalent (`window["dataLayer"].push` is `dataLayer.push`); other aliases are not (`$.extend` and `jQuery.extend` are different callees). Calls through computed names (`w[l].push(...)` in the GTM snippet) and `.call`/`.apply` are not resolved.
- **Automatic discovery** (no `callee`) reads only `dataLayer.push`, `gtag`, and `jQuery.extend` / `$.extend` / `Object.assign` whose target is `Drupal.settings` or a state-like global (the names `assignment` discovers, e.g. `__APP__`), and only calls with an object or array argument. So `gtag("js", new Date())`, `require([...])`, and `self.__next_f.push(...)` (React Server Components, read by the [`rsc` source](#react-server-components)) are not candidates.
- **Order:** `call` candidates come after every other kind, in document order, so a selector without `kind` picks the same first candidate it did before this kind existed. `"all": true` without `kind` does include them.

```json
{
  "name": "datalayer-events",
  "source": {
    "type": "embedded-json",
    "url": "https://shop.example/p/widget",
    "callee": "dataLayer.push",
    "match": "$exists(event)",
    "all": true
  },
  "extract": { "jsonata": "[$.event]" },
  "example": ["view_item"]
}
```

All embedded values are normalized to plain JSON-friendly data: `Date` becomes an ISO string, `BigInt` a decimal string, `Map` an object, `Set` an array. Shared references stay shared, and cycles become `null`.

### Server-rendered UI frameworks

Livewire, Hotwire, and Phoenix LiveView render complete HTML on the server and then keep it current over the network, so most of what they show is ordinary markup for `css` and `xpath`. What each adds, and what ScrapeLoom does with it:

| Framework              | In the page                                                                                        | ScrapeLoom                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Laravel Livewire 2 / 3 | Each component's state as attribute JSON (`wire:snapshot`, `wire:initial-data`).                   | The `livewire` embedded kind decodes it.                                                                                       |
| Hotwire Turbo Streams  | `<turbo-stream action target><template>…</template></turbo-stream>` responses and inline elements. | `html` source; template content is selectable with CSS and XPath.                                                              |
| Hotwire Turbo Frames   | `<turbo-frame id src loading>`; frames with a `src` load their content with another request.       | `follow` the `src`, sending the `Turbo-Frame` header.                                                                          |
| Phoenix LiveView       | A full server render inside `[data-phx-main]`, plus signed session tokens.                         | `html` source with CSS. Tokens are not decoded, and updates (WebSocket diffs) are out of scope. `inspect()` reports the views. |
| Stimulus               | Controller values in `data-<controller>-<name>-value` attributes.                                  | `css` + `attr`, with the `json`, `number`, or `boolean` transform.                                                             |

`inspect()` reports each framework it detects in `frameworks` (components, views, frames, stream actions) and proposes verified definitions for Livewire components and Turbo Stream actions. See [Inspecting pages](./inspect.md).

#### Livewire

Livewire renders each component's state on its root element. A `livewire` candidate (selected by `kind: "livewire"`, `match`, `selector`, `all`, as with every kind) is:

| Key        | Value                                                                                                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `name`     | Component name (`memo.name`, or `fingerprint.name` in Livewire 2), e.g. `posts.index`.                                       |
| `id`       | Component id (`wire:id`).                                                                                                    |
| `version`  | `3` (`wire:snapshot`, Livewire 3 and later) or `2` (`wire:initial-data`).                                                    |
| `parent`   | The id of the enclosing component for nested components, else `null`.                                                        |
| `data`     | Public properties as plain JSON.                                                                                             |
| `snapshot` | The raw parsed attribute: `{ data, memo, checksum }` in Livewire 3, `{ fingerprint, effects, serverMemo }` in Livewire 2.    |
| `effects`  | The parsed `wire:effects` attribute (listeners, `#[Url]` bindings, ...) in Livewire 3, `effects` in Livewire 2, else `null`. |

Livewire 3 "dehydrates" non-scalar properties into tuples `[value, { "s": "<synthesizer>", ... }]`, nested at every level. `data` decodes them: arrays (`arr`), collections (`clctn`), `stdClass` (`std`), form objects (`form`), Wireables (`wrbl`), Carbon dates (`cbn`, an ISO string), backed enums (`enm`, the backing value), Stringables (`str`), and any other synthesizer become their value. Eloquent models (`mdl`) and Eloquent collections (`elcln`), which Livewire serializes as `null` plus their identity, become that identity without `s`, e.g. `{ "class": "App\\Models\\User", "key": 42 }`: the model's attributes are not in the page. PHP's empty array (`[]`) becomes `{}` for `data` and `effects`. Livewire 2 `data` is plain JSON already; models are described in `serverMemo.dataMeta`.

A snapshot that is not valid JSON, or not a Livewire snapshot, is skipped with a `CANDIDATE_SKIPPED` warning, and the other components still decode. ScrapeLoom does not call Livewire's update endpoint: its requests need the snapshot's `checksum` and a CSRF token, and they change server state.

#### Hotwire Turbo

**Turbo Streams.** A Turbo Stream response (`Content-Type: text/vnd.turbo-stream.html`) is a list of actions. Read it with an `html` source. Servers usually return streams only when the request asks for them, so send Turbo's `Accept` header:

```json
{
  "name": "turbo-stream-actions",
  "source": {
    "type": "html",
    "url": "https://chat.example/rooms/1/messages",
    "request": { "headers": { "Accept": "text/vnd.turbo-stream.html, text/html" } }
  },
  "extract": {
    "css": "turbo-stream",
    "all": true,
    "fields": {
      "action": { "css": ":scope", "attr": "action" },
      "target": { "css": ":scope", "attr": "target" },
      "targets": { "css": ":scope", "attr": "targets" },
      "html": { "css": ":scope > template", "value": "html" }
    }
  },
  "example": [
    {
      "action": "replace",
      "target": "message_counter",
      "targets": null,
      "html": "<span id=\"message_counter\">43</span>"
    }
  ]
}
```

`target` is an element id and `targets` a CSS selector; `remove` and `refresh` actions have no template, so their `html` is `null`. Select inside templates directly, for example `turbo-stream[action=append][target=messages] > template > .message`. Most stream responses answer form submissions (`POST`); set `request.method` and `request.body` to reproduce one. Live streams (`<turbo-stream-source>`, `<turbo-cable-stream-source>` over WebSocket or server-sent events) are not fetched.

**Turbo Frames.** `<turbo-frame id="comments" src="/posts/1/comments" loading="lazy">` loads its content with a separate request, sending a `Turbo-Frame: comments` header. Many servers (turbo-rails) then render only the frame. `follow` the `src`; `src` is a URL attribute, so it is resolved against the page:

```json
{
  "css": "turbo-frame#comments[src]",
  "extract": {
    "follow": {
      "type": "html",
      "url": { "css": ":scope", "attr": "src" },
      "variables": { "frame": { "css": ":scope", "attr": "id" } },
      "request": { "headers": { "Turbo-Frame": { "jsonata": "frame" } } }
    },
    "extract": { "css": "turbo-frame#comments > .comment", "all": true }
  }
}
```

The response contains a `<turbo-frame>` with the same id (Turbo itself extracts it from a full page if needed), so select inside it. Frames without `src` are already in the page.

#### Phoenix LiveView

A LiveView page's first response is a complete server render, so the HTML source and CSS are the way in: the main view is `[data-phx-main]`, nested views have `data-phx-parent-id`, LiveComponents have `data-phx-component`, and stream items are the children of `[phx-update="stream"]` containers, with DOM ids such as `products-1`. There is deliberately no `liveview` embedded kind:

- `data-phx-session` and `data-phx-static` are signed Phoenix tokens holding Erlang terms for the server. They are not page data, and they are not decoded.
- Later updates are rendered diffs pushed over a WebSocket (or long polling) after a channel join, which is out of scope for an HTTP scraper.

`inspect()` reports the views, LiveComponents, and stream containers it finds.

#### Stimulus values

Stimulus controllers read values from `data-<controller>-<name>-value` attributes: `Array` and `Object` values are JSON, `Number` and `Boolean` values are strings. Read them with `attr` and a transform: `{ "css": "[data-controller~='chart']", "attr": "data-chart-series-value", "transform": "json" }`. For JSON in an attribute anywhere in a page, the `attribute` embedded kind also works: `{ "from": { "embedded": { "attribute": "data-chart-series-value" } } }`.

## React Server Components

An RSC selector:

| Option   | Description                                                                                           |
| -------- | ----------------------------------------------------------------------------------------------------- |
| `select` | `payload` (default without `match`), `props` (default with `match`), `elements`, `root`, or `chunks`. |
| `match`  | A JSONata predicate. Selects the first matching item of the selection.                                |
| `all`    | With `match`, every matching item.                                                                    |

The normalized payload:

```json
{
  "root": { "$$typeof": "react.element", "type": "html", "key": null, "props": { "children": [] } },
  "chunks": { "0": {}, "4": { "name": "Widget" } },
  "elements": [
    {
      "$$typeof": "react.element",
      "type": "ProductCard",
      "key": null,
      "props": { "product": { "name": "Widget" } },
      "module": { "id": "9275", "chunks": ["931"], "name": "ProductCard" }
    }
  ],
  "props": [{ "product": { "name": "Widget" } }]
}
```

- **Elements:** each React element becomes `{ $$typeof: "react.element", type, key, props }`. `type` is the HTML tag, the client component's export name (`default` for default exports), or the symbol name (`react.fragment`, `react.suspense`). Client components also carry `module: { id, chunks, name }`.
- **References** (`$1`, `$L1` lazy, `$@1` promises) are resolved to the referenced chunk's value. Text rows (`T`) become strings and `$D` dates become ISO strings. Cycles become `{ "$ref": "<id>" }`.
- **Order:** `elements` and `props` are breadth-first over the root tree, then over other chunks.
- **Inline payloads** support Next.js text rows (`[1, "..."]`) and base64 binary rows (`[3, "..."]`), split across any number of scripts.

## Hypermedia APIs and discovery documents

Linked-data and hypermedia formats need few format-specific features: they are JSON, so a `json` source reads them, and their links are followed with `next` pagination and `follow`, which accept [link objects](#link-objects). [Examples 37–40](./examples.md#37-jsonapi) show complete definitions.

| Format                                                                           | Read with                                                                                                                                                 | Paginate / follow with                                                                                                |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [JSON:API](https://jsonapi.org) (`application/vnd.api+json`)                     | `"transform": "jsonApi"` (compound documents → nested objects)                                                                                            | `{ "type": "next", "next": { "path": "/links/next" } }`                                                               |
| [ActivityStreams 2.0](https://www.w3.org/TR/activitystreams-core/) / ActivityPub | `{ "first": [{ "path": "/orderedItems" }, { "path": "/items" }], "all": true }`                                                                           | `follow` the collection's `first` (a URL or an embedded page), then `{ "type": "next", "next": { "path": "/next" } }` |
| [Hydra](https://www.hydra-cg.com/spec/latest/core/) (API Platform)               | `{ "path": "/hydra:member" }` (or `/member` without the prefix)                                                                                           | `{ "type": "next", "next": { "path": "/hydra:view/hydra:next" } }`                                                    |
| HAL (`application/hal+json`)                                                     | `{ "path": "/_embedded/<rel>" }`                                                                                                                          | `{ "type": "next", "next": { "path": "/_links/next" } }`                                                              |
| [llms.txt](https://llmstxt.org)                                                  | a `text` source with `"transform": "llmsTxt"`                                                                                                             | `follow` a section's link URLs                                                                                        |
| [Web App Manifest](https://www.w3.org/TR/appmanifest/)                           | `follow` `{ "css": "link[rel~='manifest']", "attr": "href" }` with a `json` source; `"transform": "url"` and `$resolveUrl()` resolve against the manifest | —                                                                                                                     |

Content negotiation: the default `Accept` header of `json` sources (`application/json, application/*+json;q=0.9, */*;q=0.8`) accepts `application/vnd.api+json`, `application/activity+json`, and `application/ld+json`, and their responses are parsed as JSON. Servers that serve several representations pick by `Accept`, so ask for the one you want: ActivityPub servers in particular may answer `application/json` with HTML, and API Platform answers it with plain JSON instead of Hydra:

```json
{
  "headers": {
    "Accept": "application/activity+json, application/ld+json; profile=\"https://www.w3.org/ns/activitystreams\";q=0.9"
  }
}
```

ActivityPub servers that require signed requests ("authorized fetch" or "secure mode") answer unsigned requests with `401`; sign them in an injected `fetch`.

## Limits

| Limit               | Default | Description                                                                                   |
| ------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `maxRequests`       | `100`   | Maximum requests per run, not counting retries. Exceeding it throws `REQUEST_LIMIT_EXCEEDED`. |
| `concurrency`       | `4`     | Concurrent requests when following lists of URLs.                                             |
| `maxDepth`          | `5`     | Maximum `follow` nesting. Exceeding it throws `LIMIT_EXCEEDED`.                               |
| `delay`             | `0`     | Minimum milliseconds between the start of consecutive requests.                               |
| `expressionTimeout` | `5000`  | Maximum milliseconds per JSONata evaluation (at least 1).                                     |

## Execution order and semantics

For each extractor: `from` → `let` → kind selection → `all` (array-ify) → `fields`/`extract` (per item with `all`) → `filter` → `transform` → `default`/`missing`.

- Fields are evaluated sequentially in declaration order, so diagnostics are deterministic. Followed URL lists run concurrently, and output order is preserved.
- HTML elements never leak into output. An element that reaches an output position becomes its collapsed text.
- Definitions are compiled once per object (cached in a `WeakMap`). Treat definitions as immutable after the first run.
- `run()` returns the extracted data, or `null` when the root result is missing.

## Writing definitions in YAML

A definition is JSON data, and YAML 1.2 is a superset of JSON, so any definition can be written in YAML: with comments, without quotes, and with multi-line JSONata in block scalars. The top-level example above, in YAML:

```yaml
# yaml-language-server: $schema=https://andrewkucz.github.io/scrapeloom/schema/v2/definition.json
name: product-page
description: Product details from a shop page
version: "1" # quoted: a bare 1 would be a number
inputs:
  type: object
  properties:
    slug: { type: string }
  required: [slug]
source:
  type: html
  url: https://shop.example/products/{slug}
extract:
  fields:
    title: { css: h1 }
output:
  type: object
  properties:
    title: { type: string, minLength: 1 }
  required: [title]
example:
  title: Widget
```

The first-line comment points the [YAML language server](https://github.com/redhat-developer/yaml-language-server) (used by the VS Code YAML extension and most editors) at the published JSON Schema, for autocomplete and validation as you type. A `$schema` key works too and, unlike the comment, also records the [format version](#format-version) in the definition itself, so prefer it for definitions you store.

Load YAML (or JSON) text with `parseDefinition()` from `@scrapeloom/core/yaml`. It needs the optional peer dependency [`yaml`](https://eemeli.org/yaml/); the main `@scrapeloom/core` entry never loads it.

```bash
npm install yaml
```

```ts
import { readFile } from "node:fs/promises";
import { run } from "@scrapeloom/core";
import { parseDefinition } from "@scrapeloom/core/yaml";

const definition = parseDefinition(await readFile("product-page.yaml", "utf8"));
const data = await run(definition, { inputs: { slug: "widget" } });
```

`parseDefinition(text, { format? })` parses the text and validates the result with `validateDefinition()`. `format` is `"json"` or `"yaml"`; by default, text that starts with `{` is read as JSON and anything else as YAML. Any problem throws a `ScraperDefinitionError` (code `INVALID_DEFINITION`) whose `issues` carry a JSON Pointer and, when it can be located, the 1-based `line` and `column` in the text:

```text
Invalid scraper definition "product-page" (YAML): /extract/fields/title/atr (line 15, column 23): Unknown property "atr"
Invalid YAML in scraper definition: Map keys must be unique (line 3, column 1)
```

YAML is read so that it produces exactly the data a JSON definition can hold:

- **YAML 1.2 core schema.** Only JSON-compatible scalars are recognized: `2024-05-01`, `yes`, `no`, `on`, and `off` are strings, not dates or booleans. Quote values that would otherwise be numbers, booleans or `null`, such as `version: "1"` or a JSONata expression like `"true"`.
- **Quoting.** Quote strings that YAML would otherwise read differently: URI templates that start with `{` (`url: "{+url}"`, which is otherwise a mapping), CSS selectors that start with `#` or `[` (`css: "#main"`; an unquoted `#` after a space starts a comment), keys and values that start with `@`, `*`, `&`, `!`, or `%` (`"@type"`), JSONata that starts with `{` or `[`, and any `{`, `}`, `[`, `]`, or `,` inside a flow collection (`source: { type: html, url: "https://shop.example/p/{id}" }`). Block scalars (`|`) need no quoting. Most of these mistakes surface as validation or syntax errors with a line number.
- **Tags.** Core schema tags (`!!str`, `!!int`, `!!float`, `!!bool`, `!!null`, `!!map`, `!!seq`) work. Any other tag, including YAML 1.1's `!!timestamp`, `!!binary`, and `!!set`, and custom tags such as `!env`, is an error.
- **Anchors and aliases** (`&name`, `*name`) are expanded into independent copies. A recursive alias is an error, and so are more than 100 aliases (a guard against "billion laughs" documents).
- **Merge keys** (`<<: *defaults`) are supported; keys written in the mapping override merged ones. Keep shared anchors under an `x-` key, which validation ignores, e.g. `x-defaults: &defaults`.
- **Duplicate keys** are an error (in JSON text, `JSON.parse` keeps the last one).
- **Keys** are always strings: `1:` and `true:` become `"1"` and `"true"`. Collection keys (`? [a, b]`) are an error.
- **One document per file.** A second document (after `---`) is an error. Comments are discarded.

To convert an existing JSON definition, `stringify(definition)` from the `yaml` package produces YAML that `parseDefinition()` reads back as the same definition.
