# Command line

`@scrapeloom/cli` is the `scrapeloom` command. It does everything the library does: run, validate, health-check, and test definitions, inspect pages, and call the standalone utilities. Definitions can come from a file, from text on the command line, from stdin, or from the curated catalog.

1. [Install](#install)
2. [Quick start](#quick-start)
3. [Definitions on the command line](#definitions-on-the-command-line)
4. [Inputs](#inputs)
5. [Requests, fixtures, and timeouts](#requests-fixtures-and-timeouts)
6. [Output and exit codes](#output-and-exit-codes)
7. [Commands](#commands): [run](#run), [validate](#validate), [check](#check), [test](#test), [convert](#convert), [inspect](#inspect), [embedded](#embedded), [metadata](#metadata), [flight](#flight), [bot-check](#bot-check), [definitions](#definitions), [find](#find), [match](#match), [template](#template), [link-header](#link-header), [schema](#schema)
8. [Library equivalents](#library-equivalents)
9. [Recipes](#recipes)
10. [Environment variables](#environment-variables)
11. [Using the CLI from code](#using-the-cli-from-code)

## Install

```bash
npm install --global @scrapeloom/cli     # or: pnpm add -g @scrapeloom/cli
scrapeloom --help

npx @scrapeloom/cli run npm-package -i name=left-pad   # without installing
```

The CLI needs Node.js 22.18 or later. It includes `@scrapeloom/core`, `@scrapeloom/definitions`, and YAML support. Definitions that use `readable` articles, such as the curated `article-text`, also need the optional peer dependencies to be installed next to it: `npm install --global linkedom @mozilla/readability`.

As a project dependency, `npm install --save-dev @scrapeloom/cli` makes `scrapeloom` available to npm scripts and `npx scrapeloom`.

## Quick start

```bash
# Run a curated definition.
scrapeloom run npm-package -i name=left-pad

# Find out what a page contains, and save a verified definition for it.
scrapeloom inspect https://shop.example/products/lamp
scrapeloom inspect https://shop.example/products/lamp --suggestion 1 --format yaml > lamp.yaml

# Edit lamp.yaml, then check it and run it on other pages.
scrapeloom validate lamp.yaml
scrapeloom run lamp.yaml --url https://shop.example/products/chair

# Record its responses once, then test it offline (in CI, say).
scrapeloom run lamp.yaml --example --record tests/lamp.fixtures.json
scrapeloom test lamp.yaml --fixtures tests/lamp.fixtures.json

# Check that it still works against the live site.
scrapeloom check lamp.yaml
```

## Definitions on the command line

Every `<definition>` argument is resolved in this order:

| Argument                                    | Read as                                                                                                                          |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `-`                                         | JSON or YAML from standard input                                                                                                 |
| Text starting with `{`                      | Inline JSON                                                                                                                      |
| `curated:<name>`                            | A definition from [`@scrapeloom/definitions`](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md) |
| `curated:*`                                 | Every curated definition (for `validate` and `check`, which take several)                                                        |
| An `http://` or `https://` URL              | Fetched: JSON or YAML by content type or extension, otherwise detected from the content                                          |
| A file path                                 | `.yaml`/`.yml` is YAML, `.json` is JSON, and any other extension is detected from content                                        |
| Text containing a line break (no such file) | Inline YAML                                                                                                                      |
| A bare curated name (no such file)          | The curated definition, e.g. `npm-package`                                                                                       |

Every definition is parsed and validated with [`parseDefinition()`](./definitions.md#writing-definitions-in-yaml) before anything runs, so a broken definition fails with each problem and its line and column (`lamp.yaml:12:7 /extract/fields/price ...`).

A URL is fetched once, without the command's request options (`--header` and the rest apply to the pages the definition reads, not to where it is stored). It works with a shared definition's JSON link from Scrape Weaver, or a raw file in a repository:

```bash
scrapeloom run https://weaver.example.com/api/public/definitions/V1StGXR8_Z5jdHi6.json --url https://news.ycombinator.com/
```

Inline JSON is handy for one-off extractions:

```bash
scrapeloom run '{"name":"title","source":{"type":"html","url":"{+url}"},"extract":{"css":"title"},"example":null}' \
  -i url=https://en.wikipedia.org/wiki/Web_scraping
```

For YAML on the command line, a heredoc on stdin is the easiest:

```bash
scrapeloom run - <<'YAML'
name: top-stories
source:
  type: json
  url: https://hacker-news.firebaseio.com/v0/topstories.json
extract:
  jsonata: "$[[0..4]]"
example: null
YAML
```

## Inputs

`run`, `check` (with a single definition), and `test` take inputs in four ways:

| Option                   | Meaning                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-i, --input key=value`  | One input. The definition's inputs schema sets its type: a property typed `number`, `integer`, `boolean`, `array`, or `object` is parsed as JSON. Anything else stays a string. Repeatable. |
| `-i key:=<json>`         | One input, always parsed as JSON: `-i 'tags:=["a","b"]'`, `-i 'filter:={"inStock":true}'`.                                                                                                  |
| `--inputs <json\|@file>` | All inputs as one JSON object, inline or from a file (`@inputs.json`, `@-` for stdin). `--input` values override its keys.                                                                  |
| `-u, --url <url>`        | A page URL turned into inputs, as `run(definition, { url })` does: through the definition's `urlPattern`, its `url` input, or its source URL template.                                      |
| `--example`              | The definition's own `exampleInputs` (or `exampleUrl`), as health checks use.                                                                                                               |

Inputs are validated against the definition's schema, and its defaults are applied, exactly as in the library. A missing required input fails with `INVALID_INPUT` and lists each problem.

```bash
scrapeloom run hacker-news-top -i limit=5                 # limit is an integer: 5, not "5"
scrapeloom run github-repository --url https://github.com/cli/cli
scrapeloom run wordpress-posts --inputs '{"site":"https://blog.example","perPage":20}'
```

## Requests, fixtures, and timeouts

Every command that fetches takes these options:

| Option                       | Meaning                                                                                                                                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-H, --header 'Name: value'` | A header for every request, merged over the definition's own (per header name). Use it for tokens, cookies, and user agents: `-H "Authorization: Bearer $TOKEN"`. Repeatable.                                  |
| `--timeout <ms>`             | A deadline for the whole command. The definition's per-request `timeout` still applies to each request. For `check`, it is the time limit for each check instead.                                              |
| `--fixtures <file>`          | Answer requests from a [fixture file](./testing.md#fixtures) instead of the network: offline and deterministic. A request without a fixture fails.                                                             |
| `--record <file>`            | Make real requests and record every response to a fixture file, for `--fixtures` and `test`. Request headers are not stored, URLs and secret response headers are redacted, and bodies are stored as received. |

Non-GET requests come from the definition (`request.method`, `request.body`, `graphql` sources). See [Requests](./requests.md#request-bodies-post-forms-graphql). `inspect` also sends them for the page itself, with `-X` and `-d`.

To use an HTTP proxy, recent Node.js versions read `HTTP_PROXY`/`HTTPS_PROXY` when `NODE_USE_ENV_PROXY=1` is set.

## Output and exit codes

Results go to **stdout**. Warnings, progress, and errors go to **stderr**, so `scrapeloom run ... | jq` always gets clean JSON.

| Option                                     | Meaning                                                                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-f, --format json\|compact\|ndjson\|yaml` | Indented JSON (the default), one-line JSON, one line per array item (NDJSON; anything that is not an array is one line), or YAML.                  |
| `-o, --output <file>`                      | Write the result to a file (directories are created) instead of stdout.                                                                            |
| `--json`                                   | For commands that print a human-readable summary (`validate`, `check`, `test`, `inspect`, `definitions`, `find`): the full result as JSON instead. |
| `-q, --quiet`                              | No warnings or progress on stderr. Errors are still printed.                                                                                       |
| `--no-color`                               | No colors. Colors are used only when stdout is a terminal and `NO_COLOR` is unset.                                                                 |
| `-h, --help`                               | Help for a command: `scrapeloom run --help`, or `scrapeloom help run`.                                                                             |

| Exit code | Meaning                                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`       | Success.                                                                                                                                                          |
| `1`       | The work failed: a run error, an invalid definition, a check that is not `ok`, a test whose output differs, no URL match, no RSC data, a bot-protection page, ... |
| `2`       | The command line is wrong: an unknown command or option, a missing argument, a bad option value, or a definition argument that resolves to nothing.               |

Errors carry ScrapeLoom's error code and details:

```text
✗ INVALID_INPUT Invalid inputs for "github-repository"
  input /: Instance does not have required property "owner".
  Pass inputs with -i key=value, --inputs, or --url (--example uses the definition's own).
```

## Commands

### run

```text
scrapeloom run <definition> [options]
```

Runs a definition and prints its output: [`runWithReport()`](./reports.md). Inputs are validated against the definition's inputs schema, and the output against its `output` schema. Warning diagnostics (fallbacks used, missing values, retries, pagination stops) are printed to stderr.

| Option                                      | Meaning                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `-i`, `--inputs`, `-u`, `--example`         | [Inputs](#inputs).                                                                                         |
| `-H`, `--timeout`, `--fixtures`, `--record` | [Requests](#requests-fixtures-and-timeouts).                                                               |
| `--report`                                  | Print the whole run report: `{ data, diagnostics, requests, fields, durationMs }` with per-field coverage. |
| `--trace`                                   | Include the per-field trace (`trace`, at most 5000 entries) in the report. Implies `--report`.             |
| `--stats`                                   | Print a one-line summary to stderr: requests, time, and how many fields were found.                        |
| `--no-validate-output`                      | Skip the `output` JSON Schema check (`validateOutput: false`).                                             |
| `-f`, `-o`                                  | [Output](#output-and-exit-codes).                                                                          |

```bash
scrapeloom run product.yaml --url https://shop.example/p/1
scrapeloom run feed --example --format ndjson | jq -r .title
scrapeloom run product.yaml --url https://shop.example/p/1 --trace | jq '.trace[] | select(.status == "missing")'
```

### validate

```text
scrapeloom validate <definition...> [options]
```

Validates definitions: [`parseDefinition()`](./definitions.md#writing-definitions-in-yaml) and [`validateDefinition()`](./definitions.md). It checks structure, JSONata and JSON Schema syntax, URI templates, URL patterns, and the [format version](./definitions.md). Every problem is reported with its JSON Pointer and, for text, its line and column. Several definitions (and `curated:*`) can be validated at once. Exits 1 if any is invalid.

| Option   | Meaning                                                           |
| -------- | ----------------------------------------------------------------- |
| `--json` | Print `[{ source, valid, name, formatVersion, issues }]` instead. |

```bash
scrapeloom validate scrapers/*.yaml
```

```text
✗ scrapers/lamp.yaml
  scrapers/lamp.yaml:4:9 /source/type "type" must be one of json, html, embedded-json, rsc, xml, text, graphql, sitemap, feed, csv, sse, ical
✓ scrapers/chair.yaml chair · format v1
```

### check

```text
scrapeloom check <definition...> [options]
```

Health-checks definitions against the live site: [`checkScraper()`](./health-checks.md) for one definition, and [`checkScrapers()`](./health-checks.md) for several. Each runs with its `exampleInputs` (or, for a single definition, the given [inputs](#inputs)) and its output is compared with its `example`. The status is `ok`, `degraded`, `broken`, `blocked`, `unreachable`, or `invalid`. A failing check never stops the others. Exits 1 unless every check is `ok`.

| Option                              | Meaning                                                                                                                                         |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `-i`, `--inputs`, `-u`, `--example` | [Inputs](#inputs), for a single definition.                                                                                                     |
| `-m, --mode shape\|subset\|exact`   | How the output is compared with the example. Default `shape`.                                                                                   |
| `--min-coverage <0-1>`              | Degrade the check when a field is found in less than this share of evaluations.                                                                 |
| `--ignore <pointer>`                | An output path the comparison skips (`/items/*/price`). Repeatable.                                                                             |
| `-H, --header`                      | A header for every request. Repeatable.                                                                                                         |
| `--timeout <ms>`                    | The time limit for each check; a check that runs out is `unreachable`. Default: none (each request still has its own timeout, 30 s by default). |
| `--fixtures <file>`                 | Check against recorded responses instead of the live site.                                                                                      |
| `--concurrency <n>`                 | How many checks run at once. Default 4.                                                                                                         |
| `--ignore-diagnostic <code>`        | A diagnostic code that does not degrade a check (`RETRY`, `FALLBACK_USED`, ...). Repeatable.                                                    |
| `--allow-degraded`                  | Exit 0 when every check is `ok` or `degraded`.                                                                                                  |
| `--include-data`                    | Include each check's output in the `--json` result.                                                                                             |
| `--json`                            | Print the check result (one definition) or results (several) as JSON: storable, as from the library.                                            |

```bash
scrapeloom check scrapers/*.yaml --mode subset --min-coverage 0.8
scrapeloom check curated:* --concurrency 8 --json > health.json
```

```text
ok          npm-package 257 ms
            Scraper "npm-package" is ok: the output matches its example (shape)
broken      lamp 412 ms
            Scraper "lamp" is broken: the output does not match its example (1 difference; first: /price is missing (expected 20))
            - /price is missing (expected 20)
1 ok · 1 broken
```

The curated generic definitions (`product`, `feed`, `article`, ...) document themselves with reserved `.example` hosts, so live checks of them report `unreachable`. Check them with `--fixtures`, or with `--url` on a real page.

### test

```text
scrapeloom test <definition> [options]
```

Tests a definition's output against its `example`: [`testScraper()`](./testing.md) from `@scrapeloom/core/testing`. The comparison is `exact` by default. With `--fixtures` the run replays recorded responses, so the test is deterministic and works offline. Exits 1 when the output differs, and lists each difference.

| Option                                      | Meaning                                                                                                                                 |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `-i`, `--inputs`, `-u`, `--example`         | [Inputs](#inputs). Default: the definition's `exampleInputs`/`exampleUrl`.                                                              |
| `-m`, `--min-coverage`, `--ignore`          | As for [check](#check), but the mode defaults to `exact`.                                                                               |
| `-H`, `--timeout`, `--fixtures`, `--record` | [Requests](#requests-fixtures-and-timeouts).                                                                                            |
| `--update`                                  | Write the output into the definition file's `example` instead of comparing (like a snapshot update). YAML comments and layout are kept. |
| `--json`                                    | Print `{ pass, differences, data }`.                                                                                                    |

```bash
scrapeloom run lamp.yaml --example --record tests/lamp.fixtures.json   # once
scrapeloom test lamp.yaml --fixtures tests/lamp.fixtures.json           # in CI
scrapeloom test lamp.yaml --fixtures tests/lamp.fixtures.json --update  # after a deliberate change
```

```text
✗ lamp differs from its example
  - /price is 24.5, expected 20
```

### convert

```text
scrapeloom convert <definition> [options]
```

Converts a definition between JSON and YAML, validating it on the way. Comments in a YAML source are not carried over.

| Option                | Meaning                                    |
| --------------------- | ------------------------------------------ |
| `-t, --to json\|yaml` | The target format. Default: the other one. |
| `-o, --output <file>` | Write to a file instead of stdout.         |

```bash
scrapeloom convert lamp.json > lamp.yaml
scrapeloom convert curated:recipe --to yaml -o recipe.yaml
```

### inspect

```text
scrapeloom inspect <url|file|-> [options]
```

Reports what a page contains and proposes definitions that were run against it: [`inspect()`](./inspect.md). It fetches the URL once, or reads a saved file or stdin. The summary lists what was detected (embedded data, JSON-LD, microdata, RDFa, microformats, Open Graph, lists, tables, pagination, feeds, RSC, route data, linked endpoints, frameworks, JSON arrays), followed by numbered suggestions. Lists and tables are only detected: suggestions read structured data, not [selectors guessed from the markup](./inspect.md#lists-and-tables).

| Option                                      | Meaning                                                                                                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-n, --limit <n>`                           | Maximum number of suggestions. Default 8.                                                                                                                                                            |
| `-e, --fetch-endpoints`                     | Also fetch route-data and linked endpoints (at most 5) and verify suggestions against them (`fetchEndpoints: true`).                                                                                 |
| `-s, --suggestion <n\|name>`                | Print one suggested definition (numbered from 1, or by definition name) instead of the report.                                                                                                       |
| `--save <dir>`                              | Write every suggested definition to `<dir>/<name>.json` (`.yaml` with `--format yaml`).                                                                                                              |
| `-X, --method <method>`                     | The page request's method. Default `GET`, or `POST` with `--data`.                                                                                                                                   |
| `-d, --data <body\|@file>`                  | A request body. JSON becomes a structured `request.body` in the suggestions, and so does form data (with `-H 'Content-Type: application/x-www-form-urlencoded'`). Anything else becomes a text body. |
| `-H`, `--timeout`, `--fixtures`, `--record` | [Requests](#requests-fixtures-and-timeouts).                                                                                                                                                         |
| `--base-url <url>`                          | The URL of a file or stdin, for resolving links and in the suggestions.                                                                                                                              |
| `--content-type <type>`                     | The content type of a file or stdin. Default: detected.                                                                                                                                              |
| `--json`                                    | Print the whole `InspectReport` as JSON.                                                                                                                                                             |
| `-f`, `-o`                                  | [Output](#output-and-exit-codes) for `--suggestion`, `--json`, and `--save`.                                                                                                                         |

```bash
scrapeloom inspect https://news.ycombinator.com/
scrapeloom inspect https://shop.example/p/1 --fetch-endpoints --json | jq '.jsonLd'
scrapeloom inspect https://shop.example/p/1 -s 1 -f yaml > product.yaml
scrapeloom inspect https://api.example/search -d '{"query":"lamps"}' -s 1   # keeps POST and the body
curl -s https://example.com/ | scrapeloom inspect - --base-url https://example.com/
```

```text
200 html https://en.wikipedia.org/wiki/Web_scraping
Web scraping - Wikipedia
text/html; charset=UTF-8

Detected
  embedded data  json-ld
  JSON-LD        Article
  Open Graph     2 properties
  lists          7× div.mw-content-ltr.mw-parser-output > section, …

Suggestions (2)
   1. JSON-LD Article [embedded-json] en-wikipedia-org-article
   2. Page metadata [html] en-wikipedia-org-metadata
```

### embedded

```text
scrapeloom embedded <url|file|-> [options]
```

Lists every embedded structured-data payload in an HTML page, in document order: [`discoverEmbeddedData()`](./definitions.md#embedded-json). This covers JSON-LD, JSON scripts, framework hydration state, JS state assignments, and literal call arguments, all decoded without running scripts. Each candidate's `kind` and `name` tell an `embedded-json` source what to select.

| Option                                                                      | Meaning                                                                                 |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `-k, --kind <kind>`                                                         | Only these kinds: `json-ld`, `next-data`, `nuxt`, `assignment`, `call`, ... Repeatable. |
| `--selector <css>`                                                          | Only inside elements matching a CSS selector.                                           |
| `--attribute <name>`                                                        | Read JSON from this attribute of the `--selector` elements.                             |
| `--variable <name>`                                                         | Read assignments to this variable (`window.__INITIAL_STATE__`). Repeatable.             |
| `--callee <name>`                                                           | Read literal arguments of calls to this function (`dataLayer.push`). Repeatable.        |
| `-H`, `--timeout`, `--fixtures`, `--base-url`, `--content-type`, `-f`, `-o` | As for [inspect](#inspect).                                                             |

```bash
scrapeloom embedded https://shop.example/p/1 --kind json-ld --format yaml
scrapeloom embedded saved.html --variable window.__INITIAL_STATE__ | jq '.[0].value'
```

### metadata

```text
scrapeloom metadata <url|file|-> [options]
```

Extracts page metadata with [`extractPageMetadata()`](./definitions.md#data-references-from): the title, meta tags, canonical URL, language, Open Graph, Twitter cards, feeds and other links, JSON-LD, and microdata. Takes `-H`, `--timeout`, `--fixtures`, `--base-url`, `--content-type`, `-f`, and `-o`, as for [inspect](#inspect).

```bash
scrapeloom metadata https://en.wikipedia.org/wiki/Web_scraping | jq '{title, canonical, lang}'
```

### flight

```text
scrapeloom flight <url|file|-> [options]
```

Decodes React Server Components data with [`parseFlight()`](./definitions.md#rsc). It reads a Next.js App Router page (`self.__next_f.push`) or a standalone `text/x-component` response, and prints `{ root, chunks, elements, props }`. Exits 1 when there is no Flight data.

| Option                                                                      | Meaning                                              |
| --------------------------------------------------------------------------- | ---------------------------------------------------- |
| `--select <part>`                                                           | Print only `root`, `chunks`, `elements`, or `props`. |
| `-H`, `--timeout`, `--fixtures`, `--base-url`, `--content-type`, `-f`, `-o` | As for [inspect](#inspect).                          |

```bash
scrapeloom flight https://nextjs.example/products --select props --format ndjson | grep price
```

### bot-check

```text
scrapeloom bot-check <url|file|-> [options]
```

Detects bot-protection block and challenge pages with [`detectBotProtection()`](./requests.md). It recognizes Cloudflare, Akamai, DataDome, PerimeterX/HUMAN, Imperva, AWS WAF, Kasada, Sucuri, F5, Vercel, Anubis, and Wordfence, plus unidentified captcha pages, from the status, headers, and body. Prints the detection `{ provider, reason }` (or `null`). Exits 1 when the page is a block page, so it can gate a script.

| Option                                                                      | Meaning                                                                                   |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `--status <code>`                                                           | The response status of a file or stdin. Default 200. Give its response headers with `-H`. |
| `-H`, `--timeout`, `--fixtures`, `--base-url`, `--content-type`, `-f`, `-o` | As for [inspect](#inspect).                                                               |

```bash
scrapeloom bot-check https://shop.example/ -q && scrapeloom run product.yaml --url https://shop.example/p/1
scrapeloom bot-check blocked.html --status 403 -H 'cf-mitigated: challenge'
```

### definitions

```text
scrapeloom definitions [list | show <name>] [options]
```

Lists the [curated definitions](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md) with their category and inputs (a `?` marks an optional input), or prints one.

| Option                  | Meaning                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `-c, --category <name>` | Only one category: `api`, `commerce`, `content`, `jobs`, `media`, `social`, `web`. |
| `--json`                | Print the catalog entries as JSON.                                                 |
| `-f`, `-o`              | [Output](#output-and-exit-codes) for `show` (and `--json`).                        |

```bash
scrapeloom definitions --category api
scrapeloom definitions show recipe --format yaml > recipe.yaml   # a starting point for your own
```

### find

```text
scrapeloom find <url> [options]
```

Finds the curated definitions that accept a URL, with the inputs each would run with: `findDefinitions()` from `@scrapeloom/definitions`. Site-specific definitions match by `urlPattern` or source URL template. The generic ones, which take any page URL, are only counted unless you pass `--all`. Exits 1 when nothing matches.

| Option      | Meaning                                                           |
| ----------- | ----------------------------------------------------------------- |
| `-a, --all` | Also list the generic definitions. `--json` always includes them. |
| `--json`    | Print `[{ name, match, inputs }]`.                                |

```bash
scrapeloom find https://github.com/cli/cli        # github-repository (pattern) {"repo":"cli","owner":"cli"}
```

### match

```text
scrapeloom match <definition> <url> [options]
```

Shows the inputs a definition takes from a page URL, as `run --url` computes them: [`matchDefinitionUrl()`](./definitions.md#running-with-a-url). Prints `{ inputs, match }`, where `match` is `pattern`, `input`, or `template`. Exits 1 when the URL does not match. Takes `-f` and `-o`.

```bash
scrapeloom match github-repository https://github.com/cli/cli/tree/trunk
```

### template

```text
scrapeloom template <template> [options]
```

Expands an [RFC 6570](./standards.md#rfc-6570-uri-template) URI template, as source URLs are expanded: [`expandUriTemplate()`](./standards.md#rfc-6570-uri-template). All four levels are supported: `{var}`, `{+path}`, `{#fragment}`, `{.ext}`, `{/segments}`, `{;params}`, `{?query}`, `{&more}`, prefixes (`{var:3}`), and explode (`{list*}`).

| Option                 | Meaning                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `-v, --var key=value`  | A variable, as a string. `key:=<json>` passes numbers, arrays, and objects. Repeatable.       |
| `--vars <json\|@file>` | All variables as a JSON object. `--var` values override its keys.                             |
| `--variables`          | Print the template's variable names (`parseUriTemplate().variables`) instead of expanding it. |

```bash
scrapeloom template 'https://api.example/items{?page,tags*}' -v page=2 -v 'tags:=["a","b"]'
# https://api.example/items?page=2&tags=a&tags=b
```

### link-header

```text
scrapeloom link-header <value> [options]
```

Parses an HTTP `Link` header (RFC 8288) into `[{ href, rel, type?, title?, ... }]` with [`parseLinkHeader()`](./definitions.md#link-objects). These are the links `from: "response"` and `next` pagination read.

| Option             | Meaning                                         |
| ------------------ | ----------------------------------------------- |
| `--base-url <url>` | Resolve relative link targets against this URL. |
| `-f`, `-o`         | [Output](#output-and-exit-codes).               |

```bash
scrapeloom link-header "$(curl -sI https://api.github.com/repos/cli/cli/issues | grep -i '^link:' | cut -d' ' -f2-)"
```

### schema

```text
scrapeloom schema [-o <file>]
```

Prints the published JSON Schema of the definition format (`@scrapeloom/core/schema.json`), for editors and validators. Definitions point at it with `$schema`.

```bash
scrapeloom schema -o .vscode/scraper-definition.schema.json
```

## Library equivalents

| Library                                                                  | Command                                   |
| ------------------------------------------------------------------------ | ----------------------------------------- |
| `run()`, `runWithReport()`                                               | `run` (`--report`, `--trace`)             |
| `validateDefinition()`, `parseDefinition()`, `definitionFormatVersion()` | `validate`                                |
| `checkScraper()`, `checkScrapers()`                                      | `check`                                   |
| `testScraper()`, `assertScraper()`                                       | `test`                                    |
| `recordFetch()` + `saveFixtures()`, `loadFixtures()` + `replayFetch()`   | `--record <file>`, `--fixtures <file>`    |
| `inspect()`                                                              | `inspect`                                 |
| `discoverEmbeddedData()`                                                 | `embedded`                                |
| `extractPageMetadata()`                                                  | `metadata`                                |
| `parseFlight()`                                                          | `flight`                                  |
| `detectBotProtection()`                                                  | `bot-check`                               |
| `matchDefinitionUrl()`, `inputsFromUrl()`                                | `match`, and `run --url`                  |
| `expandUriTemplate()`, `parseUriTemplate()`                              | `template` (`--variables`)                |
| `parseLinkHeader()`                                                      | `link-header`                             |
| `catalog`, `getDefinition()`, `findDefinitions()`                        | `definitions`, `definitions show`, `find` |
| `@scrapeloom/core/schema.json`                                           | `schema`                                  |

`defineScraper()` only adds TypeScript types, so it has no command.

## Recipes

**A nightly health check.** `check` exits 1 when anything is not `ok`, and `--json` gives results you can store or alert on:

```bash
scrapeloom check scrapers/*.yaml --json > "health/$(date +%F).json" || notify-team "scrapers need attention"
```

**Snapshot tests in CI.** Record fixtures once and commit them; `test` then runs offline:

```bash
for definition in scrapers/*.yaml; do
  scrapeloom test "$definition" --fixtures "tests/$(basename "$definition" .yaml).fixtures.json" || exit 1
done
```

**From a page to a working definition.** Inspect a page, start from a verified suggestion, and use the trace to see which fields miss:

```bash
scrapeloom inspect https://shop.example/p/1 -s 1 -f yaml > product.yaml
$EDITOR product.yaml
scrapeloom run product.yaml --url https://shop.example/p/2 --trace -q \
  | jq '.fields[] | select(.coverage < 1)'
```

**A POST API.** Inspect it with its body, and the suggestions repeat the same request:

```bash
scrapeloom inspect https://api.example/search -d '{"query":"lamps","page":1}' -s 1 > search.json
scrapeloom run search.json
```

**Crawl a list of URLs.**

```bash
while read -r url; do scrapeloom run product.yaml --url "$url" -f compact; done < urls.txt > products.ndjson
```

## Environment variables

| Variable                                          | Effect                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------------- |
| `NO_COLOR`                                        | Never color output.                                                        |
| `FORCE_COLOR`                                     | Color output even when stdout is not a terminal (`FORCE_COLOR=0` doesn't). |
| `SCRAPELOOM_DEBUG`                                | Print the stack trace of unexpected (non-ScrapeLoom) errors.               |
| `NODE_USE_ENV_PROXY`, `HTTP(S)_PROXY`, `NO_PROXY` | Route requests through a proxy (Node.js's built-in support).               |

## Using the CLI from code

`@scrapeloom/cli` also exports `main(argv, io)`, which runs a command in-process and returns its exit code. `io` provides stdout, stderr, stdin, the file system, and `fetch`, so you can embed the CLI or test scripts that drive it. For everything else, use [`@scrapeloom/core`](https://github.com/andrewkucz/scrapeloom/blob/main/packages/core/README.md) directly.

```ts
import { main, processIo } from "@scrapeloom/cli";

const code = await main(["run", "npm-package", "-i", "name=left-pad"], processIo());
```
