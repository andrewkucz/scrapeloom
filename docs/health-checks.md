# Health checks

Sites change, and a scraper that worked yesterday can quietly start returning `null`s today. `checkScraper()` answers one question in production code: **is this definition still working against the live site right now?**

```ts
import { checkScraper } from "@scrapeloom/core";

const result = await checkScraper(product, { minCoverage: 0.9, timeout: 30_000 });
if (result.status !== "ok") alert(`${result.scraper}: ${result.message}`);
await db.insert("scraper_checks", result); // plain JSON
```

It runs the definition with its own `exampleInputs` / `exampleUrl`, compares the output with its `example` (in `shape` mode by default, so changing prices and dates don't matter), and condenses everything into one result with a **status**. It is exported from the main entry point and uses no Node-only APIs, so it also runs in edge runtimes and serverless functions.

`checkScraper()` **never throws for scraping failures**: a blocked request, a DNS failure, or an invalid definition becomes a status and a serialized `error`. Only cancellation through `signal` rejects.

## Statuses

From best to worst:

| `status`      | Meaning                                                                       | Caused by                                                                                                                                                                                                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok`          | The definition works: the output matches the example.                         | A successful run, no differences, no warnings, coverage at or above `minCoverage`.                                                                                                                                                                                                                                |
| `degraded`    | The output still matches, but something is slipping.                          | A field's [coverage](./reports.md#field-coverage-fields) below `minCoverage`, or a warning diagnostic (`UNPARSABLE_VALUE`, `CANDIDATE_SKIPPED`, `GRAPHQL_ERRORS`, `SITEMAP_SKIPPED`, `LIMIT_REACHED`) not in `ignoreDiagnostics`.                                                                                 |
| `broken`      | The site or the definition changed: the output no longer matches.             | Example differences (`missing`, `type`, `extra`, `empty`, ...); error codes `PARSE_FAILED`, `DATA_NOT_FOUND`, `UNSUPPORTED_CONTENT_TYPE`, `GRAPHQL_ERROR`, extraction errors, `INVALID_OUTPUT` (the definition's `output` schema rejected the result), `LIMIT_EXCEEDED`, `REQUEST_LIMIT_EXCEEDED`; any other 4xx. |
| `blocked`     | The site refused the client. The definition may be fine.                      | `BOT_PROTECTION` (with `botProtection: { provider, reason }`); `HTTP_ERROR` 401, 403, or 429.                                                                                                                                                                                                                     |
| `unreachable` | The site could not be reached. Usually transient.                             | `NETWORK_ERROR` (DNS, connection refused, TLS), `TIMEOUT`, `ABORTED` by the check's own `timeout`; `HTTP_ERROR` 5xx or 408.                                                                                                                                                                                       |
| `invalid`     | The check could not run as configured. Fix the definition or the environment. | `INVALID_DEFINITION`, `INVALID_INPUT` (e.g. no `exampleInputs` for required inputs), `INVALID_TEMPLATE`, `TEMPLATE_EXPANSION_FAILED`, `INVALID_URL`, `UNSUPPORTED_PROTOCOL`, `OPTIONAL_DEPENDENCY_MISSING`, no `fetch` available.                                                                                 |

Bot protection is checked before the HTTP status, so a Cloudflare challenge served with a 503 is `blocked`, not `unreachable`. A definition with `request.detectBotProtection: false` sees block pages as ordinary responses, which then usually show up as `broken`.

A rule of thumb for alerting: `broken` and `invalid` need a person to update the definition; `blocked` needs a change of client (proxy, headers, credentials, rate); `unreachable` and `degraded` are worth alerting on only when they persist.

## The result

The result is plain JSON: store it in a database, return it from a health endpoint, or log it. Error messages, URLs, and the request log are [redacted](./requests.md) like every other ScrapeLoom output, so API keys in query strings or user info never appear.

```json
{
  "scraper": "product-list",
  "status": "degraded",
  "message": "Scraper \"product-list\" is degraded: 1 field below coverage 0.9 ([].price 0.667); 1 warning (UNPARSABLE_VALUE)",
  "checkedAt": "2026-12-12T15:38:14.906Z",
  "durationMs": 29,
  "mode": "shape",
  "differences": [
    {
      "path": "[].price",
      "kind": "coverage",
      "expected": 0.9,
      "actual": 0.667,
      "message": "Field [].price was found in 2/3 evaluations (coverage 0.667 < 0.9)"
    }
  ],
  "coverage": {
    "min": 0.667,
    "overall": 0.833,
    "fields": [
      {
        "path": "[].name",
        "total": 3,
        "found": 3,
        "missing": 0,
        "defaulted": 0,
        "omitted": 0,
        "fallbacks": 0,
        "coverage": 1
      },
      {
        "path": "[].price",
        "total": 3,
        "found": 2,
        "missing": 1,
        "defaulted": 0,
        "omitted": 0,
        "fallbacks": 0,
        "coverage": 0.667
      }
    ]
  },
  "warnings": [
    {
      "level": "warning",
      "code": "UNPARSABLE_VALUE",
      "message": "Transform \"number\" could not parse \"ten\"; treating as missing",
      "path": "$[1].price",
      "url": "https://shop.example/products"
    }
  ],
  "requests": [
    {
      "method": "GET",
      "url": "https://shop.example/products",
      "attempts": 1,
      "durationMs": 2,
      "status": 200,
      "finalUrl": "https://shop.example/products"
    }
  ]
}
```

| Property        | Description                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scraper`       | The definition's `name`.                                                                                                                            |
| `status`        | See [Statuses](#statuses).                                                                                                                          |
| `message`       | A one-line summary, suitable for an alert.                                                                                                          |
| `checkedAt`     | ISO 8601 time the check started.                                                                                                                    |
| `durationMs`    | How long the check took.                                                                                                                            |
| `mode`          | The comparison mode used.                                                                                                                           |
| `differences`   | Differences from the example, as in [`testScraper`](./testing.md#comparison-modes), including `coverage` ones. Empty when the run failed.           |
| `coverage`      | When the run completed: `min` and `overall` coverage (0–1, `null` without fields) and the per-field [`fields`](./reports.md#field-coverage-fields). |
| `warnings`      | When the run completed: the warning diagnostics that count towards `degraded`.                                                                      |
| `requests`      | When the run completed: the [request log](./reports.md#request-log).                                                                                |
| `botProtection` | `blocked` by a recognized vendor only: `{ provider, reason }`, as returned by `detectBotProtection()`.                                              |
| `error`         | When the run failed: `{ name, code, message, status?, url?, path? }`. The `cause` chain is not included.                                            |
| `data`          | The output, with `includeData: true` only.                                                                                                          |

A blocked check looks like this:

```json
{
  "scraper": "product-list",
  "status": "blocked",
  "message": "Scraper \"product-list\" is blocked: Request to https://shop.example/products was blocked by cloudflare bot protection (HTTP 403): Cloudflare challenge page (<title>Just a moment...</title>), Ray ID 8f1e2d3c4b5a6978",
  "checkedAt": "2026-12-12T15:38:14.935Z",
  "durationMs": 1,
  "mode": "shape",
  "differences": [],
  "botProtection": {
    "provider": "cloudflare",
    "reason": "Cloudflare challenge page (<title>Just a moment...</title>), Ray ID 8f1e2d3c4b5a6978"
  },
  "error": {
    "name": "ScraperFetchError",
    "code": "BOT_PROTECTION",
    "message": "Request to https://shop.example/products was blocked by cloudflare bot protection (HTTP 403): Cloudflare challenge page (<title>Just a moment...</title>), Ray ID 8f1e2d3c4b5a6978",
    "status": 403,
    "url": "https://shop.example/products"
  }
}
```

## Options

| Option              | Description                                                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inputs`, `url`     | Default (when neither is given): the definition's `exampleInputs` and `exampleUrl`.                                                                                                                                               |
| `mode`              | `shape` (default), `subset`, or `exact`; see [comparison modes](./testing.md#comparison-modes). `shape` is the right choice against a live site.                                                                                  |
| `ignore`            | JSON Pointers to skip, with `*` wildcards: `["/updatedAt", "/items/*/price"]`.                                                                                                                                                    |
| `minCoverage`       | `degraded` when any field's coverage is below this ratio, e.g. `0.9`. Without it, coverage is reported but never degrades the status.                                                                                             |
| `ignoreDiagnostics` | Warning codes that should not cause `degraded`, e.g. `["LIMIT_REACHED"]` for a crawl that always hits its limit.                                                                                                                  |
| `timeout`           | Milliseconds for the whole check (all requests, pagination, and follows). When exceeded, in-flight requests are aborted and the result is `unreachable` with code `TIMEOUT`. Per-request timeouts still come from the definition. |
| `signal`            | An `AbortSignal` that cancels the check. Cancellation rejects with the signal's reason instead of returning a result.                                                                                                             |
| `includeData`       | Include the output as `data`. Off by default, to keep stored results small.                                                                                                                                                       |
| `fetch`             | A custom `fetch`: a proxy, a cache, or `replayFetch(fixtures)` from `@scrapeloom/core/testing`.                                                                                                                                   |
| `fetchOptions`      | `RequestInit` merged over every request, as in `run()`.                                                                                                                                                                           |

## Checking many definitions

`checkScrapers(definitions, options)` checks a list with bounded concurrency (`concurrency`, default 4) and returns the results in the same order. Each definition runs with its own example inputs; the other options apply to every check.

```ts
import { checkScrapers } from "@scrapeloom/core";
import { definitions } from "@scrapeloom/definitions";

const results = await checkScrapers(Object.values(definitions), {
  concurrency: 2,
  timeout: 60_000,
});
const failing = results.filter((result) => result.status !== "ok");
```

## A health endpoint

```ts
import { checkScrapers } from "@scrapeloom/core";

export async function GET(request: Request) {
  const results = await checkScrapers([product, productList], {
    timeout: 20_000,
    signal: request.signal,
  });
  const healthy = results.every((result) => result.status === "ok" || result.status === "degraded");
  return Response.json(results, { status: healthy ? 200 : 503 });
}
```

## Health checks and tests

`checkScraper()` and [`testScraper()`](./testing.md) share the same comparison. Use `testScraper` / `assertScraper` with recorded fixtures in CI to catch definition regressions, and `checkScraper` against the live site, on a schedule, to catch site changes. To exercise a check offline, pass `fetch: replayFetch(fixtures)`.
