# Standards

ScrapeLoom prefers established open standards to inventing new syntax. This document records **every standard considered during development**, whether it was adopted, how it is implemented, and where the implementation deviates from it or is limited. Compliance is claimed only where the implementation and tests support it.

**Summary**

| Concern                     | Standard                                                                                | Status                                                   |
| --------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| URL interpolation           | RFC 6570 URI Template, Level 4                                                          | Adopted, full conformance with the official suite        |
| Input and output schemas    | JSON Schema draft 2020-12                                                               | Adopted                                                  |
| Definition format schema    | JSON Schema draft-07                                                                    | Adopted (generated)                                      |
| Output validation (runtime) | Standard Schema v1                                                                      | Adopted                                                  |
| JSON transformation         | JSONata                                                                                 | Adopted                                                  |
| HTML/XML selection          | CSS Selectors (Level 3 + parts of Level 4)                                              | Adopted                                                  |
| HTML/XML selection          | XPath 1.0                                                                               | Adopted (via the `xpath` package)                        |
| HTTP configuration          | WHATWG Fetch (`RequestInit`, `AbortSignal`)                                             | Adopted                                                  |
| Definition serialization    | JSON (RFC 8259)                                                                         | Adopted                                                  |
| Pointers into JSON          | RFC 6901 JSON Pointer                                                                   | Adopted                                                  |
| Fragment references         | JSON Reference-style `$ref`                                                             | Adopted (local only)                                     |
| HTML parsing                | WHATWG HTML parsing algorithm                                                           | Adopted (via parse5)                                     |
| URL resolution              | WHATWG URL                                                                              | Adopted                                                  |
| Character encodings         | WHATWG Encoding                                                                         | Adopted (simplified sniffing)                            |
| Structured data             | JSON-LD 1.1, Schema.org, WHATWG Microdata, Open Graph, Twitter Cards, Dublin Core       | Adopted (extraction, not semantic processing)            |
| Structured data             | RDFa Lite 1.1                                                                           | Adopted (Lite subset)                                    |
| Structured data             | microformats2 parsing                                                                   | Adopted (via `microformats-parser`)                      |
| Feeds and XML               | XML 1.0, RSS 0.9x/1.0/2.0, Atom (RFC 4287), JSON Feed 1.1                               | Adopted (normalized `feed` source)                       |
| Sitemaps                    | Sitemaps 0.9 protocol (+ Google image/video/news extensions), robots.txt `Sitemap:`     | Adopted (`sitemap` source)                               |
| Tabular data                | RFC 4180 CSV (and TSV)                                                                  | Adopted (`csv` source)                                   |
| GraphQL                     | GraphQL over HTTP (draft), Apollo APQ                                                   | Adopted (`graphql` source)                               |
| Compression                 | gzip (RFC 1952) via Compression Streams                                                 | Adopted (raw `.gz` bodies)                               |
| Line-delimited JSON         | NDJSON / JSON Lines, RFC 7464                                                           | Adopted                                                  |
| Event streams               | WHATWG HTML server-sent events (`text/event-stream`)                                    | Adopted (`sse` source)                                   |
| Calendars                   | RFC 5545 iCalendar (+ RFC 6868, RFC 7986 `NAME`/`URL`)                                  | Adopted (`ical` source; no recurrence expansion)         |
| HTTP semantics              | RFC 9110 (status codes, `Retry-After`)                                                  | Adopted                                                  |
| Typed links                 | RFC 8288 Web Linking (`Link` header), HTML `<link>`                                     | Adopted (`$response.links`, `inspect()` discovery)       |
| Dates                       | ISO 8601 / RFC 3339 output; XPath F&O picture strings                                   | Adopted                                                  |
| JavaScript literals         | ECMAScript grammar (ESTree AST)                                                         | Adopted for safe literal parsing                         |
| React Flight / RSC          | React's Flight wire format (unspecified)                                                | Adopted, de facto format                                 |
| Server-rendered UI state    | Livewire snapshots, Hotwire Turbo Streams/Frames, Phoenix LiveView markup (unspecified) | Adopted, de facto formats (LiveView: detection only)     |
| Query caches                | TanStack Query dehydrated state, v4–v5; tRPC, superjson (unspecified)                   | Adopted, de facto format (`dehydratedQueries` transform) |
| Hypermedia JSON APIs        | JSON:API 1.1 (and 1.0)                                                                  | Adopted (`jsonApi` transform, link objects)              |
| Linked-data collections     | ActivityStreams 2.0 collections (ActivityPub)                                           | Adopted for collections and paging (no AS2 vocabulary)   |
| Discovery documents         | llms.txt (llmstxt.org proposal)                                                         | Adopted (`llmsTxt` transform)                            |
| Discovery documents         | W3C Web App Manifest                                                                    | Adopted (curated `web-app-manifest` definition)          |
| Embeds                      | oEmbed 1.0 (JSON)                                                                       | Adopted (curated `oembed` definition, discovery)         |
| JSONPath                    | RFC 9535                                                                                | Considered, not adopted                                  |
| JMESPath                    | JMESPath spec                                                                           | Considered, not adopted                                  |
| XPath 2.0+ / 3.1            | XPath 3.1                                                                               | Considered, not adopted                                  |
| RDFa (full)                 | RDFa 1.1 Core                                                                           | Considered, not adopted (Lite subset adopted)            |
| JSON-LD processing          | JSON-LD 1.1 Processing Algorithms                                                       | Considered, not adopted                                  |
| Relaxed JSON                | JSON5                                                                                   | Considered, not adopted                                  |
| Linked-data collections     | Hydra Core Vocabulary                                                                   | Considered, not adopted (documented pattern)             |
| Hypermedia JSON APIs        | HAL (`application/hal+json`)                                                            | Considered, not adopted (`href` link objects work)       |
| Crawling etiquette          | RFC 9309 (robots.txt) allow/disallow rules                                              | Considered, not adopted (only `Sitemap:` lines are read) |
| HTTP caching                | RFC 9111                                                                                | Considered, not adopted                                  |
| URL matching                | WHATWG URLPattern                                                                       | Adopted (`urlPattern`; native or `urlpattern-polyfill`)  |

---

## RFC 6570 URI Template

- **Specification:** https://www.rfc-editor.org/rfc/rfc6570
- **Version:** RFC 6570 (March 2012), **Level 4**.
- **Purpose:** every source `url` (and `follow.url` when it is a string) is a URI template. Variables come from inputs, `variables`, `let` bindings (inside `follow`), and the pagination variable.
- **Implementation:** ScrapeLoom's own module, `src/templates/uri-template.ts` (exported as `parseUriTemplate` / `expandUriTemplate`).
- **Rationale:** the research evaluated seven JavaScript implementations against the official test suite, and none passed all of it. The most popular, `url-template`, fails 42 of 270 cases: it never rejects malformed templates, and it mishandles pct-encoded triplets with `+`/`#` and multibyte prefixes. ScrapeLoom needs strict parsing so that it can report template errors (with positions) when a definition is validated, and it needs the list of variable names to check pagination variables. A separate parse step and about 300 lines of code made a dependency unnecessary.
- **Supported:**
  - all operators (`+ # . / ; ? &`);
  - prefix modifiers `{var:3}` (1–9999, counted in Unicode code points);
  - explode `{var*}`;
  - lists and associative arrays (objects);
  - pct-encoded variable names;
  - UTF-8 percent-encoding;
  - U+R encoding for `+` and `#`, which passes existing pct-triplets through;
  - literal encoding.
