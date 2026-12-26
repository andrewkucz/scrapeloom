# ScrapeLoom

[![CI](https://github.com/andrewkucz/scrapeloom/actions/workflows/ci.yml/badge.svg)](https://github.com/andrewkucz/scrapeloom/actions/workflows/ci.yml)
[![@scrapeloom/core on npm](https://img.shields.io/npm/v/@scrapeloom/core?label=%40scrapeloom%2Fcore)](https://www.npmjs.com/package/@scrapeloom/core)
[![@scrapeloom/definitions on npm](https://img.shields.io/npm/v/@scrapeloom/definitions?label=%40scrapeloom%2Fdefinitions)](https://www.npmjs.com/package/@scrapeloom/definitions)
[![@scrapeloom/cli on npm](https://img.shields.io/npm/v/@scrapeloom/cli?label=%40scrapeloom%2Fcli)](https://www.npmjs.com/package/@scrapeloom/cli)
[![MIT license](https://img.shields.io/github/license/andrewkucz/scrapeloom)](./LICENSE)

**ScrapeLoom** is a standards-first toolkit for declarative web data extraction. You describe a scraper as a JSON document; the engine fetches, parses, extracts, and validates.

This repository is the ScrapeLoom monorepo:

| Package                                                 | Description                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **[`@scrapeloom/core`](./packages/core)**               | The declarative scraping engine, plus `inspect()` for exploring pages and `@scrapeloom/core/testing` for snapshot tests. Self-contained, with no hosted service or account.                                                                                                                            |
| **[`@scrapeloom/definitions`](./packages/definitions)** | 23 curated, tested definitions: page metadata, articles, products, recipes, events, jobs, feeds, calendars, sitemaps, oEmbed, web app manifests, llms.txt, Shopify, WordPress, JSON:API, ActivityPub, and public APIs (GitHub, npm, Hacker News, Wikipedia).                                           |
| **[`@scrapeloom/cli`](./packages/cli)**                 | The `scrapeloom` command: run, validate, health-check, test, and convert definitions from files, inline JSON/YAML, stdin, or the catalog; inspect pages; and use every standalone utility. See the [CLI guide](./docs/cli.md).                                                                         |
| **[`@scrapeloom/sites`](./packages/sites)**             | Signed-in websites as data: sign-in definitions, sessions bound to a site's domains (pass a session fetch to `run()` to scrape as the signed-in user), capabilities (named, tested operations on a site) with an HTTP runner and offline fixtures, recording redaction, TOTP, and the bridge protocol. |
| **[`@scrapeloom/client`](./packages/client)**           | A typed client with no dependencies for Scrape Weaver's API (`/api/v1`): sites and their capabilities, connections (signed-in site accounts and OAuth accounts), a proxy fetch that sends requests as a connection, and saved scrapers.                                                                |
| **[`@scrapeloom/bridge`](./packages/bridge)**           | The `scrapeloom-bridge` command: a browser on your own computer that Scrape Weaver drives to sign in to sites, record tasks, and run browser capabilities, without seeing what you type.                                                                                                               |

ScrapeLoom is also the intended brand for future tools such as browser rendering, an SDK, and a hosted platform. Those don't exist yet, and core does not depend on them.

```ts
import { run } from "@scrapeloom/core";

const result = await run(
  {
    name: "headline",
    inputs: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    source: { type: "html", url: "{+url}" },
    extract: {
      fields: {
        title: { first: [{ from: "jsonLd", jsonata: "$[0].headline" }, { css: "h1" }] },
        image: { from: "openGraph", jsonata: "`og:image`", transform: "first" },
        links: { css: "article a", attr: "href", all: true, transform: "unique" },
      },
    },
    example: { title: "Hello", image: "https://news.example/og.png", links: [] },
  },
  { inputs: { url: "https://news.example/story" } },
);
```

## What it does

- **Sources:**
  - JSON APIs, including NDJSON, JSONP, React Router turbo-stream, and Remix deferred formats;
  - **GraphQL**, with variables, persisted queries, error handling, and cursor pagination;
  - HTML, with WHATWG parsing via parse5;
  - XML, plus normalized **feeds** (RSS, Atom, JSON Feed) and **sitemaps** (indexes, `.gz`, robots.txt);
  - **CSV/TSV** (RFC 4180) and plain text;
  - **server-sent events** (`text/event-stream`, e.g. streaming AI APIs) and NDJSON streams, read incrementally and stopped cleanly at an event count, an event type, a `[DONE]` sentinel, or the timeout;
  - **iCalendar** (RFC 5545 `.ics` and `webcal://` feeds): events, to-dos, and journal entries normalized to JSON with ISO 8601 dates;
  - **embedded JSON**: JSON-LD, `__NEXT_DATA__`, Nuxt, Remix, React Router, Apollo, Inertia, Astro, SvelteKit, Qwik, Angular TransferState, Gatsby, Shopify, Laravel Livewire component state, and JS state assignments, all parsed without executing scripts;
  - **server-rendered UI**: Hotwire Turbo Stream responses (template content is selectable) and lazy Turbo Frames (`follow` with the `Turbo-Frame` header), plus Phoenix LiveView detection in `inspect()`;
  - **React Server Components**: Next.js App Router Flight data;
  - **hypermedia and linked-data APIs**: JSON:API compound documents joined into nested objects, ActivityStreams 2.0 / ActivityPub collections, Hydra, and HAL, with link objects (`{ "href" }`, `{ "@id" }`) followed by pagination and `follow`;
  - **discovery documents**: llms.txt files parsed into sections and links, and web app manifests.
- **Extraction:**
  - CSS selectors and **XPath 1.0**, with ordered fallbacks, nested objects, lists, and URL resolution;
  - tables with `rowspan`/`colspan` and multi-row headers;
  - JSONata and JSON Pointer;
  - conditionals, merges, multi-stage pipes, `let` bindings, and reusable recursive fragments;
  - Open Graph (flat and grouped), microdata, RDFa Lite, microformats2, and page metadata;
  - readable articles (optional).
- **Orchestration:**
  - following links and dependent API calls;
  - lazily fetched named sources;
  - next/increment/cursor pagination with loop detection;
  - retries, timeouts, a concurrency limit, and request limits.
- **Standards:**
  - RFC 6570 Level 4 URI templates (passes the full official suite);
  - JSON Schema 2020-12 inputs, and an optional `output` JSON Schema that every run validates its result against;
  - Standard Schema output validation with type inference;
  - Fetch API request options;
  - a published, generated JSON Schema for definitions, whose versioned `$schema` URL declares a definition's format version.
- **Self-contained definitions:** a definition is plain JSON that carries its inputs schema, output schema, example, and format version, so it can be stored in a database and run later with the same guarantees.
- **Requests:** headers, bodies, and every JSON-serializable `RequestInit` option, declared for the whole definition or per source, with values computed from inputs (API tokens, user agents); secrets are redacted everywhere.
- **Developer experience:**
  - **`inspect(url)`**: reports everything extractable on a page and proposes definitions that were verified against it;
  - **`runWithReport()`**: per-field coverage, fallbacks, and a field-by-field trace, alongside diagnostics and a request log;
  - **`@scrapeloom/core/testing`**: snapshot tests against each definition's `example`, with fixtures recorded and replayed without secrets;
  - **`checkScraper()`**: a live health check that reports whether a definition still works (`ok`, `degraded`, `broken`, `blocked`, `unreachable`, `invalid`) as storable JSON, never throwing for scrape failures;
  - **`@scrapeloom/core/yaml`**: definitions written in YAML, with comments and multi-line JSONata, validated with line and column numbers;
  - up-front definition validation with JSON Pointer locations;
  - rich structured errors.

## Documentation

Start with the [documentation index](./docs/README.md). Highlights:

| Document                                                           | Contents                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| [packages/core/README.md](./packages/core/README.md)               | Installation and API overview                                      |
| [docs/definitions.md](./docs/definitions.md)                       | Complete definition format reference                               |
| [docs/examples.md](./docs/examples.md)                             | 45 practical, tested examples                                      |
| [docs/requests.md](./docs/requests.md)                             | Headers, fetch options, authentication, bodies, retries            |
| [docs/inspect.md](./docs/inspect.md)                               | Exploring pages and generating definitions with `inspect()`        |
| [docs/reports.md](./docs/reports.md)                               | `runWithReport()`: coverage, tracing, diagnostics                  |
| [docs/testing.md](./docs/testing.md)                               | Snapshot testing, fixture recording and replay                     |
| [docs/health-checks.md](./docs/health-checks.md)                   | `checkScraper()`: live health checks and statuses                  |
| [docs/cli.md](./docs/cli.md)                                       | The `scrapeloom` command line: every command and option            |
| [packages/definitions/README.md](./packages/definitions/README.md) | The curated definitions catalog                                    |
| [docs/architecture.md](./docs/architecture.md)                     | Modules, pipeline, dependencies, security model, tradeoffs         |
| [docs/standards.md](./docs/standards.md)                           | Every standard considered or adopted, and how                      |
| [docs/research.md](./docs/research.md)                             | Study of x-ray, scrape-it, Fitter, Scrapit, extruct, and scrape-ts |

## Repository layout

```text
packages/core/          @scrapeloom/core (src, tests, generated JSON Schema, scripts)
packages/definitions/   @scrapeloom/definitions (definitions/*.json, fixtures, tests)
packages/cli/           @scrapeloom/cli, the `scrapeloom` command (src/commands, tests)
packages/sites/         @scrapeloom/sites: sign-in definitions, sessions, capabilities, the bridge protocol
packages/client/        @scrapeloom/client, the typed client for Scrape Weaver's /api/v1
packages/bridge/        @scrapeloom/bridge, the `scrapeloom-bridge` command (a local browser for Scrape Weaver)
apps/scrape-weaver/     Scrape Weaver, the signed-in web app and API: inspect pages, edit/run/health-check definitions, browse the catalog, sign in to sites, connect OAuth accounts
apps/website/           Vite starter app from the scaffold
docs/                   Project documentation
```

## Development

This monorepo uses [Vite+](https://viteplus.dev) (`vp`) with pnpm workspaces and a dependency catalog.

```bash
vp install                 # install dependencies
vp check                   # format, lint, and type-check everything
vp run ready               # check + test + build every workspace
vp run weaver              # Scrape Weaver (apps/scrape-weaver) on the workspace sources
cd packages/core
vp test                    # run the core test suite
vp pack                    # build dist/ (ESM + .d.mts)
vp run generate:schema     # regenerate schema/scraper-definition.schema.json from the types
vp run verify:package      # pack, install into a fresh project, run, and type-check as a consumer
cd ../definitions
vp test                    # every curated definition against its fixtures (exact examples)
vp run update:examples     # regenerate examples from fixtures after a deliberate change
vp run verify:package      # pack both packages and verify them as a consumer
cd ../cli
vp test                    # the CLI, run in-process against fixtures
vpx src/cli.ts --help      # run the CLI from its sources
vp run verify:package      # pack the CLI with core and definitions, install it, and run the binary
```

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup and conventions, and [SECURITY.md](./SECURITY.md) for reporting vulnerabilities. This project follows a [code of conduct](./CODE_OF_CONDUCT.md).

## License

[MIT](./LICENSE) © Andrew Kuczynski
