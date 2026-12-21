# Architecture

## Brand and packages

**ScrapeLoom** is the project brand. It may eventually cover a hosted scraping platform, an SDK, a CLI, and browser integration. Two packages exist today:

- **`@scrapeloom/core`**: a self-contained declarative scraping engine that runs anywhere `fetch` exists. It needs no hosted service, no account, and no network access beyond the requests your definitions make. It has three entry points: `@scrapeloom/core` (engine, `inspect()`, helpers), `@scrapeloom/core/testing` (snapshot tests and fixtures, the only code that may touch `node:fs`, and only lazily), and `@scrapeloom/core/yaml` (`parseDefinition()` for definitions written in YAML or JSON text, the only code that imports the optional `yaml` peer dependency).
- **`@scrapeloom/definitions`**: curated definitions as JSON data, plus type-level output types. It has no runtime dependency on core (`@scrapeloom/core` is a peer dependency used for types), so the package is just data and tiny helpers.

## Monorepo

```text
scrapeloom/
├── packages/
│   ├── core/                 @scrapeloom/core
│   │   ├── src/              implementation (see module map below)
│   │   ├── tests/            vitest suites + fixtures (fixture HTTP only, no live sites)
│   │   ├── schema/           generated JSON Schema for definitions
│   │   └── scripts/          schema generation, package verification
│   └── definitions/          @scrapeloom/definitions
│       ├── definitions/      one JSON file per curated definition (published as is)
│       ├── src/              typed exports, output types, catalog
│       ├── tests/            fixture files (core testing format) + tests (exact examples)
│       └── scripts/          update-examples, package verification
├── apps/website/             the scaffold's Vite app (unchanged)
├── docs/                     standards, research, architecture, definitions, examples
├── pnpm-workspace.yaml       workspaces + dependency catalog
└── vite.config.ts            Vite+ fmt / lint / staged / run configuration
```

- **Toolchain:** Vite+ (`vp`). `vp check` covers formatting (oxfmt), linting (oxlint, type-aware), and type checking. `vp test` runs Vitest, and `vp pack` runs tsdown with tsgo declarations. Package management is pnpm, with a dependency **catalog** (`catalogMode: prefer`), and pnpm rewrites `catalog:` specifiers at publish time.
- **Starter package:** the scaffold's placeholder `packages/utils` ("Hello Vite+") was repurposed as `packages/core`. No placeholder packages were created.
- **Future packages:** `@scrapeloom/cli` and `@scrapeloom/browser` would sit alongside them in `packages/`, depend on `@scrapeloom/core` through `workspace:` dependencies, and consume only its public exports. Testing utilities ship inside core (`@scrapeloom/core/testing`), because they need engine internals (redaction rules, the run report) and are small.
- **Definitions package tests** resolve `@scrapeloom/core` to core's **sources** (a Vite alias and tsconfig `paths`), so `vp run -r test` never depends on a stale core build. Its published `dist` imports nothing from core at runtime.
- **Imports:** core has no monorepo path aliases. Its source imports use relative `.ts` paths that tsdown bundles, and consumers import only `@scrapeloom/core` or `@scrapeloom/core/schema.json`.

## Public API

```ts
run(definition, options?)            // → Promise<data>
runWithReport(definition, options?)  // → Promise<{ data, diagnostics, requests, fields, trace?, durationMs }>
inspect(url | { content, url? }, options?) // → Promise<InspectReport> (one request, plus route-data and linked endpoints with fetchEndpoints; verified suggestions)
defineScraper(definition)            // identity, for autocomplete with literal types
validateDefinition(definition)       // → DefinitionIssue[]
definitionFormatVersion(definition)  // → number | undefined (from the versioned "$schema" URL)
DEFINITION_FORMAT_VERSION, DEFINITION_SCHEMA_URL
checkScraper(definition, options?)   // → Promise<ScraperCheckResult> (live health check; JSON; never throws for scrape failures)
checkScrapers(definitions, options?) // → Promise<ScraperCheckResult[]> (bounded concurrency)
// @scrapeloom/core/testing
testScraper(definition, options?), assertScraper(...), compareWithExample(...), formatDifferences(...)
recordFetch(fetch?), replayFetch(fixtures), saveFixtures(path, fixtures), loadFixtures(path)
// @scrapeloom/core/yaml (optional peer dependency: yaml)
parseDefinition(text, { format? })   // → ScraperDefinition (validated; issues carry line/column)
// pure helpers (no network)
discoverEmbeddedData(html), extractPageMetadata(html, url), parseFlight(content)
parseUriTemplate(template), expandUriTemplate(template, vars), detectBotProtection(response)
// errors
ScraperError, ScraperDefinitionError, ScraperInputError, ScraperTemplateError, ScraperFetchError,
ScraperSourceError, ScraperExtractionError, ScraperOutputValidationError, isScraperError
```