- **Conformance:** passes **all 270 cases** of https://github.com/uri-templates/uritemplate-test (`spec-examples`, `spec-examples-by-section`, `extended-tests`, `negative-tests`). The suite is vendored in `tests/fixtures/uritemplate-test` and run in CI.
- **Deviations and choices:**
  - `null` and `undefined` values, and empty lists and objects, are undefined (RFC §2.3).
  - A prefix modifier on a list or object is an **error**, as RFC §2.4.1 recommends.
  - `'` is accepted as a literal, following the official test suite (the RFC's ABNF omits it, but it is a reserved sub-delim).
  - Non-string scalars are stringified: booleans become `true`/`false`, a `Date` becomes ISO 8601, and nested objects become JSON.
- **Example:** `https://api.example.com/products/{id}{?page,tags*}` with `{ id: "a b", page: 2, tags: ["x","y"] }` expands to `https://api.example.com/products/a%20b?page=2&tags=x&tags=y`.
- **Alternatives considered:** url-template 3.1.1, uri-template 2.0.0, uri-templates 0.2.0, URI.js `URITemplate` 1.19.11, @hyperjump/uri-template 0.3.0 (it treats `null` as defined), rfc6570-uri-template 1.1.0 (the closest; it rejects templates without expressions), and uri-template-lite. URI.js was also evaluated as a general URI utility; WHATWG `URL` covers ScrapeLoom's needs.

## JSON Schema (inputs and output)

- **Specification:** https://json-schema.org/draft/2020-12
- **Version:** **draft 2020-12**, the only dialect used for `definition.inputs` and `definition.output`. A `$schema` keyword inside them, if present, must be `https://json-schema.org/draft/2020-12/schema`.
- **Purpose:**
  - `inputs` declares and validates runtime inputs before any request is made;
  - `output` declares the shape of the result and validates it at the end of every run, so a definition stored as data carries its own output contract.
- **Implementation:** [@cfworker/json-schema](https://github.com/cfworker/cfworker/tree/main/packages/json-schema) 4.1.6, used internally and never exposed.
- **Rationale:**
  - It is an interpreter, with no `eval` or `new Function`, so it works under strict CSP and in edge runtimes such as Cloudflare Workers.
  - It has zero dependencies, is about 6 KB gzipped, ships native ESM, supports draft 2020-12, and reports errors as JSON Pointer locations.
  - Ajv is faster through code generation, but that same code generation excludes those runtimes.
- **Supported:**
  - All draft 2020-12 vocabularies supported by the validator, including `$ref`/`$defs`, combinators, `if`/`then`/`else`, `unevaluatedProperties`, and `dependentSchemas`.
  - `format` is **asserted** for `date`, `time`, `date-time`, `duration`, `email`, `hostname`, `ipv4`, `ipv6`, `uri`, `uri-reference`, `uri-template`, `url`, `uuid`, `regex`, `json-pointer`, and `relative-json-pointer`.
  - Validators are cached per schema object.
  - `output` schemas are checked structurally by `validateDefinition()` (keyword value types, `type` names, regular expressions, and `$ref`s that must resolve inside the schema), so a malformed schema fails before any request rather than during validation.
- **Deviations and choices:**
  - **Input defaults are applied** (JSON Schema defines `default` only as an annotation). Missing properties receive their `default` before validation, recursively through `properties` and `items`, but not through `$ref` or combinators.
  - **Output defaults are not applied.** In `output`, `default` stays an annotation, as the specification defines it: output validation never changes the data, and extractors already have their own `default`.
  - No type coercion.
  - Validation issues are reported as `{ instancePath, schemaPath, keyword, message }`, preferring leaf errors over aggregate ones (`properties`, `items`, ...). Output issues also carry a Standard Schema `path`, so `ScraperOutputValidationError.issues` has one shape whichever schema failed.
  - The validator intentionally skips a small set of official test-suite cases; see its `test/unsupported.ts`.
  - Remote `$ref`s are not fetched.
- **Example:** `{ "type": "object", "properties": { "page": { "type": "integer", "minimum": 1, "default": 1 } } }`
- **Alternatives considered:**
  - Ajv 8 (`ajv/dist/2020` + ajv-formats): code generation, CommonJS.
  - @hyperjump/json-schema: most spec-faithful, but its API is async and URI-registry based, and it fetches remote schemas.
  - json-schema-library: heavier; aimed at editors.

## JSON Schema (definition format)

- **Specification:** https://json-schema.org/draft-07/schema
- **Version:** **draft-07**, the dialect with the broadest editor support (VS Code and JetBrains).
- **Purpose:**
  - the published schema `@scrapeloom/core/schema.json` (`schema/scraper-definition.schema.json`). It gives editors autocomplete and validation for `.json` definitions that use `"$schema"`;
  - the **format version** of a definition. Its `$id` is a versioned URL served by GitHub Pages from [`docs/schema/`](https://github.com/andrewkucz/scrapeloom/tree/main/docs/schema) (`https://andrewkucz.github.io/scrapeloom/schema/v2/definition.json`), and a definition's `"$schema"` names the format it was written against, the way a JSON Schema's `$schema` names its dialect.
- **Implementation:** generated from the TypeScript types with `ts-json-schema-generator` (`vp run generate:schema`). A test fails if the published file is stale, or if its `$id` disagrees with `DEFINITION_SCHEMA_URL`.
- **Versioning:**
  - The version is read from the published URL (`…/scrapeloom/schema/v<version>/`), or from `@scrapeloom/core@<version>/` in the npm URLs used before it (any CDN or path). A version this release does not read is a definition issue at `/$schema`.
  - Unversioned URLs, dist-tags, other URLs, and a missing `$schema` are read as the current format, so definitions written before versioned URLs keep working.
  - The version belongs to the format, not to the package: it changes only when the format changes incompatibly, which happens only in a major release. A future major can recognize older definitions by their `$schema` and migrate them.
  - Alternatives considered: a dedicated field (like OpenAPI's `"openapi": "3.1.0"`). Rejected because `$schema` already identifies the document's vocabulary in JSON Schema-based formats, every curated definition already carries it, and editors use the same URL to load the matching schema. A second marker could disagree with it. The user's own `version` field stays free for versioning the definition itself.
- **Rationale:** generating the schema from the types prevents the drift the research found in Scrapit, whose schema and code disagree.
- **Deviations and limitations:**
  - The JSON Schema checks **structure** only. `validateDefinition()` additionally checks semantics: CSS selector syntax, JSONata syntax, regular expressions, URI template syntax, JSON Pointers, `$ref` targets, named-source references, and pagination variables.
  - The schema is recursive (extractors nest), which some LLM structured-output APIs reject.
  - `x-*` extension keys are allowed through `patternProperties`.

## Standard Schema

- **Specification:** https://standardschema.dev (https://github.com/standard-schema/standard-schema)
- **Version:** `StandardSchemaV1` from `@standard-schema/spec` 1.1.0.
- **Purpose:** optional, runtime output validation through `run(definition, { schema })`, with the result type inferred from the schema. It complements the definition's own [`output` JSON Schema](#json-schema-inputs-and-output).
- **Implementation:** `src/validation/standard-schema.ts`. It calls `schema["~standard"].validate(value)` and awaits a `Promise` result when there is one. The spec package is types-only, so it adds nothing at runtime.
- **Supported:**
  - Any compliant validator, including Zod, Valibot, ArkType, and Effect Schema (Zod, Valibot, and ArkType are tested).
  - Synchronous and asynchronous validators.
  - Transformations: the validator's output value is returned.
  - Issues are preserved on `ScraperOutputValidationError.issues`, and the unvalidated value on `.output`.
  - Types: `StandardSchemaV1.InferOutput<TSchema>`.
- **Deviations:** none. The Standard Schema is supplied at runtime and is never part of the JSON definition, by design: it is code (Zod, Valibot, ...), and it provides type inference and transforms.
- **Relation to `output`:** a definition can also carry a JSON Schema `output`, which travels with the definition when it is stored as data. Both apply when both are present: `output` first, against the extracted value (`ScraperOutputValidationError.origin === "definition"`), then `options.schema` against the same value, whose result (transforms included) is returned (`origin === "runtime"`). `validateOutput: false` skips only `output`. Earlier designs rejected JSON Schema output validation in the definition as a _replacement_ for the runtime schema, because the runtime requirement is validator-agnostic validation with type inference; as a complement, it makes definitions self-contained without losing either.
- **Alternatives considered:**
  - `StandardJSONSchemaV1` (new in 1.1), which could later convert a Zod schema into a definition's `output`.

## JSONata

- **Specification:** https://docs.jsonata.org (language reference); https://github.com/jsonata-js/jsonata
- **Version:** jsonata-js **2.2.2** (the JSONata 2.x language).
- **Purpose:** the expression language for JSON querying and transformation: `jsonata` extractors, `filter`, `match`, `{ "jsonata": ... }` transforms, and dynamic headers and bodies.
- **Implementation:** the reference implementation. Expressions are compiled once and cached, and evaluated with `{ timeout, stack: 500, sequence: 1_000_000 }` guards.
- **Rationale:**
  - JSONata is a mature, documented, declarative language with string, numeric, date (`$toMillis` with XPath picture strings), regex, higher-order, and object-construction functions.
  - Expressions are plain strings, which keeps definitions serializable.
  - It cannot reach JavaScript globals or prototypes.
- **Supported:** the full language. Bindings: `$inputs`, `$url`, `$response`, `$page`, `let` names. Helper functions: `$resolveUrl`, `$parseNumber`, `$parseDate`, `$collapseWhitespace`.
- **Deviations and limitations:**
  - Results are normalized to plain JSON data (JSONata sequences become arrays).
  - The singleton-sequence behaviour, where one match returns a value rather than an array, is standard JSONata. `all: true` normalizes it.
  - **A regular expression inside JSONata cannot be interrupted by the timeout.** A catastrophic-backtracking pattern can block the event loop. Treat definitions from untrusted sources accordingly (see [architecture](./architecture.md#security-model)).
- **Example:** `items[price > $inputs.minPrice].{ "name": title, "price": $number(price) }`
- **Alternatives considered:**
  - JMESPath (below).
  - JSONPath (below).
  - A custom expression language, rejected per the standards-first principle.

## CSS Selectors

- **Specification:** https://www.w3.org/TR/selectors-3/ and https://www.w3.org/TR/selectors-4/
- **Version:** Selectors Level 3, plus parts of Level 4 (`:is`, `:where`, `:not(list)`, `:has()` including relative forms, `:scope`), as implemented by css-select (through Cheerio 1.2).
- **Purpose:** selecting elements in HTML and XML documents (`css` extractors, `embedded.selector`).
- **Implementation:** [Cheerio](https://cheerio.js.org) 1.2 (`cheerio/slim` entry) over css-select.
- **Supported:**
  - all combinators;
  - attribute selectors, including the `i` flag;
  - structural pseudo-classes (`:nth-*`, `:first-*`, `:last-*`, `:only-*`, `:empty`, `:root`);
  - `:has`, `:is`, `:where`, `:not`, `:scope`;
  - form pseudo-classes;
  - jQuery-style extensions (`:contains`, `:icontains`, `:eq`, `:first`, `:last`, `:gt`, `:lt`, `:even`, `:odd`).
- **Deviations and limitations:**
  - Not supported, and rejected at definition validation: `:nth-child(An+B of S)`, `:lang()`, `:dir()`, namespace selectors (`ns|tag`), and pseudo-elements (`::text`, `::attr()`).
  - Text versus attribute selection is expressed in JSON (`value`, `attr`), not in selector syntax.
  - XML namespace prefixes must be escaped (`dc\:creator`).
  - ScrapeLoom matches **descendants** of the context, with `:scope` for the context element.
  - Ordered fallbacks (`"css": ["a", "b"]`) are a ScrapeLoom feature, distinct from the CSS selector list `a, b`, which returns document order.
- **Alternatives considered:** XPath (below); Cheerio's own `$.extract()` (not JSON-only, because `value` may be a function).

## WHATWG Fetch

- **Specification:** https://fetch.spec.whatwg.org
- **Version:** the Fetch Living Standard as implemented by the runtime (Node.js ≥ 22 undici, Deno, Bun, browsers, Workers).
- **Purpose:** all HTTP is performed with a `fetch`-compatible function. The definition's `request` is a JSON subset of `RequestInit`, and runtime `fetchOptions` is a full `RequestInit`.
- **Implementation:** `src/http/fetch.ts`. The `fetch` implementation is injectable (`options.fetch`), which serves proxies, test fixtures, caching, and browser adapters.
- **Supported:**
  - The definition can set `method`, `headers`, `body` (JSON, form, text), `redirect`, `credentials`, `cache`, `mode`, `referrer`, `referrerPolicy`, `integrity`, `keepalive`, and `priority`.
  - `AbortSignal` cancellation, combined with per-attempt timeouts through `AbortSignal.any` and `AbortSignal.timeout`.
  - A deterministic merge policy, documented in [definitions.md](./definitions.md#merge-policy-with-runtime-fetchoptions).
- **Deviations:** non-2xx responses are errors unless listed in `acceptStatus` (fetch itself resolves them). Only `http:` and `https:` URLs are allowed.

## JSON (RFC 8259)

- **Specification:** https://www.rfc-editor.org/rfc/rfc8259 (also ECMA-404)
- **Purpose:** definitions are JSON documents, and output is JSON-compatible data.
- **Implementation:** `validateDefinition()` rejects anything that is not JSON data: functions, symbols, BigInts, non-finite numbers, class instances such as `Date`, and cycles.
- **Deviations:**
  - Tolerant parsing of **embedded** page data (not definitions). It escapes raw control characters, strips comment and CDATA wrappers, decodes HTML-escaped quotes, and falls back to relaxed JavaScript literal syntax.
  - Anti-hijacking prefixes (`)]}'`, `while(1);`) are stripped from JSON API responses.

## RFC 6901 JSON Pointer

- **Specification:** https://www.rfc-editor.org/rfc/rfc6901
- **Purpose:**
  - `path` extractors (`/items/0/name`);
  - `$ref` targets (`#/fragments/price`);
  - locations in `DefinitionIssue.pointer`, `InputIssue.instancePath`, and `InputIssue.schemaPath`.
- **Implementation:** `src/extract/json-pointer.ts`, with full support for `~0`/`~1` escapes and the URI-fragment form.
- **Deviations:** an unresolvable pointer evaluates to missing; it does not throw. `-` (past-the-end) is treated as missing.

## JSON Reference (`$ref`)

- **Specification:** https://datatracker.ietf.org/doc/html/draft-pbryan-zyp-json-ref-03 (also the `$ref` semantics of JSON Schema)
- **Purpose:** reusable extraction fragments (`{ "$ref": "#/fragments/name" }`).
- **Deviations:**
  - Only local references (`#/...`) are supported. Remote references are rejected, by design: definitions never trigger I/O.
  - Sibling keywords are allowed and act as modifiers applied after the referenced extractor (as in JSON Schema 2019-09+).
  - Recursive references are allowed and bounded by the data.

## WHATWG HTML parsing

- **Specification:** https://html.spec.whatwg.org/multipage/parsing.html
- **Purpose:** HTML is parsed exactly as browsers parse it. Implied elements exist (`<tbody>`), and unclosed tags close where browsers close them, so selectors written against browser DevTools work.
- **Implementation:** parse5 7 with `parse5-htmlparser2-tree-adapter`, wrapped by `cheerio/slim`. This avoids loading Cheerio's network stack (undici).
- **Deviations:**
  - `<base href>` is honoured for URL resolution; Cheerio itself ignores it.
  - Scripts never execute, and there is no rendering or layout (no `innerText` semantics).
  - `<template>` content is moved into the `<template>` element instead of a separate document fragment, so CSS and XPath can select into it (Turbo Stream templates, declarative shadow DOM). Browsers' `querySelector` does not search template content. Serialization is unchanged.
  - The `action` attribute is resolved as a URL only on `<form>`, where HTML defines it as one.

## WHATWG URL

- **Specification:** https://url.spec.whatwg.org
- **Purpose:** resolving relative URLs (attribute values, `next` links, `follow` targets, the `url` transform, `$resolveUrl`) against the document base URL: the final response URL after redirects, adjusted by `<base href>`.
- **Implementation:** the global `URL` class.
- **Notes:**
  - Resolution happens at extraction time. The DOM is never rewritten, so attribute selectors like `a[href^="/p/"]` keep working (the x-ray research found DOM rewriting broke them).
  - `srcset` candidates are resolved individually.

## WHATWG Encoding

- **Specification:** https://encoding.spec.whatwg.org
- **Purpose:** decoding response bodies.
- **Implementation:** `TextDecoder` with labels taken from a BOM, the `Content-Type` charset, or (for HTML/XML) a `<meta charset>` / `http-equiv` / XML declaration in the first 1024 bytes. The default is UTF-8.
- **Deviations:** the prescan is a simplified version of the HTML encoding-sniffing algorithm. There is no statistical detection, and unknown labels fall back to UTF-8.

## JSON-LD 1.1

- **Specification:** https://www.w3.org/TR/json-ld11/
- **Purpose:** discovering structured data in `<script type="application/ld+json">`.
- **Implementation:** `src/embedded/discover.ts`.
  - The `type` match is case-insensitive and ignores parameters.
  - Each block is parsed tolerantly and isolated: one malformed block does not discard the others, unlike extruct.
  - Top-level arrays and `@graph` are flattened into individual nodes, which inherit the enclosing `@context`.
- **Deviations and limitations:**
  - **No JSON-LD processing.** There is no expansion, compaction, framing, or remote context loading (that would add latency and SSRF risk), so terms are matched as written, e.g. `` `@type` = 'Product' ``.
- **Alternatives considered:** `jsonld` (digitalbazaar), rejected because its default document loader fetches remote contexts.

## Schema.org

- **Specification:** https://schema.org
- **Purpose:** the vocabulary most JSON-LD and microdata use. ScrapeLoom does not interpret it: you match types and properties with JSONata. The examples show common Schema.org patterns (`Product`, `Offer`, `JobPosting`).

## WHATWG Microdata

- **Specification:** https://html.spec.whatwg.org/multipage/microdata.html
- **Purpose:** the `microdata` representation (and `metadata.microdata`).
- **Implementation:** `src/metadata/microdata.ts`, which follows the spec's "microdata to JSON" output format: `{ type: [], id?, properties: { name: [values] } }`, with values always in arrays.
  - It implements property crawling with `itemref` and tree-order sorting.
  - Top-level items are `itemscope` elements without `itemprop`.
  - The value rules: `meta@content`, media `src`, `a`/`area`/`link` `href`, `object@data`, `data`/`meter` `value`, `time@datetime` (or the text), and otherwise the text content.
  - URL values and `itemid` are resolved.
  - Cycles are protected.
- **Deviations:** text content is whitespace-collapsed. Several extruct bugs are fixed: `<time>` without `datetime` uses its text, `itemref` order no longer matters, and `itemid` is resolved.

## Open Graph protocol, Twitter Cards, Dublin Core

- **Specifications:** https://ogp.me; https://developer.x.com/en/docs/twitter-for-websites/cards/overview/markup; https://www.dublincore.org/specifications/dublin-core/dc-html/
- **Purpose:** `openGraph`, `metadata.twitter`, and `metadata.dublinCore`.
- **Implementation:** `src/metadata/metadata.ts`.
  - `meta` elements are read from `property`, `name`, `itemprop`, and `http-equiv`, so the common `name="og:*"` mistake is accepted.
  - Open Graph prefixes: `og`, `article`, `product`, `music`, `video`, `book`, `profile`, `fb`, `business`, `place`, `restaurant`.
  - Repeated properties become arrays, and URL-valued properties (`og:image`, `og:url`, `*:secure_url`, `twitter:image`, ...) are resolved.
  - Dublin Core is limited to `DC.*` / `DCTERMS.*` names, which avoids extruct's `description` false positive.
- **Structured properties:** `from: "openGraphObjects"` (`src/metadata/open-graph.ts`) implements https://ogp.me/#structured and https://ogp.me/#array. `og:image`, `og:video`, and `og:audio` start new objects; following `:width`, `:height`, `:alt`, `:type`, and `:secure_url` describe the latest one. Vertical namespaces are grouped (`article.tag`), and protocol arrays such as `article:tag` and `og:locale:alternate` are always arrays. Numeric properties become numbers.
- **Deviations:**
  - The flat `openGraph` map keeps structured properties as separate keys (use `openGraphObjects` for grouping).
  - `prefix=` declarations are not interpreted (RDFa extraction reads them; see below).

## XML 1.0, RSS, Atom, JSON Feed

- **Specifications:** https://www.w3.org/TR/xml/; https://www.rssboard.org/rss-specification; https://web.resource.org/rss/1.0/spec; https://www.rfc-editor.org/rfc/rfc4287; https://www.jsonfeed.org/version/1.1/
- **Purpose:** the `xml` source (CSS or XPath over XML), and the `feed` source, which normalizes every feed format into one shape.
- **Implementation:** htmlparser2's XML mode through Cheerio. It is case-sensitive, handles CDATA, and does not expand DTD entities, which prevents entity-expansion attacks. `src/formats/feed.ts` maps RSS 0.9x/2.0, RSS 1.0 (RDF), Atom 1.0 (including `type="xhtml"` content, `xml:base`, and `rel` links), and JSON Feed 1.0/1.1 onto `{ format, title, link, feedUrl, items: [...] }`. Common extensions are read: `content:encoded`, Dublin Core, Media RSS, and iTunes images.
- **Deviations:**
  - It is not a validating XML processor. CSS matches prefixes literally (`dc\:creator`); XPath resolves namespaces (`namespaces` option) and also matches unprefixed names in any namespace.
  - Feed normalization keeps one value per field; rare extensions (podcast chapters, `georss`) need an `xml` source.
- **Alternatives considered:** fast-xml-parser (XML → JSON), and feed libraries such as rss-parser, which couple to their own fetch and lack JSON Feed. Their normalization is easy to own.

## XPath 1.0

- **Specification:** https://www.w3.org/TR/xpath-10/
- **Purpose:** the `xpath` extractor kind, for users coming from Scrapy, lxml, or browser DevTools "Copy XPath", and for XML with namespaces.
- **Implementation:** the [`xpath`](https://www.npmjs.com/package/xpath) package (pure JS, no dependencies) evaluated over the **same** parse5/domhandler tree used for CSS, through small read-only DOM views (`src/extract/xpath.ts`). The views are cached per node, so XPath's identity-based node-set operations and document order work. Results map to text, attribute values (URL-resolved), elements (as context), or scalars.
- **Deviations:** HTML name tests are case-insensitive, and unprefixed name tests match any namespace (`allowAnyNamespaceForNoPrefix`), which makes `//entry` work on Atom without a namespace map. XPath 2.0+ (sequences, regex functions) is not available; use JSONata transforms for those.

## Sitemaps protocol

- **Specifications:** https://www.sitemaps.org/protocol.html; Google image, video, and news sitemap extensions; `xhtml:link` hreflang alternates; RFC 9309 §2.3.5 / robots.txt `Sitemap:` lines.
- **Purpose:** the `sitemap` source (`src/formats/sitemap.ts`): `<urlset>`, `<sitemapindex>` (followed breadth-first up to `maxSitemaps`), plain-text sitemaps, and robots.txt.
- **Deviations:** the 50,000-URL / 50 MB limits are not enforced (the request and sitemap caps bound the work). Only robots.txt's `Sitemap:` directives are read; allow/disallow rules are not applied (see RFC 9309 below).

## RFC 4180 CSV

- **Specification:** https://www.rfc-editor.org/rfc/rfc4180; IANA `text/tab-separated-values`
- **Purpose:** the `csv` source (`src/formats/csv.ts`). It handles quoted fields, `""` escapes, embedded line breaks, CRLF/LF, and a UTF-8 BOM, plus a configurable or detected delimiter (`,` `;` tab `|`).
- **Deviations:** the header line is assumed by default (RFC 4180 makes it optional; set `"header": false`). Values stay strings, with no type inference.

## GraphQL over HTTP

- **Specification:** https://graphql.github.io/graphql-over-http/draft/ (draft); Apollo automatic persisted queries.
- **Purpose:** the `graphql` source. It sends `POST` with `application/json` `{ query, operationName, variables, extensions }`, or `GET` with those as query parameters. It accepts `application/graphql-response+json` and `application/json`.
- **Behaviour:** `data` becomes the root context. `errors` with no `data` fail with `GRAPHQL_ERROR`; partial results give a `GRAPHQL_ERRORS` diagnostic, as the specification recommends. HTTP status handling follows the rest of the library.

## gzip and Compression Streams

- **Specifications:** https://www.rfc-editor.org/rfc/rfc1952; https://compression.spec.whatwg.org
- **Purpose:** bodies that are gzip files rather than `Content-Encoding: gzip` (for example `sitemap.xml.gz`) are detected by their magic bytes and inflated with the standard `DecompressionStream`, which works in browsers, Node.js, Deno, Bun, and workers.

## RDFa Lite 1.1

- **Specification:** https://www.w3.org/TR/rdfa-lite/
- **Purpose:** `from: "rdfa"` (`src/metadata/rdfa.ts`).
- **Implementation:** the five RDFa Lite attributes (`vocab`, `typeof`, `property`, `resource`, `prefix`) plus `about` and `content`, and `href`/`src` object values. It uses the RDFa initial context prefixes (`schema`, `og`, `dc`, `foaf`, ...). Items are reported in microdata's JSON shape. Properties outside any typed item describe the document itself (the first item, `type: []`), so `<meta property="og:title">` is visible here too.
- **Deviations:** it is not a full RDFa Core processor. There is no triple generation, `rel`/`rev` chaining, `datatype` interpretation, or `inlist`. Use JSON-LD when a page offers both.

## microformats2

- **Specification:** https://microformats.org/wiki/microformats2-parsing
- **Purpose:** `from: "microformats"`.
- **Implementation:** [`microformats-parser`](https://www.npmjs.com/package/microformats-parser), which passes the official microformats test suite, implements backcompat for classic microformats (hCard, hEntry, hReview, ...), and uses parse5, the parser ScrapeLoom already depends on. Output is the canonical `{ items, rels, "rel-urls" }` JSON.

## NDJSON / JSON Lines / RFC 7464

- **Specifications:** https://github.com/ndjson/ndjson-spec; https://jsonlines.org; https://www.rfc-editor.org/rfc/rfc7464
- **Purpose:** `json` sources with `format: "ndjson"`, which is auto-detected from `application/x-ndjson`, `application/jsonl`, and `application/json-seq`. The result is an array of values; blank lines are skipped and RS separators are stripped.

## WHATWG server-sent events

- **Specification:** https://html.spec.whatwg.org/multipage/server-sent-events.html (event stream format and interpretation)
- **Purpose:** the `sse` source (`src/formats/sse.ts`), for streaming APIs (AI completions, progress and live-update endpoints) that answer with `text/event-stream`.
- **Implementation:** the interpretation algorithm as specified: UTF-8 decoding with one leading BOM ignored; CRLF, LF, and CR line endings (also when a CRLF pair is split across network chunks); `:` comment lines; one space after the colon stripped; `event`, `data` (joined with LF, trailing LF removed), `id` (ignored when it contains NUL, persisting as the last event ID), and `retry` (ASCII digits only); dispatch on a blank line only when the data buffer is not empty. The body is read incrementally through the Streams API, so reading stops (and the connection is cancelled) at `maxEvents`, `until`, or the `done` sentinel, and a timeout keeps the events received so far.
- **Deviations:**
  - Not a live `EventSource`: there is no reconnection, so `retry` is reported on its event, and `Last-Event-ID` must be sent explicitly (`request.headers`) if a resumption point is wanted.
  - When a **complete** body ends without the final blank line, the pending event is dispatched (the specification discards it), with a `STREAM_UNTERMINATED` diagnostic. A body cut short by a timeout or connection error drops it, as the specification does.
  - `data` can be JSON-parsed (`data` option), and the `[DONE]` sentinel used by OpenAI-compatible APIs ends the stream by default. Neither is part of the format.
  - NDJSON streams (`application/x-ndjson`, ...) are accepted by the same source, one `message` event per line.

## RFC 5545 iCalendar

- **Specifications:** https://www.rfc-editor.org/rfc/rfc5545; https://www.rfc-editor.org/rfc/rfc6868 (parameter value encoding); https://www.rfc-editor.org/rfc/rfc7986 (`NAME`, `DESCRIPTION`, `URL`, `SOURCE` on the calendar)
- **Purpose:** the `ical` source (`src/formats/ical.ts`), for `.ics` downloads and calendar subscription feeds.
- **Implementation:** an in-house lexer of about 150 lines: line unfolding (CRLF, LF, or CR followed by a space or tab, done on bytes before decoding so a fold inside a UTF-8 sequence is harmless), content lines with case-insensitive names, quoted and multi-valued parameters, RFC 6868 `^` escapes, TEXT unescaping, comma-separated multi-values, and tolerant component nesting. `VEVENT`, `VTODO`, and `VJOURNAL` are normalized to JSON. `DATE` values become `YYYY-MM-DD`; UTC date-times and date-times whose `TZID` is an IANA name become RFC 3339 UTC strings, converted with `Intl.DateTimeFormat` (available in every supported runtime, including edge workers), following §3.3.5 for nonexistent and ambiguous local times. `DURATION` adds calendar days and exact hours/minutes/seconds (§3.3.6).
- **Deviations and limitations:**
  - **No recurrence expansion:** `RRULE` is returned as a raw string, `RDATE`/`EXDATE` as lists, and overridden instances (`RECURRENCE-ID`) as separate entries.
  - **No `VTIMEZONE` evaluation:** a `TZID` is resolved by name only. Windows zone names (`Eastern Standard Time`) and custom ids stay local times without an offset, with `timezone` set so callers can resolve them.
  - `X-WR-CALNAME`, `X-WR-CALDESC`, and `X-WR-TIMEZONE` (Apple and Google extensions) are read; `X-WR-TIMEZONE` is reported but not applied to floating times.
  - `VALARM`, `VFREEBUSY`, `VAVAILABILITY`, `ATTACH`, `X-` properties, and binary values are not returned. It is not a validating parser: malformed lines are skipped and unbalanced `END` lines are tolerated.
- **Alternatives considered:** `ical.js` (Mozilla; complete, including recurrence and `VTIMEZONE`, but about 230 KB unpacked and more than this source needs) and `node-ical` (Node-only, depends on `moment-timezone` and `rrule`). Recurrence expansion is better done by the caller, with `rrule` or `ical.js`, on the raw strings returned here.

## JSONP

- **Specification:** none (a de facto convention).
- **Purpose:** `format: "jsonp"`, which unwraps `callback(...)`, including the `/**/` prefix. It is auto-detected for JavaScript responses. The callback is never executed.

## RFC 9110 HTTP Semantics

- **Specification:** https://www.rfc-editor.org/rfc/rfc9110
- **Purpose:**
  - status handling: 2xx success, plus `acceptStatus`;
  - retryable statuses (408, 425, 429, 500, 502, 503, 504);
  - `Retry-After` in both delta-seconds and HTTP-date forms, capped at `maxDelay`;
  - content negotiation through default `Accept` headers per source type.
- **Deviations:** `Retry-After` is honoured only while retries remain.

## RFC 8288 Web Linking

- **Specification:** https://www.rfc-editor.org/rfc/rfc8288 (and RFC 8187 for `title*`)
- **Purpose:** the `Link` response header carries typed links: `rel="next"` pagination in GitHub-style APIs, WordPress's REST API root (`rel="https://api.w.org/"`) and per-resource alternates, `describedby`, and so on. HTML `<link>` elements are the same model.
- **Implementation:** `src/http/link-header.ts`, also exported as `parseLinkHeader()`, follows the parsing algorithm in the RFC's Appendix B: several links per header (and several combined headers), token or quoted-string parameters with backslash escapes (commas and semicolons inside quotes are data), case-insensitive parameter names with the first occurrence winning, `rel` split into several relation types (lowercased), `title*` decoded (UTF-8 and ISO-8859-1), and targets and `anchor` resolved against the response URL. `from: "response"` and `$response` expose the result as `links: [{ href, rel, type?, title?, hreflang?, media?, anchor? }]`, so `{ "type": "next", "next": { "from": "response", "jsonata": "links['next' in rel][0].href" } }` paginates on the header. `inspect()` merges header links with `<link>` elements to find [linked endpoints](./inspect.md#linked-endpoints).
- **Deviations and limitations:**
  - One link per target with all its relation types, rather than one link per relation type as in Appendix B; the `rel` array keeps the same information.
  - Links without `rel` are dropped (as in Appendix B), as are targets that do not resolve. Other target attributes (`rev`, extension parameters) are not kept; `anchor` is kept but not otherwise interpreted, except that `inspect()` ignores links whose context is another resource.
  - `links` is parsed from the raw header so that its URLs can be followed; `headers.link` in the same object has secret-looking query parameters redacted.
- **Why no dedicated pagination type:** a `next` extractor reading `from: "response"` already expresses it, and keeps one pagination model for body links and header links.

## ISO 8601 / RFC 3339, XPath F&O picture strings

- **Specifications:** https://www.rfc-editor.org/rfc/rfc3339; https://www.w3.org/TR/xpath-functions-31/#rules-for-datetime-formatting
- **Purpose:** the `date` transform always **outputs** RFC 3339 / ISO 8601 UTC strings. Input is parsed with `Date.parse` (ISO 8601 and RFC 2822 forms), from epoch numbers, or with an explicit picture string (`[D01]/[M01]/[Y0001]`) through JSONata `$toMillis`, which implements XPath F&O 3.1 picture strings.
- **Limitations:** there is no time-zone database or locale month names beyond what JSONata pictures support (the `ical` source is the exception: it resolves IANA `TZID`s with the runtime's `Intl` data). Timestamps without a zone or offset are interpreted as UTC (a deliberate choice for host-independent results; ECMAScript treats offset-less ISO date-times as local time). `new Date(y, m, ...)` in page scripts is likewise evaluated in UTC.

## ECMAScript grammar (ESTree)

- **Specification:** https://tc39.es/ecma262/; https://github.com/estree/estree
- **Purpose:** reading framework state from `<script>` tags **without executing it**.
- **Implementation:** [acorn](https://github.com/acornjs/acorn) 8 parses scripts (or single expressions with `parseExpressionAt`). `src/embedded/js-literal.ts` converts only literal-shaped syntax; see [definitions.md](./definitions.md#embedded-data) for the accepted forms.
- **Rationale:**
  - `eval` and `new Function` are unsafe.
  - JSON5 and jsonrepair mis-handle minified literals; jsonrepair turns `!0` into `"!0"`.
  - Brace matching is brittle.
- **Calls:** the `call` embedded kind reads the arguments of call expressions from the same parse as assignments (one acorn parse per script). Only the callee's static dotted name is matched and only the arguments are converted; the call itself is never performed, so `Object.assign(target, {...})` gives the source literal, not the merged object.
- **Limitations:** values computed at runtime (function calls, non-literal identifiers) are unavailable and dropped.

## React Flight (React Server Components wire format)

- **Specification:** none. The format is defined by React's implementation (`react-server-dom-*`) and changes between React versions.
- **Purpose:** the `rsc` source and the `rsc` representation.
- **Implementation:**
  - Row parsing uses `@rsc-parser/react-client` 1.1.2, a port of React's Flight client (adopted from scrape-ts).
  - Next.js inline payloads are extracted from `self.__next_f.push([1, "..."])` text rows and `[3, "<base64>"]` binary rows.
  - `src/rsc/flight.ts` normalizes references, client modules, symbols, text rows, and errors into plain data.
- **Supported:**
  - Model, text, module (client reference), hint, and error rows.
  - References `$<id>`, `$L<id>`, `$@<id>`, `$D` dates, `$S` symbols, `$n` BigInts, and `$undefined` / `$Infinity` / `$NaN`, as handled by the row parser.
  - Next.js 13–15 inline payloads, split across any number of scripts.
  - Standalone `text/x-component` responses.
- **Limitations:**
  - Streaming (`$R`/`$r` readable streams, async iterables) is represented as decoded chunks only.
  - Server references and temporary references are opaque.
  - Future React wire changes may need parser updates.
- **Alternatives considered:** `react-server-dom-webpack/client`, which needs a webpack runtime and module loading, and executes client references.

## Framework hydration formats (de facto)

- **devalue `unflatten`** (Nuxt 3 `__NUXT_DATA__` and `_payload.json`, SvelteKit `__data.json`): https://github.com/sveltejs/devalue. Implemented in-house for devalue 4–5 payloads, with custom reducer tags unwrapped. The `devalue` package was not added: the version-specific formats make a small, pinned decoder safer. Used by the `nuxt` embedded kind and by the `json` source's `devalue` format.
- **SvelteKit data endpoint** (`__data.json`, SvelteKit 1.x–2.x): a JSON envelope `{ type: "data", nodes: [{ type: "data", data, uses, slash? } | { type: "skip" } | { type: "error", error, status } | null] }` whose node `data` is devalue, or `{ type: "redirect", location }`. When `load` returns promises the response is `text/sveltekit-data`: the envelope line is followed by `{ type: "chunk", id, data | error }` lines, and SvelteKit's custom `Promise` reducer encodes each promise as `["Promise", <id>]`. The decoder supplies a `Promise` reviver that decodes the matching chunk (nested promises included), so the complete body resolves synchronously. Custom `transport` hook types are unwrapped like other unknown reducers. Redirects and node errors are reported as parse failures rather than followed or skipped, as SvelteKit's client throws on them. This is SvelteKit's internal client–server format (read from its source), not a public, versioned protocol.
- **turbo-stream v2** (React Router 7 / Remix single fetch): https://github.com/jacob-ebey/turbo-stream. Decoder adopted from scrape-ts.
- **Remix deferred** (`text/remix-deferred`). A compact decoder, reimplemented from the Remix format that scrape-ts vendored.
- **Astro island props.** Decoder for Astro's `[type, value]` prop serialization.
- **SvelteKit** start scripts: `const data = [...]` / `kit.start(...)` / `start({ hydrate })`, written with devalue's `uneval` (JavaScript, not JSON). They are read with the acorn literal converter, including `new Date(...)` and literal IIFEs; `data-sveltekit-fetched` scripts are JSON.
- **Qwik** `qwik/json` (returned raw), **Angular TransferState** (`ng-state` JSON, plus the legacy `&q;` escaping), **Gatsby** `window.pagePath` → `page-data.json` path convention, and **Shopify** `ShopifyAnalytics.meta` assignments and `ProductJson-*` scripts.

## Server-rendered UI formats (de facto)

None of these has a specification beyond its framework's implementation and documentation, so each is pinned to the versions below and tested with hand-written fixtures modelled on their output.

- **Laravel Livewire 3 snapshots** (`wire:snapshot`, `wire:effects`, `wire:id`): https://livewire.laravel.com/docs/synthesizers and `src/Mechanisms/HandleComponents` in livewire/livewire 3.x. The snapshot is `{ data, memo, checksum }`; non-scalar properties are dehydrated to `[value, { s: key, ...meta }]` tuples by synthesizers (`arr`, `clctn`, `std`, `cbn`, `enm`, `str`, `mdl`, `elcln`, `form`, `wrbl`, `fil`, ...). `src/embedded/livewire.ts` unwraps every tuple generically, so new synthesizers decode to their value; models and Eloquent collections (dehydrated to `null` plus `class`/`key`/`keys`) become their identity.
- **Laravel Livewire 2** `wire:initial-data`: `{ fingerprint, effects, serverMemo: { data, dataMeta, checksum, ... } }`, with plain JSON `data`.
- **Hotwire Turbo Streams** (Turbo 7–8): https://turbo.hotwired.dev/reference/streams. `text/vnd.turbo-stream.html` responses of `<turbo-stream action target|targets><template>…</template></turbo-stream>`, with the actions `append`, `prepend`, `replace`, `update`, `remove`, `before`, `after`, `refresh` (Turbo 8, with `request-id`), the `method="morph"` attribute, and custom actions. Parsed as HTML; nothing is applied to a DOM.
- **Hotwire Turbo Frames**: https://turbo.hotwired.dev/reference/frames. `<turbo-frame id src loading>`; frame requests carry a `Turbo-Frame: <id>` header, which turbo-rails uses to render only the frame.
- **Phoenix LiveView** (0.18 – 1.x): https://hexdocs.pm/phoenix_live_view. Detected by `data-phx-main` / `data-phx-session` (views), `data-phx-parent-id`, `data-phx-sticky`, `data-phx-component` (LiveComponents), and `phx-update="stream"` (streams). `data-phx-session` / `data-phx-static` are signed `Phoenix.Token`s carrying Erlang terms for the server and are deliberately not decoded; updates are diffs over the LiveView channel protocol (WebSocket or long polling), which is not implemented.
- **Stimulus values** (Stimulus 2–3): https://stimulus.hotwired.dev/reference/values. `data-<controller>-<name>-value` attributes; `Array`/`Object` values are JSON. Read with `attr` and the existing transforms; there is no dedicated support.

## TanStack Query dehydrated state (de facto)

- **Specification:** none. The format is whatever `dehydrate(queryClient)` returns, documented by its TypeScript types (`DehydratedState`) and the SSR guides at https://tanstack.com/query/latest/docs/framework/react/guides/ssr and https://tanstack.com/query/latest/docs/framework/react/guides/advanced-ssr.
- **Purpose:** reading the query cache that React Query (and Vue, Svelte, and Solid Query) apps prefetch on the server and serialize into the page: Next.js `pageProps.dehydratedState`, `<HydrationBoundary state>` props in RSC payloads, tRPC `trpcState`, Remix / React Router loader data, Nuxt payloads, and custom globals.
- **Versions:**
  - **v4** (`@tanstack/react-query` 4.x): `{ mutations, queries: [{ queryKey, queryHash, state }] }`, where `state` is the query state (`data`, `dataUpdatedAt`, `error`, `errorUpdatedAt`, `status: "loading" | "success" | "error"`, `fetchStatus`, ...). By default only successful queries are dehydrated.
  - **v5**: the same shape with `status: "pending" | "success" | "error"`, plus, in later 5.x releases, `dehydratedAt` and (when `shouldDehydrateQuery` includes pending queries) a `promise` that streams the result. `serializeData` transforms data (and the promise's result) on the way out.
  - **tRPC** (v10–v11): query keys are `[path[], { input?, type }]`. `createServerSideHelpers().dehydrate()` serializes the whole state with the configured transformer, usually [superjson](https://github.com/flightcontrolhq/superjson): `{ json, meta: { values, referentialEqualities?, v? } }`; v11 recommends `serializeData: superjson.serialize`, which wraps each query's data instead.
- **Implementation:** the `dehydratedQueries` transform (`src/formats/tanstack-query.ts`) lists the queries as `{ key, hash, status, data, error, updatedAt }`, reporting v4's `loading` as `pending` so one filter works across versions. A missing `queryHash` is computed like TanStack Query's `hashKey` (JSON with sorted object keys). A promise resolved inside an RSC payload becomes the query's data (or error). `inspect()` searches embedded payloads, JSON documents, and RSC props (breadth-first, eight levels, 5,000 nodes) for a `queries` array of `{ queryKey, state }` objects and proposes the transform, once per payload.
- **Deviations and limitations:**
  - superjson is unwrapped, not deserialized: `meta` is ignored, so values keep their JSON form (dates are ISO strings, which is what ScrapeLoom outputs anyway; `Set`/`Map` are arrays; `BigInt` is a string), and referential equalities are not restored. A value is taken for a superjson wrapper only when its keys are exactly `json`, or `json` and an object `meta`.
  - Other `serializeData` transformers (devalue strings, custom encodings) are passed through unchanged.
  - Mutations, `fetchStatus`, `isInvalidated`, and failure counts are not part of the output; read the raw state for them. Infinite queries keep their `{ pages, pageParams }` data.
  - React Query v3 (the `react-query` package) has the same shape and is read too, but it is not tested; its `idle` status is passed through as is.
- **Why a transform:** the state appears inside many containers that ScrapeLoom already reads (embedded payloads, RSC props, JSON), so a value-level transform composes with all of them, like `jsonApi`. JSONata over the raw state works, but query keys are arrays and hashes are JSON strings, and superjson wrapping varies per app. A list (not an object keyed by hash) keeps the cache order and makes `$[key[0] = 'product']` filters natural.

---

## WHATWG URLPattern

- **Specification:** https://urlpattern.spec.whatwg.org
- **Purpose:** `urlPattern` declares which page URLs a definition handles. `run(definition, { url })` turns the matching pattern's named groups into inputs, and `matchDefinitionUrl()` / `findDefinitions()` route a URL to a definition.
- **Implementation:** the runtime's global `URLPattern` when present (browsers, Deno, Node.js ≥ 23.8), otherwise [`urlpattern-polyfill`](https://www.npmjs.com/package/urlpattern-polyfill), with no global side effects. Patterns are constructor strings (`https://github.com/:owner/:repo{/*}?`). Groups are percent-decoded; unnamed wildcard groups are ignored. In constructor strings, escape `/` inside regex groups (`:name(@[^\/]+\/[^\/]+)`).
- **Related:** without `urlPattern`, `src/inputs/url.ts` matches the RFC 6570 source template in reverse for simple expressions. RFC 6570 is not reversible in general, so explode and prefix modifiers are rejected.

## JSON:API

- **Specification:** https://jsonapi.org/format/1.1/ (and 1.0)
- **Purpose:** reading JSON:API responses, whose compound documents keep related resources in a top-level `included` array that relationships point into by `type` and `id`.
- **Implementation:** the `jsonApi` transform (`src/formats/jsonapi.ts`). Primary data becomes `{ id, type, ...attributes }`, and each relationship's resource linkage is replaced by the included (or primary) resource it identifies, recursively; resources not in the document stay `{ id, type }` identifiers. v1.1 local identifiers (`lid`) are matched too. Pagination uses the spec's `links.next`, which may be a string or a v1.1 link object (see [link objects](./definitions.md#link-objects)). The default `Accept` of `json` sources (`application/json, application/*+json;q=0.9, */*;q=0.8`) never names the JSON:API media type with parameters, which the spec answers with `406`; the curated `jsonapi-collection` definition sends `Accept: application/vnd.api+json`.
- **Deviations and limitations:**
  - Output is a tree, not a graph: a resource nested inside itself stays an identifier, and at most 10,000 resources are built per document (`LIMIT_REACHED` beyond that).
  - Relationship-level `links` and `meta`, and resource identifier `meta`, are dropped when the linkage is resolved; read the raw document for them. Relationships without `data` are left out.
  - Extensions and profiles (v1.1 `ext`/`profile` media type parameters, Atomic operations) are not interpreted.
- **Alternatives considered:** JSONata over the raw document. It works for one level (`included[type = $r.type and id = $r.id]`), but nested includes, to-many linkage, and JSONata's singleton-sequence quirk make it error-prone. Libraries such as `jsona`, `kitsu-core`, and `json-api-normalizer` produce JavaScript object graphs with shared references, which are not JSON-serializable output.

## ActivityStreams 2.0 collections (ActivityPub)

- **Specifications:** https://www.w3.org/TR/activitystreams-core/; https://www.w3.org/TR/activitystreams-vocabulary/; https://www.w3.org/TR/activitypub/
- **Purpose:** reading fediverse data (Mastodon, Pleroma, Misskey, Pixelfed, ...): actors, outboxes, followers, featured posts.
- **Implementation:** no dedicated source or pagination type. A `json` source reads `application/activity+json` and `application/ld+json; profile="https://www.w3.org/ns/activitystreams"` responses. `follow` and `next` pagination accept the forms AS2 links take: URL strings, `Link` objects (`href`), and embedded objects with an absolute `id`, so `Collection` → `first` → `next` traversal is two `follow`s and `next` pagination ([example 38](./examples.md#38-activitypub-and-activitystreams-collections)). `inspect()` recognises AS2 collections and pages by `@context` or content type, and finds a page's ActivityPub representation from its `<link rel="alternate" type="application/activity+json">` (or the `ld+json` ActivityStreams profile); with `fetchEndpoints` it requests it with `Accept: application/activity+json` and proposes the actor, object, or collection. The curated `activitypub-outbox` definition handles ordered and unordered collections, inline items, and embedded first pages.
- **Deviations and limitations:**
  - No JSON-LD processing (see below): terms are matched as compacted by the common `https://www.w3.org/ns/activitystreams` context, which is how ActivityPub servers publish them.
  - HTTP Signatures are not implemented: servers in "authorized fetch" / secure mode reject unsigned requests. Sign requests in an injected `fetch`.
  - Natural-language maps (`contentMap`) and the vocabulary are not interpreted.
- **Why no dedicated pagination type:** a `collection` pagination type would only save one `follow`, and would have to encode the `first`/`next`/`items`/`orderedItems` variants in the format. Accepting link objects removes the real friction and also serves JSON:API, HAL, and Hydra.

## llms.txt

- **Specification:** https://llmstxt.org (a proposal, not a formal standard)
- **Purpose:** reading the Markdown index many documentation sites publish for language models.
- **Implementation:** the `llmsTxt` transform (`src/formats/llms-txt.ts`), usually on a `text` source: the H1 title, the blockquote summary, the details before the first H2, and each H2 section's list of `[title](url): notes` links, with relative URLs resolved. The "Optional" section is flagged. `inspect()` proposes it for `llms.txt` URLs and llms.txt-shaped Markdown.
- **Deviations:** it is not a full Markdown parser. List items must be single-line `-`/`*`/`+` items with a link first; other content in sections is ignored. Notes may follow `:` (the spec's form) or a dash. `llms-full.txt` and `.md` page variants are plain Markdown; read them with a `text` source.
- **Why a transform, not a source type:** the result is a pure function of the text, so it also works on llms.txt content from other places (a `follow`, a named source), and it adds one keyword instead of a source type with its own request and `follow` variants.

## W3C Web App Manifest

- **Specification:** https://www.w3.org/TR/appmanifest/
- **Purpose:** reading an installable site's identity: name, icons, start URL, display mode, shortcuts.
- **Implementation:** no format addition. The manifest is linked with `<link rel="manifest">`, which an `html` source and `follow` read; it is JSON (`application/manifest+json`), and its URLs are relative to the manifest, which is the followed document, so the `url` transform and `$resolveUrl()` resolve them correctly. The curated `web-app-manifest` definition applies the spec's processing steps for `start_url` (a URL on another origin than the page falls back to the page URL), `id` (resolved against the start URL's origin, without its fragment), `scope` (defaults to the start URL's directory), `display` (defaults to `browser`), `dir`, and icon `purpose`. `inspect()` recognises manifests by content type or shape, and lists the `<link rel="manifest">` of HTML pages (fetched and proposed with `fetchEndpoints`).
- **Deviations:** the curated definition does not validate colors or image sizes, does not check that shortcut URLs are within scope, and keeps unknown `orientation` values.

## oEmbed

- **Specification:** https://oembed.com (oEmbed 1.0)
- **Purpose:** title, author, provider, thumbnail, and embed HTML for media pages (videos, posts, slides), from a provider endpoint the page advertises.
- **Implementation:** no format addition: the JSON response is read with a `json` source. Discovery uses the spec's `<link rel="alternate" type="application/json+oembed">` (also accepted from a `Link` header); the curated `oembed` definition follows it from the page and renames the fields to camelCase, with `width`/`height` as integers (some providers send strings). `inspect()` lists the discovery links and, with `fetchEndpoints`, proposes the same fields on the advertised endpoint.
- **Deviations:** `text/xml+oembed` endpoints are listed but not fetched or proposed; the JSON endpoint carries the same data. `maxwidth`/`maxheight` are not added; put them in the endpoint URL.

## Considered, not adopted

### XPath 2.0 / 3.1

- **Specification:** https://www.w3.org/TR/xpath-31/
- **Reason:** XPath 1.0 is adopted (see above). XPath 3.1 engines (fontoxpath, Saxon-JS) are much larger. Their extra features (sequences, regular expressions, maps) overlap with JSONata, which ScrapeLoom already uses for transformation. XPath 3.1 picture strings _are_ used for date parsing through JSONata.

### JSONPath (RFC 9535)

- **Specification:** https://www.rfc-editor.org/rfc/rfc9535
- **Reason:** JSONata is strictly more expressive (it adds transformation and construction), and JSON Pointer covers simple paths with zero dependencies. Offering both would split the ecosystem of definitions.
- **Future:** a `jsonpath` extractor kind can be added without breaking changes.

### JMESPath

- **Specification:** https://jmespath.org/specification.html
- **Reason:** less expressive than JSONata (no regex or defaults; string concatenation only through community extensions). The original JavaScript package is unmaintained, and the community fork is MPL-2.0.

### RDFa 1.1 Core (beyond Lite)

- **Specification:** https://www.w3.org/TR/rdfa-core/
- **Reason:** RDFa Lite covers what pages use in practice (schema.org, Open Graph). Full RDFa Core processing (triples, `rel`/`rev` chaining, lists) needs an RDF stack (rdfa-streaming-parser and its dependencies), for little gain over JSON-LD.

### JSON-LD Processing Algorithms (expansion, compaction, framing)

- **Specification:** https://www.w3.org/TR/json-ld11-api/
- **Reason:** remote `@context` loading adds latency and SSRF risk. Raw node matching covers the scraping use case.

### JSON5

- **Specification:** https://spec.json5.org
- **Reason:** superseded for ScrapeLoom's purposes by the acorn literal converter, which accepts JSON5's syntax plus `undefined`, `!0`, `JSON.parse(...)`, and literal IIFEs.

### RFC 9309 robots.txt (allow/disallow)

- **Specification:** https://www.rfc-editor.org/rfc/rfc9309
- **Reason:** policy is a host-level concern; definitions describe extraction. Respecting robots.txt and site terms is the operator's responsibility. (The `sitemap` source reads robots.txt's `Sitemap:` lines, which are discovery, not policy.)
- **Future:** a likely feature for the CLI or the hosted platform.

### RFC 9111 HTTP Caching

- **Specification:** https://www.rfc-editor.org/rfc/rfc9111
- **Reason:** caching belongs to the injected `fetch` (or a host). Within a run, identical GET requests are de-duplicated, but nothing persists across runs.

### Hydra Core Vocabulary

- **Specification:** https://www.hydra-cg.com/spec/latest/core/ (W3C Community Group draft)
- **Reason:** Hydra collections need nothing format-specific: members are at `/hydra:member` (or `/member` in API Platform 4's unprefixed output), and paging is `next` pagination on `/hydra:view/hydra:next`, whose relative IRIs are resolved like any link ([example 39](./examples.md#39-hydra-collections-api-platform)). Interpreting Hydra's API documentation (`hydra:ApiDocumentation`, operations, IRI templates) would need JSON-LD processing. `inspect()` recognises Hydra collections and proposes that pattern.

### HAL

- **Specification:** https://datatracker.ietf.org/doc/html/draft-kelly-json-hal (an expired Internet-Draft)
- **Reason:** HAL needs no dedicated support either: `_links.next` is a `{ "href" }` link object, which `next` pagination and `follow` accept, and embedded resources are read with `{ "path": "/_embedded/<rel>" }`. URI-templated links (`"templated": true`) are not expanded.
