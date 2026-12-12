# Run reports, coverage, and tracing

`runWithReport()` runs a definition like `run()`, and also tells you **how** the data was found: which requests were made, which values were missing or defaulted, which fallbacks fired, and how complete each field was across a list.

```ts
import { runWithReport } from "@scrapeloom/core";

const report = await runWithReport(definition, { inputs, trace: true });

report.data; // same as run()
report.diagnostics; // non-fatal observations
report.requests; // one record per logical request (redacted)
report.fields; // per-field coverage
report.trace; // per-field evaluation log (with trace: true)
report.durationMs;
```

It accepts the same options as `run()`, including `schema` (the typing is the same), plus `trace`.

## Field coverage (`fields`)

Each output field gets one entry. List items share a **field path**: `items[].price` covers `items[0].price`, `items[1].price`, and so on. That makes coverage the natural health metric for a scraper: if `price` is suddenly found on 3 of 40 products, the site changed.

```json
[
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
    "fallbacks": 1,
    "coverage": 0.667
  },
  {
    "path": "[].currency",
    "total": 3,
    "found": 0,
    "missing": 0,
    "defaulted": 3,
    "omitted": 0,
    "fallbacks": 0,
    "coverage": 0
  }
]
```

| Counter     | Meaning                                                                                 |
| ----------- | --------------------------------------------------------------------------------------- |
| `total`     | How many times the field was evaluated (once per list item, per page).                  |
| `found`     | A value was found in the document.                                                      |
| `missing`   | The result was missing and became `null` (or `[]`).                                     |
| `defaulted` | The field's `default` was used.                                                         |
| `omitted`   | `missing: "omit"` removed the key.                                                      |
| `fallbacks` | A `first` alternative other than the first produced the value. Early warning for drift. |
| `coverage`  | `found / total`.                                                                        |

Fields inside `follow`ed documents and nested objects get paths too: `[].detail.title`. Coverage is collected only by `runWithReport()`; `run()` skips the bookkeeping.

### Monitoring with coverage

```ts
const report = await runWithReport(productList, { inputs });
const degraded = report.fields.filter((field) => field.coverage < 0.9 && field.omitted === 0);
if (degraded.length > 0) {
  alert(
    `productList degraded: ${degraded.map((f) => `${f.path} ${Math.round(f.coverage * 100)}%`).join(", ")}`,
  );
}
const drifting = report.fields.filter((field) => field.fallbacks > 0);
```

For CI, `testScraper(definition, { minCoverage: 0.9 })` turns the same check into a test failure; see [Testing](./testing.md).

## Tracing (`trace: true`)

With `trace: true`, every field evaluation is recorded, in evaluation order:

```json
{
  "path": "$[1].price",
  "extractor": "first",
  "status": "found",
  "fallback": 1,
  "url": "https://shop.example/",
  "page": 1,
  "preview": "2"
}
```

| Property      | Meaning                                                                             |
| ------------- | ----------------------------------------------------------------------------------- |
| `path`        | The concrete extraction path, e.g. `$.items[3].price`.                              |
| `extractor`   | The field's extractor kind (`css`, `jsonata`, `first`, `follow`, ... or `context`). |
| `status`      | `found`, `missing`, `default`, or `omitted`.                                        |
| `fallback`    | Which `first` alternative won, when it was not the first.                           |
| `url`, `page` | The (redacted) document the field was read from, and its page number.               |
| `preview`     | Compact JSON of the value, at most 120 characters (absent for omitted fields).      |

The trace keeps at most 5000 entries; beyond that, `traceTruncated` is `true`. Use it to answer "why is this field `null`?": find the entry, check `url`, `page`, and `extractor`, and compare against [`inspect()`](./inspect.md) output for the same page.

## Diagnostics

| Code                   | Level   | Meaning                                                                                                           |
| ---------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `MISSING_VALUE`        | info    | A value was missing and became `null`/`[]`.                                                                       |
| `DEFAULT_USED`         | info    | A `default` was used.                                                                                             |
| `FALLBACK_USED`        | info    | A `first` alternative other than the first was used.                                                              |
| `UNPARSABLE_VALUE`     | warning | A parse transform (`number`, `date`, ...) could not parse its input, or a `follow` target was not an http(s) URL. |
| `CANDIDATE_SKIPPED`    | warning | An embedded payload looked like data but was malformed.                                                           |
| `PAGINATION_STOPPED`   | info    | Why pagination stopped (empty page, `stopWhen`, no next link, repeat, `maxPages`).                                |
| `RETRY`                | info    | A request was retried (with the reason and the delay).                                                            |
| `GRAPHQL_ERRORS`       | warning | A GraphQL response had partial data and errors.                                                                   |
| `SITEMAP_SKIPPED`      | warning | A child sitemap failed and was skipped.                                                                           |
| `LIMIT_REACHED`        | warning | A soft limit (such as `maxSitemaps`) stopped work early.                                                          |
| `CREDENTIALS_WITHHELD` | info    | Sensitive headers were not sent to a URL taken from page content on another origin.                               |
| `STREAM_STOPPED`       | info    | An `sse` source stopped reading at `maxEvents`, an `until` event, or the `done` sentinel.                         |
| `STREAM_INCOMPLETE`    | warning | An `sse` source was cut short by the request timeout, the 50 MB cap, or a connection error; earlier events kept.  |
| `STREAM_UNTERMINATED`  | info    | An event stream ended without a blank line after its last event; the event was kept.                              |

At most 1000 diagnostics are kept per run.

## Request log

Each logical request (retries are folded in) is recorded as `{ method, url, finalUrl, status, attempts, durationMs, error? }`, with URLs redacted. Responses shared within a run are logged once.