`RunOptions = { inputs?, url?, schema?, validateOutput?, fetchOptions?, fetch?, trace? }` (`trace` is used by `runWithReport()`; `validateOutput: false` skips the definition's `output` schema). Typing uses overloads:

```ts
function run<TSchema extends StandardSchemaV1>(def, options: { schema: TSchema; … }): Promise<InferOutput<TSchema>>;
function run<T = unknown>(def, options?: { schema?: undefined; … }): Promise<T>;
```

- `run(def)` returns `unknown`.
- `run<Product>(def)` returns `Product`, unvalidated. An explicit type argument that doesn't satisfy `StandardSchemaV1` makes TypeScript skip the first overload.
- `run(def, { schema })` returns the schema's output type, including transforms.

These cases are asserted with `expectTypeOf` in the tests, and again in a fresh consumer project by `scripts/verify-package.mjs`.

`fetch` is an addition to the specified options. It is the injection point for proxies, custom dispatchers, caches, test fixtures, and future browser adapters.

## Execution pipeline

```text
definition ──► compile (validate + cache per object) ──► ScraperDefinitionError
inputs ──────► JSON Schema (defaults, then validate) ──► ScraperInputError
                 │
source.variables (extractors over inputs)
                 │
withSourcePages ─┬─► RFC 6570 expansion ──────────────► ScraperTemplateError
                 ├─► request (headers/body via JSONata)
                 ├─► performRequest: limits, delay, timeout, retries,
                 │     status policy, bot detection ────► ScraperFetchError
                 ├─► (event streams read incrementally until a stop condition;
                 │     gzip bodies inflated)
                 ├─► parseDocument by type: json formats, graphql, HTML (parse5),
                 │     XML, feed, sitemap (+ child sitemaps), csv, sse, ical,
                 │     text, embedded discovery, RSC decode ► ScraperSourceError
                 ├─► evaluate(extract, doc.root) per page ─► ScraperExtractionError
                 └─► pagination: next / increment / cursor, combine
                 │
materialize (HTML nodes → text; undefined → null in arrays)
                 │
definition output JSON Schema (optional) ────────────► ScraperOutputValidationError (origin "definition")
                 │
Standard Schema options.schema (optional) ───────────► ScraperOutputValidationError (origin "runtime")
                 │
data (+ diagnostics, requests, field coverage, trace)
```

`run()` itself is about 60 lines. Every stage lives in its own module.

## Module map (`packages/core/src`)

| Module                      | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run.ts`                    | Public `run` / `runWithReport` / `defineScraper`. Builds the run state (with a field collector for reports) and drives the root source.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `inspect/`                  | `index.ts` (`inspect()`: fetch once, detect the format, analyse, propose, and **verify** suggestions by running them against a replay of the response), `lists.ts` (repeated-structure, table, and pagination detection), `selectors.ts` (stable CSS selector generation), `summarize.ts` (JSON array discovery, example trimming), `frameworks.ts` (Livewire, Phoenix LiveView, and Hotwire Turbo detection), `hypermedia.ts` (JSON:API, ActivityStreams, Hydra, Web App Manifest, and llms.txt detection), `route-data.ts` (Next.js, Nuxt, SvelteKit, React Router, Remix, and Gatsby data endpoint discovery), `linked.ts` (oEmbed, WordPress REST API, ActivityPub, manifest, and JSON alternate endpoints from `<link>` elements and `Link` headers).                                                                    |
| `check/`                    | `compare.ts` (shape/subset/exact comparison with the `example`, pure, shared by both entry points), `index.ts` (`checkScraper()` / `checkScrapers()`: run with the example inputs, compare, and map the outcome or error code to a status; JSON-serializable, redacted results).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `testing/`                  | The `@scrapeloom/core/testing` entry: `fixtures.ts` (record/replay with redaction, body hashing, file I/O through lazy `node:fs` imports), `index.ts` (`testScraper`, `assertScraper`, re-exporting the comparison from `check/compare.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `yaml/`                     | The `@scrapeloom/core/yaml` entry: `parseDefinition()` parses JSON or YAML (YAML 1.2 core schema, merge keys, no custom tags), expands aliases into copies, validates, and maps issue JSON Pointers to lines and columns.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `types/`                    | Definition types (`definition.ts`), JSON and JSON Schema types, options and report types. These are the single source of truth for the generated JSON Schema.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `definition/`               | `compile.ts`: structural and semantic validation (`validateDefinition`), limit resolution, `$ref` resolution, a compile cache. `format.ts`: the definition format version and its `$schema` URL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `inputs/validate.ts`        | Input validation (JSON Schema 2020-12) and default application.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `inputs/url.ts`             | `run({ url })`: URL → inputs through `urlPattern` (URLPattern), a `url` input, or reverse RFC 6570 matching; schema-typed coercion; `matchDefinitionUrl` / `inputsFromUrl`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `templates/uri-template.ts` | RFC 6570 parser and expander.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `http/`                     | `fetch.ts` (merge policy, timeouts, retries, `Retry-After`, status policy, request log, incremental body reads with a stop watcher for event streams), `charset.ts` (encoding detection), `redact.ts` (secret masking), `link-header.ts` (RFC 8288 `Link` header parsing), `bot-protection.ts` (from scrape-ts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `engine/`                   | `state.ts` (per-run state and diagnostics), `sources.ts` (request preparation and the definition-wide `request` merge, GraphQL payloads, response sharing, per-type parsing, sitemap recursion, JSON wire formats, pagination), `document.ts` (the document model and lazily cached representations: JSON-LD, metadata, microformats, RDFa, RSC, article), `report.ts` (field coverage and trace recording).                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `extract/`                  | `evaluate.ts` (the extractor interpreter: kinds, modifiers, `follow`, named sources, `from`), `css.ts` (including the grid-based table parser), `xpath.ts` (XPath 1.0 over domhandler via cached DOM views), `jsonata.ts`, `transforms.ts`, `numbers.ts`, `json-pointer.ts`, `select.ts` (candidate and RSC selection), `urls.ts` (resolution, and link objects for `next`/`follow`), `context.ts` (`HtmlNode`, the definition of "missing", truthiness), `scope.ts`.                                                                                                                                                                                                                                                                                                                                                         |
| `html/`                     | `load.ts`: HTML documents and fragments via parse5 + `cheerio/slim` (with `<template>` content inlined into the tree so CSS and XPath reach it, e.g. Turbo Stream templates), and XML via htmlparser2's XML mode.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `embedded/`                 | `discover.ts` (every embedded kind), `livewire.ts` (Livewire `wire:snapshot` / `wire:initial-data` components and synthesizer-tuple decoding), `js-literal.ts` (an acorn-based safe literal converter), `json-repair.ts` (tolerant JSON).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `formats/`                  | Wire-format decoders: turbo-stream (React Router's format, unrelated to Hotwire Turbo Streams, which are HTML), Remix deferred, devalue, Astro props, `feed.ts` (RSS/RDF/Atom/JSON Feed normalization), `sitemap.ts` (urlset, index, text, robots.txt), `csv.ts` (RFC 4180), `jsonapi.ts` (JSON:API compound documents → denormalized resources, for the `jsonApi` transform), `llms-txt.ts` (llms.txt → sections and links, for `llmsTxt`), `tanstack-query.ts` (TanStack Query dehydrated states → queries, for `dehydratedQueries`), `sse.ts` (WHATWG server-sent events and NDJSON streams: an incremental parser, stop conditions, and the stream watcher), `ical.ts` (RFC 5545 lexing, unfolding, and event/to-do/journal normalization with `Intl`-based `TZID` resolution), and `plain.ts` (rich values → JSON data). |
| `rsc/`                      | `next.ts` (inline `self.__next_f` extraction, including binary rows), `flight.ts` (decoding and normalization).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `metadata/`                 | Page metadata (meta tags, Open Graph, Twitter, Dublin Core, links), `open-graph.ts` (structured property grouping), WHATWG microdata, `rdfa.ts` (RDFa Lite), and `microformats.ts` (microformats2 via `microformats-parser`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `validation/`               | `json-schema.ts` (shared draft 2020-12 validator cache, issue mapping, and the structural schema check), `output.ts` (the definition's `output` schema), `standard-schema.ts` (`options.schema`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `errors/`                   | The error hierarchy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `utilities.ts`              | Pure exploration helpers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Key abstractions

- **Context.** Every extractor is evaluated against a context value. That value is either JSON data or an `HtmlNode` (a Cheerio element, the document root, or a fragment parsed from an HTML string). CSS needs an `HtmlNode` or a string; JSONata and JSON Pointer need JSON. Mixing them is an `INVALID_CONTEXT` error that says how to fix it. `HtmlNode`s never reach the output: they are materialized to collapsed text when placed into an object or array.
- **Document.** Each fetched response becomes a `SourceDocument`: URL, base URL, response info, text, optional parsed markup, and the root context. Other representations (JSON-LD, metadata, RSC, the embedded list, the article) are computed **lazily, once per document**. Combining HTML and embedded data therefore costs one parse and one request.
- **Scope.** The run state, the current document, `let` bindings, the extraction path (for diagnostics), the `follow` depth, and the page number.
- **One "missing" definition** (`isMissing`) drives defaults, fallbacks, pagination stops, and `missing` handling. This closes the inconsistencies found in every studied library.

### Extensibility

- **New source type:** add a member to the `SourceDefinition` union (an `*Options` interface plus `SourceBase` and the `FollowUrl` variant), implement a branch in `parseDocument`, add an `Accept` profile and the validator keys, and regenerate the schema. `graphql` shows request-side customization, `sitemap` shows a source that fetches more documents, and `sse` shows a source that reads its body incrementally (`PreparedRequest.stream`) and stops before the server closes it.
- **New extractor kind:** add the key to `ExtractorKindKey` and its interface, a branch in `evaluateBody`, and validation. Kinds are exclusive by construction (`Exclusive<K>`), so TypeScript rejects mixing them.
- **New transform or representation:** add it in one place (`transforms.ts` / `resolveFrom`), plus validation.
- **Vendor extensions:** `x-*` keys are accepted everywhere, so tools can annotate definitions without breaking validation.
- **Transport:** any `fetch`-compatible function. This is how proxies, caching, recording/replay, and browser rendering plug in without core depending on them.

## Dependencies

| Dependency                                   | Version                        | Why                                                                                                                                                                                       | Alternatives considered                                                                                  |
| -------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `cheerio` (`cheerio/slim` entry)             | ^1.2                           | jQuery-style traversal over css-select; the de facto standard. The `slim` entry avoids loading undici at runtime (about 76 KB vs 477 KB gzipped bundled).                                 | Raw domhandler/css-select (more code); linkedom/jsdom (heavier, and not needed).                         |
| `parse5` + `parse5-htmlparser2-tree-adapter` | ^7 (matching cheerio's majors) | WHATWG-compliant HTML tree construction, so selectors match browser DevTools.                                                                                                             | htmlparser2 alone (no implied `<tbody>` and other differences).                                          |
| `domhandler`                                 | ^5                             | Node types shared with cheerio, used in public declaration types.                                                                                                                         | —                                                                                                        |
| `jsonata`                                    | ^2.2                           | Standard expression language, async, sandboxed, with guard options.                                                                                                                       | JMESPath (weaker, unmaintained), JSONPath (query only).                                                  |
| `@cfworker/json-schema`                      | ^4.1                           | Draft 2020-12, no code generation (edge/CSP safe), zero dependencies, 6 KB gzipped.                                                                                                       | Ajv (code generation, CommonJS), @hyperjump (async, fetches remote schemas).                             |
| `acorn`                                      | ^8.19                          | A safe JavaScript parser for literal state (`window.X = …`, IIFEs). `parseExpressionAt` finds expression boundaries exactly.                                                              | json5 / jsonrepair (mis-parse minified literals), eval (unsafe).                                         |
| `xpath`                                      | ^0.0.36                        | XPath 1.0, pure JS, no dependencies, about 185 KB unpacked. Works on any DOM-shaped nodes, so it runs over the existing parse5 tree through thin views; there is no second parser or DOM. | fontoxpath (XPath 3.1, much larger), xmldom + xpath (a second, non-HTML-aware DOM), linkedom (no XPath). |
| `urlpattern-polyfill`                        | ^10.1                          | WHATWG URLPattern for runtimes without a global one (Node 22): 53 KB, no dependencies, no global patching (the `/urlpattern` entry).                                                      | Hand-written matching (not a standard), path-to-regexp (a different syntax).                             |
| `microformats-parser`                        | ^2.0                           | Spec-compliant mf2 parser (official test suite, classic backcompat) built on parse5 7, the same parser core uses.                                                                         | microformat-node (unmaintained), writing one (the parsing rules are intricate).                          |
| `@rsc-parser/react-client`                   | ^1.1                           | A port of React's Flight row parser (adopted from scrape-ts); 32 KB, no dependencies.                                                                                                     | `react-server-dom-webpack` (needs a bundler runtime, and loads client modules).                          |
| `@standard-schema/spec`                      | ^1.1                           | Types only; zero runtime cost.                                                                                                                                                            | —                                                                                                        |
| `@mozilla/readability`, `linkedom`           | optional peers                 | `from: "article"`, loaded lazily with dynamic `import()`. Clear `OPTIONAL_DEPENDENCY_MISSING` error when absent.                                                                          | jsdom (heavy, narrow engines), happy-dom.                                                                |
| `yaml`                                       | ^2.6, optional peer            | Only `@scrapeloom/core/yaml` imports it. YAML 1.2 core schema, merge keys, a line counter for issue positions, an alias-count limit, and no dependencies.                                 | js-yaml (YAML 1.1 types by default, such as timestamps that become `Date`; no node positions).           |

**Not used.**

- **metascraper:** 116 packages and 79 MB, including a native `re2` peer. Its rule ordering can be expressed as definitions instead.
- **open-graph-scraper and microdata-node:** both stale or fetch-coupled. They are replaced by in-house extractors of about 300 lines.
- **url-template:** fails the conformance suite.
- **devalue and turbo-stream packages:** their formats are pinned per major version, so small in-house decoders are safer.
- **ical.js, node-ical:** the `ical` source needs lexing and normalization only (about 600 lines in house, half of it types and comments). ical.js (about 230 KB unpacked) is mostly recurrence and `VTIMEZONE` logic that core does not use; node-ical is Node-only and pulls `moment-timezone` and `rrule`. Callers who need recurrence expansion can run either on the raw `rrule` strings.
- **eventsource-parser:** the WHATWG event stream algorithm is about 100 lines, and an in-house parser shares its stop conditions with the streaming reader.
- **JMESPath.**
- **jsonrepair:** the acorn literal path covers its cases without silently corrupting `!0`.

**Footprint.** The main bundle is about 270 KB of unminified ESM (about 78 KB gzipped, shared between the two entry points), plus about 60 KB of declarations. `@scrapeloom/core/testing` adds 12 KB and `@scrapeloom/core/yaml` about 8 KB (plus `yaml` itself, when installed). Installing pulls Cheerio's full dependency tree, including undici, which is never loaded at runtime.

## Error model

```text
ScraperError (code, scraper, url?, path?, cause?)
├── ScraperDefinitionError     INVALID_DEFINITION      issues: { pointer, message }[]
├── ScraperInputError          INVALID_INPUT           issues: { instancePath, schemaPath, keyword, message }[]
├── ScraperTemplateError       INVALID_TEMPLATE | TEMPLATE_EXPANSION_FAILED   template, position?
├── ScraperFetchError          INVALID_URL | UNSUPPORTED_PROTOCOL | TIMEOUT | ABORTED | NETWORK_ERROR |
│                              HTTP_ERROR | BOT_PROTECTION | REQUEST_LIMIT_EXCEEDED
│                              status?, method?, attempts?, provider?, reason?
├── ScraperSourceError         UNSUPPORTED_CONTENT_TYPE | PARSE_FAILED | DATA_NOT_FOUND |
│                              OPTIONAL_DEPENDENCY_MISSING   sourceType?
├── ScraperExtractionError     MISSING_VALUE | INVALID_CONTEXT | EXPRESSION_FAILED |
│                              TRANSFORM_FAILED | LIMIT_EXCEEDED   extractor?
└── ScraperOutputValidationError  INVALID_OUTPUT        issues: { message, path, instancePath?, schemaPath?, keyword? }[],
                                                        output, origin: "definition" | "runtime"
```

- **Expected missing data never throws.** It produces `null`, `[]`, a default, or an omitted key, with a diagnostic. It throws only with `missing: "error"`.
- **Unexpected failures throw:** invalid expressions, wrong contexts, HTTP failures, unparsable sources.
- **Causes are preserved** (`error.cause`).
- **Paths:** extraction errors carry a path such as `$.reviews[2].rating`, and pagination and `follow` add markers like `<page 2>` and `{url}`.

## Security model

- **No code execution.** Definitions are data. Page scripts are parsed with acorn and only literals are converted; nothing is evaluated. JSONata runs inside its own interpreter and cannot reach JavaScript globals or prototypes. Bindings expose only data and four pure helpers.
- **No hidden I/O.** Templates, `$ref`s, and expressions never fetch. Requests happen only through `source`, `sources`, `follow`, and pagination, and they are capped by `limits.maxRequests` and `maxDepth`. Only `http:` and `https:` URLs are fetched.
- **Prototype safety:** keys decoded from page data (`__proto__` and so on) are written as ordinary own properties. The literal converter never reads or writes through `__proto__`, `constructor`, or `prototype`, or through inherited members.
- **Resource guards:**
  - JSONata `timeout`, stack depth (500), and sequence length;
  - `$ref` expansion depth (200);
  - a 10 MB cap on strings built by concatenation in page literals;
  - after any failure, no new concurrent requests start and in-flight ones are aborted;
  - pagination `maxPages`, with repeated-URL detection;
  - request timeouts;
  - a bounded diagnostics buffer;
  - XML parsing that does not expand DTD entities.
- **ReDoS caveat:** regular expressions (in transforms or JSONata) run on the JavaScript regex engine, and a catastrophic pattern cannot be interrupted. Run definitions from untrusted authors in a worker with a hard time limit. A future option may accept a safe regex engine (for example RE2).
- **Secret redaction:**
  - URLs in errors, diagnostics, and request logs have credentials and secret-looking parameters masked in the query string and the `#` fragment. Names are matched by their ending, so `api_key`, `apiKey`, `authToken`, `access_token`, `secretKey`, `X-Amz-Signature`, `session`, and `code` are all covered (over-redaction is preferred to leaking). Relative and malformed URLs are redacted too, and network error messages that quote the request URL are rewritten;
  - `$response.headers` masks `authorization`, `cookie`, `set-cookie`, `x-api-key`, and similar;
  - inputs and request headers are never included in error messages.
- **SSRF:** ScrapeLoom fetches whatever URLs a definition produces, including private network addresses. Hosts that run untrusted definitions should enforce network policy in the injected `fetch`.

## Tradeoffs

- **Explicit objects over string shorthands.** `{ "css": "h1" }` is longer than x-ray's `"h1"`, but it is unambiguous, validates precisely, and autocompletes. String extractors are rejected with a "did you mean" hint.
- **JSONata over a bespoke transform DSL.** A small set of named transforms covers common scraping chores, and everything else is standard JSONata. JSONata's singleton-sequence quirk is normalized by `all: true`, and its `null` strictness is documented.
- **Sequential field evaluation.** Fields run sequentially for deterministic diagnostics and bounded resource use. Parallelism is applied where it pays off: lists of followed URLs, with `limits.concurrency`.
- **Interpreting the definition directly instead of compiling it to closures.** This keeps the code simple; expressions and validators are still compiled and cached.
- **parse5 instead of htmlparser2 for HTML.** Browser-faithful trees in exchange for some speed.
- **A run-level response cache for identical GETs.** It saves requests when sources overlap. It is not a persistent cache.
- **No browser in core.** Rendering-dependent sites need an injected `fetch` that renders (a future `@scrapeloom/browser`) or a data endpoint. Embedded state and RSC extraction often make rendering unnecessary.
