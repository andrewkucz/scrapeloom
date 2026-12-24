# ScrapeLoom playground

A local web app for exploring pages and building ScrapeLoom definitions, the successor to scrape-zone. It has no accounts and no database; anything it remembers (the draft definition, saved definitions, recent URLs, request headers) lives in your browser's `localStorage`.

```bash
vp run playground          # from the repo root: http://localhost:5173
```

The dev server resolves `@scrapeloom/core` and `@scrapeloom/definitions` to their **sources**, so changes to the engine or the curated definitions show up on the next request without a rebuild.

## Views

**Inspect**: enter any URL (page, API, feed, sitemap, `.ics`, `llms.txt`, ...) and `inspect()` reports what ScrapeLoom can extract from it. Pick another method (`POST`, `PUT`, ...) to send a body (JSON, form, or raw text): suggestions for the page keep the method and body in `source.request`.

- _Suggestions_: verified definitions (each one was run against the response, so its example is real output), plus the curated definitions that fit the URL. Site-specific ones match by `urlPattern`; generic ones (product, recipe, article, oEmbed, manifest, ...) only show up when the page has the data they read.
- _Detected_: embedded framework state, JSON-LD, microdata, RDFa, microformats, Open Graph, repeated lists, tables, pagination, route-data and linked endpoints, Livewire/LiveView/Turbo, RSC, and JSON arrays.
- _Network_: loads the page in headless Chromium (Playwright) and records every data response it receives until the network goes quiet: fetch/XHR JSON, GraphQL operations, React Server Components, turbo-stream, Remix deferred data, event streams, NDJSON, feeds, and XML. Each one becomes a definition that repeats the request (method, body, and the headers that matter; a `graphql` source for GraphQL operations), decoded by running that definition against the captured response, and gets `inspect()` suggestions verified against it. _Replay without a browser_ runs the definition with a plain fetch to show whether the API works outside the browser; cookies and token headers are left out and listed. Ads and trackers are blocked by default, and the page is scrolled to trigger lazy loading. Turn on _Capture network in a browser_ in the options to capture on every inspect.
- _Payloads_: every decoded embedded payload, the RSC tree, page metadata, and the raw response bodies, all full-text searchable. These come from the same single request (plus endpoint requests with _Fetch endpoints_ on), and after a network capture also every captured response and the rendered DOM.

**Studio**: a definition editor (JSON or YAML; switching converts) with live validation from `parseDefinition()`. Problems are underlined at their line and column.

- _Run_ uses `runWithReport()` and shows the output, per-field coverage, a filterable per-field trace (with the `first` fallbacks that fired), diagnostics, and the redacted request log. Inputs come from a form generated from the definition's `inputs` JSON Schema, or from a page URL (`urlPattern`, a `url` input, or the source URL template).
- _Save as example_ writes the output into `example` and the inputs into `exampleInputs`/`exampleUrl`.
- _Health check_ uses `checkScraper()` against the live site in `shape`, `subset`, or `exact` mode, with an optional minimum coverage.
- _Make URL an input_ turns the literal URL of an `inspect()` suggestion into a `{+url}` template with a `url` input.
- _Library_ keeps named definitions in the browser.

**Catalog**: the `@scrapeloom/definitions` catalog, filterable by category and tag, with live health checks (one at a time or all visible ones). Generic definitions whose example inputs use a reserved `.example` host are tested against recorded fixtures only, so they are marked _fixture example_ and not live-checked.

Request headers set in Inspect's options or under the Studio's _Headers_ are sent with inspects, runs, and checks.

## Browser

Network capture uses Playwright's Chromium, and falls back to an installed Google Chrome. To install Playwright's:

```bash
cd apps/playground && vp exec playwright install chromium
```

## Production build

```bash
vp run playground#build    # builds core and definitions first, then type-checks and bundles
cd apps/playground && vp run start   # http://127.0.0.1:3000 (PORT, HOST)
```

The API fetches whatever URL it is given (and loads it in a browser) and has no authentication, so `start` listens on loopback only. Put it behind authentication and an egress policy (no private networks) before exposing it.
