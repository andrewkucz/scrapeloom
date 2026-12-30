# Research

Before designing ScrapeLoom's definition format, we studied five open-source scraping and extraction projects, the project owner's earlier library `scrape-ts`, and the JavaScript dependency landscape. Each project's source was read at its current HEAD, together with a sample of its GitHub issues. None of their code was executed. This document summarizes the findings and how they shaped ScrapeLoom.

| Project                                                  | Language | Version studied                      | Focus                                       |
| -------------------------------------------------------- | -------- | ------------------------------------ | ------------------------------------------- |
| [x-ray](https://github.com/matthewmueller/x-ray)         | JS       | 2.3.4 (+ x-ray-parse, x-ray-crawler) | Composable selector DSL, crawling           |
| [scrape-it](https://github.com/IonicaBizau/scrape-it)    | JS       | 6.1.17 (+ scrape-it-core)            | Object-based HTML extraction                |
| [Fitter](https://github.com/PxyUp/fitter)                | Go       | HEAD (Nov 2026)                      | Config-driven pipelines, dependent requests |
| [Scrapit](https://github.com/joaobenedetmachado/scrapit) | Python   | HEAD (Nov 2026)                      | YAML directives, transforms, validation     |
| [extruct](https://github.com/scrapinghub/extruct)        | Python   | 0.18.0 / HEAD `d24f541`              | Structured-data discovery                   |
| scrape-ts                                                | TS       | 1.1.1                                | Embedded JSON, Next.js RSC, Remix formats   |

---

## 1. x-ray

**Model.** `x(source?, scope?, selector)` returns a thunk. Selectors are strings in a mini-language, `"css@attr | filter:arg"`, and nesting is achieved by calling `x()` inside the schema. `"sel"` takes the first match, `["sel"]` takes all, `x(scope, [{...}])` builds collections, and `x("a@href", schema)` **follows a link** and scrapes the target page. Pagination is `.paginate(sel).limit(n).abort(fn)`. The crawler has `concurrency`, `throttle`, `delay`, `timeout`, and a total `limit`.

**Strengths.**

- Very terse.
- Following links from a field is a powerful composition primitive.
- `<base href>`-aware relative URL resolution.
- Arrays from paginated pages are concatenated.

**Weaknesses and edge cases found.**

- **Definitions are code.** Nested `x()` calls, filter functions, `abort` functions, and drivers mean nothing can be serialized.
- **Arguments are positional and sniffed from string content.** A string can be a URL, HTML, a scope, or a follow, and an `is-url` regression broke nesting for everyone (#308).
- **The selector grammar is regex-based.** An `@` anywhere in the CSS (`a[href^="mailto:x@y"]`) silently breaks the parse, and the `|` split is naive.
- **The output shape is unstable.** `''`/`undefined` values drop their keys, and items whose fields are all empty are removed from arrays, so indexes stop lining up with the page.
- **Text is not trimmed,** `@html` is inner HTML only, and there is no outerHTML or tag name.
- **Relative URLs are absolutized by rewriting the DOM before extraction.** Attribute selectors such as `a[href^="/p/"]` therefore stop matching (#217). The pre-redirect URL is used, the query string is dropped, and `srcset`/`data-src` are ignored.
- **HTTP 4xx/5xx bodies are scraped as success.** Block pages produce empty data (#393, #264), and the final URL is lost.
- **Pagination has no visited-URL set** (ping-pong loops, #305), and streaming can emit invalid JSON (#336).
- **Two different `limit`s.** Hitting the request cap never calls the callback, so the scrape hangs.

## 2. scrape-it

**Model.** `scrapeIt(url, schema)` / `scrapeHTML($, schema)`. A field is a selector string or `{ selector, attr, how, eq, texteq, closest, trimValue, convert }`, and lists are `{ listItem, data }`. Trimming is on by default.

**Strengths.**

- The object-based schema is mostly plain JSON, readable, and recursive.
- Self-reference: omit `selector` to use the current element.
- A pure, synchronous extraction core (scrape-it-core), separate from fetching.

**Weaknesses and edge cases found.**

- **Implicit aggregation.** `text()` over several matches **concatenates** them (`"Foo12"`, #110), while `attr`/`html` take the first match.
- **Missing values are inconsistent:** `""` for text and attributes, but `null` for html. There is no `default` or `required` (#148 declined).
- **Lists are limited.** They cannot slice, limit, or filter (#189, #105), and a list of attributes needs a workaround (#58).
- **Not supported:** relative URL resolution, pagination, crawling, fallback selectors (#166, #188), and constants.
- **`convert` and `how` functions are code.**
- **It mutates the caller's schema object,** and its typings disagree with the runtime (`trim` vs `trimValue`).

## 3. Fitter

**Model.** An item is a _connector_ (`server`, `browser`, `static`, `int_sequence`, `reference`, ...) plus a _model_ (`object_config` / `array_config` / `base_field`). Models nest. **Any field can start its own request** (`generated.model`), with the extracted value substituted as `{PL}`. Named **references** are prefetched and cached with an expiry. Formats: gjson, CSS, XPath, XML, and PDF (normalized to a fixed JSON shape). `first_of` provides fallbacks, and `condition`/`item_condition` use expr-lang.

**Strengths.**

- **Per-field dependent requests** (fan-out from HTML to an API per item).
- **One generic parser engine across formats,** so object, array, fallback, and condition logic is written once.
- **Conditions skip nested requests.**
- **Omit vs null semantics.**
- **The `fitter_inspect_url` tool:** JSON paths, repeated CSS classes, SPA hints.

**Weaknesses.**

- **Proprietary placeholders** (`{PL}`, <code>&#123;&#123;&#123;FromExp=…&#125;&#125;&#125;</code>, <code>&#123;&#123;&#123;FromURL=…&#125;&#125;&#125;</code>) do no URL encoding and splice values into expressions before compilation (an injection risk). They can also perform file and network I/O during string formatting.
- **"One of" is expressed through several nullable keys.** Nothing enforces it, and the last key silently wins.
- **Lossy types.** `int` is parsed as a float, `string` deletes newlines, and `length_limit` pads arrays with nulls.
- **Errors silently become null.**
- **Retries have no backoff,** and the "rate limit" is really a concurrency cap.
- **Error statuses are parsed as data by default.**
- **No next-link or cursor pagination.**
- **No published config schema.**
- **Process-global state** for references and limits.

## 4. Scrapit

**Model.** A YAML "directive": request options, a flat `scrape:` map of `field: [selector | [fallbacks], {attr, all, on_missing}]`, and post-hoc `transform:` and `validate:` maps. It also supports pagination, spider mode, caching, proxies, hooks, and Playwright.

**Strengths.**

- **Ordered fallback selectors.**
- **About 30 named transforms,** including a locale-aware float heuristic and dates.
- **`on_missing: error|skip|null|<default>`.**
- **Retries with exponential backoff and throttling with jitter.**
- **A per-run report with field coverage %,** a cheap and effective way to detect selector rot.

**Weaknesses.**

- **The output is one flat dict per page.** `all: true` gives parallel lists, not records, and there is no nesting.
- **JSON support is a dot-path that cannot index arrays.**
- **Silent failures:**
  - unknown transforms are skipped;
  - failed casts return the original string;
  - validation is advisory only (`_valid`, `_errors`).
- **Drift.** Its JSON Schema disagrees with the code, and two bundled examples use keys the parser never reads.
- **Behaviour differs by backend.** `timeout` is seconds in one backend and milliseconds in another.
- **Proprietary validation rule names** duplicate JSON Schema (`in` = `enum`, `min` = `minimum`).

## 5. extruct

**Model.** `extract(html, base_url, syntaxes, errors, uniform)` returns one list per syntax: JSON-LD, microdata, Open Graph, microformats, RDFa, and Dublin Core. Errors are isolated per syntax. A `uniform` mode hoists microdata and Open Graph into a JSON-LD-like shape.

**Strengths.**

- **A JSON-LD repair ladder:**
  - stripping comments and trailing commas;
  - stripping CDATA and HTML-comment framing;
  - repairing escapes;
  - HTML-unescaping only after everything else fails.
- **Microdata value rules ported from the W3C algorithm.**
- **Open Graph namespace auto-registration** (including the non-standard `product`).

**Bugs and limitations found.**

- **One unrepairable JSON-LD block discards every JSON-LD block on the page.**
- **The `type` match is exact,** so `application/ld+json; charset=utf-8` is missed.
- **`@graph` is not unwrapped,** and `<base href>` is ignored.
- **Microdata bugs:**
  - `<time>` without `datetime` returns `""`;
  - an `itemref` target appearing earlier in the page yields `None`;
  - values are a scalar or a list depending on how many occurrences there are.
- **Open Graph is read only from `meta[property]`,** so the common `name="og:*"` mistake is dropped, and URLs are not resolved.
- **Dublin Core reports plain `<meta name="description">`** (a false positive).
- **`uniform=True` with `errors="log"` and a failing extractor raises `KeyError`.**

## 6. scrape-ts (the previous library)

`scrape-ts` (local source, v1.1.1) offers typed helpers:

- the first JSON / JSON-LD script matching a Standard Schema;
- Next.js App Router Flight decoding (`self.__next_f.push`) with a breadth-first search for matching props;
- decoders for Remix `text/remix-deferred` and React Router turbo-stream (`text/x-script`);
- a 13-vendor bot-protection detector;
- a `fetchHtml` with timeouts, abort signals, and structured `ScrapeError` codes.

| Component                                           | Decision                                                                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot-protection detection (`bot-protection.ts`)      | **Reused** as is (`src/http/bot-protection.ts`), and exported as `detectBotProtection`.                                                                        |
| turbo-stream decoder                                | **Reused** (`src/formats/turbo-stream.ts`). It also powers React Router's streamed hydration data in HTML.                                                     |
| Next.js push-call scanner                           | **Adapted** (`src/rsc/next.ts`): kept the quote-aware scanner, and **added base64 binary rows** (`[3, "..."]`).                                                |
| Flight decoding via `@rsc-parser/react-client`      | **Reused dependency**, plus **new normalization** that resolves `$`/`$L`/`$@` references, client components, symbols, and text rows into queryable plain data. |
| Breadth-first props search with a schema match      | **Generalized** into the declarative `select` + `match` (a JSONata predicate) RSC selector, with `all`.                                                        |
| `parseJsonValue` (control-character repair)         | **Reused and extended** into a repair ladder (wrappers, HTML-escaped quotes, relaxed literals).                                                                |
| Remix deferred decoder (about 400 vendored lines)   | **Replaced** with a compact synchronous decoder; complete bodies don't need the streaming machinery.                                                           |
| `fetchHtml` error codes, timeout and abort handling | **Adapted** into `ScraperFetchError` codes (`TIMEOUT`, `ABORTED`, `HTTP_ERROR`, `BOT_PROTECTION`, ...), with retries added.                                    |
| Browser-like default `User-Agent`                   | **Not adopted.** ScrapeLoom does not impersonate browsers by default; set one explicitly.                                                                      |
| HTML-preserving script removal (`parseAllPageData`) | **Not adopted.** Not needed for declarative extraction.                                                                                                        |
| Tests and fixtures                                  | The Cloudflare block-page fixture was reused, and RSC and turbo-stream cases informed new fixtures.                                                            |

---

## Feature comparison

| Capability                        | x-ray       | scrape-it | Fitter       | Scrapit        | extruct        | **ScrapeLoom**                                                  |
| --------------------------------- | ----------- | --------- | ------------ | -------------- | -------------- | --------------------------------------------------------------- |
| Fully serializable definitions    | ✗ (code)    | partly    | ✓            | ✓              | n/a            | ✓ (JSON)                                                        |
| Published definition schema       | ✗           | ✗         | ✗            | ✓ (drifted)    | n/a            | ✓ (generated from types)                                        |
| Nested objects / lists of records | ✓           | ✓         | ✓            | ✗              | n/a            | ✓                                                               |
| Ordered fallbacks                 | ✗           | ✗         | `first_of`   | selectors only | n/a            | `css: [...]` and `first` (any kind)                             |
| Stable output shape               | ✗           | ✓ (`""`)  | ✓            | ✓              | n/a            | ✓ (`null` / `default` / `omit`)                                 |
| Required values                   | ✗           | ✗         | ✗            | `on_missing`   | n/a            | `missing: "error"`                                              |
| Conditional extraction            | ✗           | ✗         | expr-lang    | ✗              | n/a            | `if` / `then` / `else`                                          |
| Transform pipeline                | functions   | functions | expr-lang    | named steps    | n/a            | named JSON steps + JSONata                                      |
| JSON querying                     | ✗           | ✗         | gjson        | dot-path       | n/a            | JSONata + JSON Pointer                                          |
| Relative URL resolution           | DOM rewrite | ✗         | ✗            | ✗              | microdata only | at extraction; `<base>`; srcset                                 |
| Follow links / dependent requests | ✓           | ✗         | ✓            | spider         | n/a            | `follow` (template or extracted URLs)                           |
| Pagination                        | next link   | ✗         | int sequence | next link      | n/a            | next / increment / cursor, loop detection                       |
| URL interpolation                 | ✗           | ✗         | proprietary  | `${ENV}`       | n/a            | RFC 6570                                                        |
| Input validation                  | ✗           | ✗         | ✗            | ✗              | n/a            | JSON Schema 2020-12                                             |
| Output validation                 | ✗           | ✗         | ✗            | advisory       | n/a            | Standard Schema (Zod, Valibot, ...)                             |
| Retries / backoff / Retry-After   | ✗           | ✗         | no backoff   | backoff        | n/a            | ✓                                                               |
| HTTP errors are errors            | ✗           | ✓         | ✗            | ✓              | n/a            | ✓ (+ `acceptStatus`)                                            |
| Bot-protection detection          | ✗           | ✗         | ✗            | ✗              | ✗              | ✓ (13 vendors)                                                  |
| JSON-LD                           | ✗           | ✗         | ✗            | ✗              | ✓              | ✓ (per-block isolation, `@graph`)                               |
| Microdata / Open Graph            | ✗           | ✗         | ✗            | ✗              | ✓              | ✓ (bugs fixed)                                                  |
| Embedded framework state          | ✗           | ✗         | ✗            | ✗              | ✗              | ✓ (Next, Nuxt, Remix, RR7, Apollo, Inertia, Astro, assignments) |
| React Server Components           | ✗           | ✗         | ✗            | ✗              | ✗              | ✓                                                               |
| Diagnostics                       | ✗           | ✗         | logs         | report         | logs           | `runWithReport()`                                               |

## Patterns adopted

- **From x-ray:**
  - following links from a field (`follow`);
  - concatenating paginated arrays;
  - `<base href>`-aware resolution, done at extraction time instead of by DOM rewriting.
- **From scrape-it:**
  - object-based field definitions;
  - self-reference, through `:scope` / an omitted selector;
  - trimmed text by default;
  - a pure extraction core separated from fetching.
- **From Fitter:**
  - per-field dependent requests;
  - named shared sources (scoped per run, never global);
  - one extraction engine across formats;
  - conditions that skip nested requests;
  - omit vs null;
  - normalizing unusual formats (RSC, devalue, turbo-stream) into a known JSON shape.
- **From Scrapit:**
  - named transform steps with arguments, now validated;
  - a locale-aware number heuristic, now with an explicit `decimal` override;
  - `on_missing`-style policies (`missing`);
  - retries with backoff;
  - run reports.
- **From extruct:**
  - the JSON-LD repair ladder;
  - per-syntax and per-block isolation;
  - microdata value rules;
  - Open Graph prefix registration;
  - a metadata object combining all syntaxes.
- **From scrape-ts:** see the table above.

## Weaknesses deliberately avoided

- **Code in definitions,** whether filters, `convert`, or `abort` functions. Everything is JSON, and JSONata is the escape hatch.
- **String-sniffed, positional arguments and ad-hoc selector grammars.** Every extractor is an explicit object with one kind key.
- **Proprietary interpolation.** RFC 6570 replaces it, with correct encoding and no I/O.
- **Silent failures.** Unknown keys, unknown transforms, and invalid selectors, expressions, or templates fail validation before any request. Unparsable values produce diagnostics.
- **Unstable output shapes.**
- **Treating HTTP errors as data.**
- **Global state.**
- **Hangs on limits.** Limits throw immediately.
- **Inconsistent units.** Durations are always milliseconds.
- **Schema drift.** The JSON Schema is generated from the types and tested.

## Recommendations for ScrapeLoom (and status)

| Recommendation                                                                        | Status                                                                                                                      |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| JSON-only definitions with discriminated, exclusive extractor kinds                   | Done                                                                                                                        |
| Published JSON Schema generated from TS types                                         | Done (`@scrapeloom/core/schema.json`)                                                                                       |
| Semantic definition validation with JSON Pointers                                     | Done (`validateDefinition`)                                                                                                 |
| Ordered fallbacks and a precise definition of "missing"                               | Done                                                                                                                        |
| Declarative pagination: next/increment/cursor with stop conditions and loop detection | Done                                                                                                                        |
| Dependent requests with RFC 6570 binding                                              | Done (`follow`, `variables`)                                                                                                |
| Named, cached sources                                                                 | Done (per run)                                                                                                              |
| Embedded framework state without eval                                                 | Done (acorn literal converter)                                                                                              |
| RSC normalization                                                                     | Done                                                                                                                        |
| Diagnostics, including fallback, missing, retry, pagination, and skipped payloads     | Done (`runWithReport`)                                                                                                      |
| Field-coverage statistics                                                             | Done (`runWithReport().fields`, plus `trace: true`)                                                                         |
| Browser rendering behind an adapter                                                   | Future (`@scrapeloom/browser`; core accepts any `fetch`)                                                                    |
| Page inspection tooling (Fitter's `inspect`)                                          | Done (`inspect()`: lists, tables, pagination, embedded data, and suggestions for structured data verified against the page) |
| XPath, RDFa, microformats (extruct parity)                                            | Done (`xpath` kind, `from: "rdfa"` (Lite), `from: "microformats"`)                                                          |
| Porting metascraper's rule ordering as definitions                                    | Done (`page-metadata` and friends in `@scrapeloom/definitions`)                                                             |
| Snapshot tests from examples (Scrapit's run reports, taken further)                   | Done (`@scrapeloom/core/testing`)                                                                                           |
| Per-host rate limiting                                                                | Future (currently a global `delay` and `concurrency`)                                                                       |
