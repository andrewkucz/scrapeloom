# ScrapeLoom documentation

## Start here

1. **[`@scrapeloom/core` README](https://github.com/andrewkucz/scrapeloom/blob/main/packages/core/README.md)**: install, quick start, and the API at a glance.
2. **[Examples](./examples.md)**: 38 tested examples, from a single JSON API call to RSC pages, crawls, GraphQL, JSON:API, and ActivityPub.
3. **[Inspecting pages](./inspect.md)**: point `inspect()` at a URL and start from a definition that already works.
4. **[Command line](./cli.md)**: do all of the above from a terminal with `scrapeloom`, using definition files, inline JSON or YAML, or the catalog.

## Guides

| Guide                                                                                                    | When you need to...                                                                                        |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Requests, headers, and authentication](./requests.md)                                                   | send headers, user agents, API tokens, cookies, POST bodies, or `fetch` options; tune retries and timeouts |
| [Inspecting pages](./inspect.md)                                                                         | find out what a page contains and get draft definitions                                                    |
| [Run reports, coverage, and tracing](./reports.md)                                                       | understand why a field is `null`, monitor scraper health, read diagnostics                                 |
| [Testing definitions](./testing.md)                                                                      | snapshot-test definitions against their `example`, and record and replay fixtures                          |
| [Health checks](./health-checks.md)                                                                      | check that a definition still works against the live site, from a canary, a cron job, or a health endpoint |
| [Command line](./cli.md)                                                                                 | run, validate, check, test, and inspect from a shell script, a terminal, or CI                             |
| [Curated definitions](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md) | reuse ready-made definitions (metadata, products, recipes, feeds, Shopify, GitHub, JSON:API, ...)          |

## Reference

| Document                                 | Contents                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [Definition reference](./definitions.md) | Every property: inputs, output, format version, sources, requests, pagination, extractors, `from`, transforms, embedded kinds, limits, YAML |
| [Standards](./standards.md)              | Each standard ScrapeLoom adopts (RFC 6570, JSON Schema, JSONata, XPath, CSV, feeds, ...) and how                                            |
| [Architecture](./architecture.md)        | Packages, module map, pipeline, dependencies, error and security model, tradeoffs                                                           |
| [Research](./research.md)                | What we learned from x-ray, scrape-it, Fitter, Scrapit, extruct, and scrape-ts                                                              |

## Cheat sheet

```text
run(definition, { inputs?, url?, schema?, fetchOptions?, fetch? })    → data
runWithReport(definition, { ...same, trace? })                          → { data, diagnostics, requests, fields, trace? }
inspect(url | { content, url? }, { fetch?, request?, limit?, fetchEndpoints? }) → { format, embedded, lists, tables, pagination, routeData, linkedEndpoints, suggestions, ... }
validateDefinition(definition)                                          → DefinitionIssue[]
checkScraper(definition, { mode?, minCoverage?, timeout?, signal?, ... })   → { status, message, differences, coverage, error?, ... }
checkScrapers(definitions, { concurrency?, ...same })                   → results, in order
matchDefinitionUrl(definition, url)                                     → { inputs, match } | undefined
@scrapeloom/core/testing:
  testScraper / assertScraper(definition, { fixtures?, mode?, ignore?, minCoverage? })
  recordFetch(fetch?) · replayFetch(fixtures) · saveFixtures(path, fixtures) · loadFixtures(path)
@scrapeloom/core/yaml (optional peer dependency: yaml):
  parseDefinition(text, { format?: "json" | "yaml" })                  → ScraperDefinition (validated)

CLI (@scrapeloom/cli):
  scrapeloom run <definition> [-i key=value] [--url u] [--example] [--report] [--fixtures f | --record f]
  scrapeloom validate|check|test|convert <definition>   · inspect <url|file|-> [-s n] [--save dir]
  scrapeloom definitions · find <url> · match <definition> <url> · template · link-header · schema
  embedded · metadata · flight · bot-check <url|file|->    · <definition> = file | {json} | yaml | - | name

sources:     json · graphql · html · embedded-json · rsc · xml · feed · sitemap · csv · sse · ical · text
extractors:  css · xpath · jsonata · path · const · first · merge · if/then/else · pipe · follow · $ref
modifiers:   from · let · all · fields · extract · filter · transform · default · missing
transforms:  … · json · url · jsonApi (JSON:API documents) · llmsTxt (llms.txt) · dehydratedQueries (TanStack Query) · jsonata
links:       next pagination and follow accept URLs and link objects: { href } · { @id } · { id: absolute URL }
from:        document · response · inputs · jsonLd · jsonScripts · embedded · nextData · rsc · metadata
             openGraph · openGraphObjects · microdata · microformats · rdfa · article · {embedded} · {rsc} · {source} · {var}
```
