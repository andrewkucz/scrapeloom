# ScrapeLoom playground

A local web app for exploring pages and building ScrapeLoom definitions, the successor to scrape-zone. It has no accounts and no database; anything it remembers (the draft definition, saved definitions, recent URLs, request headers) lives in your browser's `localStorage`.

```bash
vp run playground          # from the repo root: http://localhost:5173
```

The dev server resolves `@scrapeloom/core` and `@scrapeloom/definitions` to their **sources**, so changes to the engine or the curated definitions show up on the next request without a rebuild.

## Views

**Inspect**: enter any URL (page, API, feed, sitemap, `.ics`, `llms.txt`, ...) and `inspect()` reports what ScrapeLoom can extract from it.

- _Suggestions_: verified definitions (each one was run against the response, so its example is real output), plus the curated definitions that fit the URL. Site-specific ones match by `urlPattern`; generic ones (product, recipe, article, oEmbed, manifest, ...) only show up when the page has the data they read.
- _Detected_: embedded framework state, JSON-LD, microdata, RDFa, microformats, Open Graph, repeated lists, tables, pagination, route-data and linked endpoints, Livewire/LiveView/Turbo, RSC, and JSON arrays.
- _Payloads_: every decoded embedded payload, the RSC tree, page metadata, and the raw response bodies, all full-text searchable. These come from the same single request (plus endpoint requests with _Fetch endpoints_ on).

**Studio**: a definition editor (JSON or YAML; switching converts) with live validation from `parseDefinition()`. Problems are underlined at their line and column.

- _Run_ uses `runWithReport()` and shows the output, per-field coverage, a filterable per-field trace (with the `first` fallbacks that fired), diagnostics, and the redacted request log. Inputs come from a form generated from the definition's `inputs` JSON Schema, or from a page URL (`urlPattern`, a `url` input, or the source URL template).
- _Save as example_ writes the output into `example` and the inputs into `exampleInputs`/`exampleUrl`.
- _Health check_ uses `checkScraper()` against the live site in `shape`, `subset`, or `exact` mode, with an optional minimum coverage.
- _Make URL an input_ turns the literal URL of an `inspect()` suggestion into a `{+url}` template with a `url` input.
- _Library_ keeps named definitions in the browser.

**Catalog**: the `@scrapeloom/definitions` catalog, filterable by category and tag, with live health checks (one at a time or all visible ones).

Request headers set in Inspect's options or under the Studio's _Headers_ are sent with inspects, runs, and checks.

## Production build

```bash
vp run playground#build    # builds core and definitions first, then type-checks and bundles
cd apps/playground && vp run start   # http://127.0.0.1:3000 (PORT, HOST)
```

The API fetches whatever URL it is given and has no authentication, so `start` listens on loopback only. Put it behind authentication and an egress policy (no private networks) before exposing it.
