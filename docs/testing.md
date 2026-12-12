# Testing definitions

Scrapers break when sites change. `@scrapeloom/core/testing` makes every definition testable offline, deterministically, and with almost no test code. It uses the `example` each definition already has as the expected output.

```ts
import { assertScraper, loadFixtures } from "@scrapeloom/core/testing";
import { test } from "vitest"; // or node:test, jest, ...
import product from "./definitions/product.json" with { type: "json" };

test("product", async () => {
  await assertScraper(product, { fixtures: await loadFixtures("fixtures/product.json") });
});
```

`assertScraper` runs the definition with `exampleInputs` (and/or `exampleUrl`), against recorded responses, and fails with a readable list of differences:

```text
ScraperTestError: Scraper "product" does not match its example (2 differences):
  - /price is missing (expected 5)
  - /tags is empty, expected items like "new"
```

The testing helpers live in a separate entry point (`@scrapeloom/core/testing`), so the main entry stays free of Node-only code. `saveFixtures` and `loadFixtures` use `node:fs`; everything else runs anywhere `fetch` does.

## The workflow

1. **Write the definition** with an `example` and `exampleInputs` (use [`inspect()`](./inspect.md) to get a head start).
2. **Record fixtures** from the live site, once:

   ```ts
   import { run } from "@scrapeloom/core";
   import { recordFetch, saveFixtures } from "@scrapeloom/core/testing";

   const recorder = recordFetch();
   const output = await run(product, { inputs: product.exampleInputs, fetch: recorder.fetch });
   await saveFixtures("fixtures/product.json", recorder.fixtures());
   console.log(JSON.stringify(output, null, 2)); // paste into "example" (or keep your hand-written one)
   ```

3. **Test offline** with `assertScraper` / `testScraper`, in CI, on every change.
4. **Re-record** when the site changes or the definition starts making different requests. An unmatched request fails clearly: `No fixture for GET https://… Re-record the fixtures if the definition changed.`

Fixture tests catch definition regressions. To catch site changes early, run a live canary on a schedule with [`checkScraper()`](./health-checks.md) from the main entry point: it runs the same comparison against the real site and returns a JSON status (`ok`, `degraded`, `broken`, `blocked`, `unreachable`, `invalid`) instead of throwing, so you can store it, alert on it, or serve it from a health endpoint.

## Comparison modes

| `mode`            | Passes when                                                                                                                                                                                                                    | Use for                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `shape` (default) | Every example key is present, not missing where the example has a value, of the same JSON type; no extra keys; arrays the example shows as non-empty are non-empty. Values may differ. `null` in the example accepts anything. | Live canaries, where prices and dates change. |
| `subset`          | Every value in the example is present and equal; extra keys and longer arrays are fine.                                                                                                                                        | Pinning a few important values.               |
| `exact`           | Deep equality.                                                                                                                                                                                                                 | Fixture tests (the example _is_ the output).  |

Array items are compared index by index, up to the shorter array (`exact` also requires equal lengths).

Options:

| Option          | Description                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `fixtures`      | Recorded responses to replay. Alternatively pass `fetch`.                                             |
| `inputs`, `url` | Default (when neither is given): the definition's `exampleInputs` and `exampleUrl`.                   |
| `mode`          | `shape`, `subset`, or `exact`.                                                                        |
| `ignore`        | JSON Pointers to skip, with `*` wildcards: `["/updatedAt", "/items/*/price"]`.                        |
| `minCoverage`   | Fail when any field's [coverage](./reports.md#field-coverage-fields) is below this ratio, e.g. `0.9`. |
| anything else   | Passed to `runWithReport()` (`fetchOptions`, ...).                                                    |

`testScraper` returns `{ pass, differences, data, report, error? }` and never throws for scraping failures; they are reported as an `error` difference. `assertScraper` throws a `ScraperTestError` when `pass` is false.

```ts
const result = await testScraper(definition, { fixtures, minCoverage: 0.95 });
for (const difference of result.differences)
  console.log(difference.kind, difference.path, difference.message);
// kinds: missing, extra, type, value, empty, length, coverage, schema, error
```

`compareWithExample(example, actual, { mode, ignore })` and `formatDifferences(differences)` are exported for custom assertions. The comparison itself is pure and shared with `checkScraper()`.

## Output schemas

When a definition has an [`output` schema](./definitions.md#output), `testScraper` and `assertScraper` check it twice:

- **The run** validates its result against `output`, like every run. A result that fails is an `error` difference (`INVALID_OUTPUT`).
- **The example** must satisfy `output` too, since it documents that output. Each failure is a `schema` difference at the example's JSON Pointer: `The example does not match "output" at /price: Instance type "string" is invalid. Expected "number".` When you trim a long example, keep it valid against the schema (`minItems`, `required`, ...).

`validateDefinition()` does not compare `example` with `output`, so a stale example never stops a definition from running, and the update script below can always regenerate it. Pass `validateOutput: false` to skip both checks.

## Fixtures

`recordFetch(fetch?)` wraps a fetch implementation (default `globalThis.fetch`) and records each response. `replayFetch(fixtures, { unmatched? })` serves them back. A fixture file looks like this:

```json
{
  "version": 1,
  "fixtures": [
    {
      "request": { "method": "GET", "url": "https://api.example/items?api_key=REDACTED&page=1" },
      "response": {
        "status": 200,
        "headers": { "content-type": "application/json" },
        "body": "{\"items\":[1,2]}"
      }
    }
  ]
}
```

- **Matching** is on method, **redacted** URL, and (for requests with a body) the SHA-256 of the body. A fixture recorded with one API key therefore replays with any other. GraphQL requests to the same URL with different variables are told apart.
- **Secrets are not recorded in URLs or headers:** URLs are redacted with the same rules as error messages (including secret-named keys inside JSON-valued query parameters), request headers are not stored, request bodies are stored only as a hash (FormData by its entries, Blobs by their bytes; streams are not hashed), secret response headers (`set-cookie`, ...) are masked, and URL-valued response headers (`Location`, `Content-Location`, `Link`, `Refresh`) are redacted. Response **bodies** are stored as received, so review fixtures before committing them if a site echoes tokens or personal data.
- Binary bodies are stored as `bodyBase64`. Redirect targets are stored as `response.url`.
- Several fixtures for the same request are served in order, and the last one repeats (for polling endpoints).
- `unmatched: "404"` answers unknown requests with an empty 404 instead of failing. That's useful for optional named sources.

Fixtures are plain JSON, so you can also write small ones by hand. That's what `@scrapeloom/definitions` does: it keeps fixtures short and representative.

## Keeping examples in sync

When a definition changes on purpose, regenerate its example from the fixtures (like updating a snapshot) and review the diff. `@scrapeloom/definitions` has a script for this:

```sh
vp run update:examples product   # in packages/definitions
```

It runs `run(definition, { fetch: replayFetch(fixtures), inputs: exampleInputs })` and writes the output into `example`. The test suite then asserts `mode: "exact"`, so the published examples are always the definitions' real output.
