# Requests, headers, and authentication

Every HTTP request a definition makes is described **in the definition**, as JSON: method, headers, body, timeouts, retries, status handling, and the static `RequestInit` options `fetch` accepts. Values that change per run, such as tokens or user agents, come from **inputs** through JSONata, so they never need to be hard-coded.

Contents:

1. [Where request settings go](#where-request-settings-go)
2. [Static headers and fetch options](#static-headers-and-fetch-options)
3. [Headers computed from inputs (auth tokens)](#headers-computed-from-inputs-auth-tokens)
4. [Request bodies (POST, forms, GraphQL)](#request-bodies-post-forms-graphql)
5. [Timeouts, retries, and status codes](#timeouts-retries-and-status-codes)
6. [Runtime `fetchOptions` and custom `fetch`](#runtime-fetchoptions-and-custom-fetch)
7. [Merge order](#merge-order)
8. [Secrets](#secrets)

## Where request settings go

| Location                 | Applies to                                                                  |
| ------------------------ | --------------------------------------------------------------------------- |
| top-level `request`      | **Every** request: the primary source, named sources, `follow`, pagination. |
| `source.request`         | The primary source (all its pages).                                         |
| `sources.<name>.request` | One named source.                                                           |
| `follow.request`         | Documents fetched by one `follow` extractor.                                |
| runtime `fetchOptions`   | Every request of one `run()` call (not part of the definition).             |

A source's `request` is merged over the top-level one: **headers merge per name** (case-insensitively; the source wins), and every other field (`timeout`, `retry`, `acceptStatus`, ...) is replaced.

## Static headers and fetch options

```json
{
  "name": "catalog",
  "request": {
    "headers": {
      "User-Agent": "acme-catalog-bot/2.0 (+https://acme.example/bot)",
      "Accept-Language": "en-US,en;q=0.8"
    },
    "redirect": "follow",
    "referrerPolicy": "no-referrer",
    "cache": "no-store",
    "timeout": 15000,
    "retry": 2
  },
  "source": {
    "type": "json",
    "url": "https://api.acme.example/v2/products{?page}",
    "request": { "headers": { "Accept": "application/vnd.acme.v2+json" } },
    "pagination": { "type": "increment", "variable": "page" }
  },
  "extract": { "path": "/products" },
  "example": [{ "id": 1, "name": "Anvil" }]
}
```

All of the JSON-serializable `RequestInit` options are supported and passed through to `fetch`: `method`, `headers`, `redirect`, `credentials`, `cache`, `mode`, `referrer`, `referrerPolicy`, `integrity`, `keepalive`, `priority`. Options that are not JSON (`signal`, a `dispatcher`/agent, streaming bodies) belong in runtime [`fetchOptions` or a custom `fetch`](#runtime-fetchoptions-and-custom-fetch).

A default `Accept` header is set per source type (`application/json` for `json`, `text/html` for `html`, `text/x-component` for standalone `rsc`, ...). No `User-Agent` is set by default, so the runtime's default is used.

## Headers computed from inputs (auth tokens)

A header value can be `{ "jsonata": "..." }`. It is evaluated against the **template variables**: the validated inputs, the source's `variables`, and the pagination variable (`$inputs` and `$page` are bound too). If the result is missing, the header is **not sent**, which makes optional credentials easy:

```json
{
  "name": "github-repo",
  "inputs": {
    "type": "object",
    "properties": {
      "owner": { "type": "string" },
      "repo": { "type": "string" },
      "token": { "type": "string", "description": "Optional; raises rate limits" }
    },
    "required": ["owner", "repo"]
  },
  "request": {
    "headers": {
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "my-app",
      "Authorization": { "jsonata": "token ? 'Bearer ' & token" }
    }
  },
  "source": { "type": "json", "url": "https://api.github.com/repos/{owner}/{repo}" },
  "extract": { "fields": { "stars": { "path": "/stargazers_count" } } },
  "example": { "stars": 1420 },
  "exampleInputs": { "owner": "octo-org", "repo": "hello-world" }
}
```

```ts
await run(githubRepo, {
  inputs: { owner: "octo-org", repo: "hello-world", token: process.env.GITHUB_TOKEN },
});
```

Other patterns:

| Need                     | Header value                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------- |
| API key header           | `"X-Api-Key": { "jsonata": "apiKey" }`                                              |
| HTTP Basic auth          | `"Authorization": { "jsonata": "'Basic ' & $base64encode(user & ':' & password)" }` |
| Cookie from an input     | `"Cookie": { "jsonata": "'session=' & session" }`                                   |
| Value from another field | `"X-Tenant": { "jsonata": "$inputs.tenant" }`                                       |

For a token that a definition must fetch first (an OAuth client-credentials exchange, a CSRF token on a page), compute it in a [named source](./definitions.md#data-references-from) and pass it to a `follow` through `let` and `variables`. See [Example 11](./examples.md#11-dependent-api-calls-and-named-sources).

## Request bodies (POST, forms, GraphQL)

```json
"request": {
  "method": "POST",
  "body": { "type": "json", "jsonata": "{ 'query': query, 'page': page, 'filters': { 'inStock': true } }" }
}
```

| `body.type` | Encoding                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------- |
| `json`      | `JSON.stringify` of `value` (or the JSONata result), with `Content-Type: application/json`. |
| `form`      | `application/x-www-form-urlencoded`; array values repeat the key.                           |
| `text`      | The string as is, with `contentType` (default `text/plain;charset=UTF-8`).                  |

Use `value` for a static body and `jsonata` for a computed one (not both). A body implies `POST` unless you set `method`. For GraphQL, use the [`graphql` source](./definitions.md#graphql), which builds the body (or the GET query string) for you.

## Timeouts, retries, and status codes

```json
"request": {
  "timeout": 10000,
  "retry": { "retries": 3, "backoff": 500, "factor": 2, "maxDelay": 10000, "statuses": [429, 503], "respectRetryAfter": true },
  "acceptStatus": [404],
  "detectBotProtection": true
}
```

- `timeout` applies per attempt (default 30 s; `0` disables it).
- `retry` retries network errors, timeouts, and the listed statuses with exponential backoff, honouring `Retry-After`. Each retry is reported as a `RETRY` diagnostic.
- `acceptStatus` treats listed non-2xx statuses as successful responses. This is useful for "not found means empty" APIs, or end-of-pagination `400`s (see `wordpress-posts` in `@scrapeloom/definitions`).
- `detectBotProtection` (default `true`) fails with `BOT_PROTECTION` on challenge and block pages, instead of extracting nonsense from them.

## Runtime `fetchOptions` and custom `fetch`

What is specific to a deployment, rather than to the site, belongs in `run()` options, not in the definition:

```ts
import { ProxyAgent } from "undici";

await run(definition, {
  inputs,
  // Merged into every request of this run.
  fetchOptions: {
    headers: { "User-Agent": "acme-bot/2.0" },
    signal: AbortSignal.timeout(60_000), // overall cancellation
    // @ts-expect-error undici-specific option
    dispatcher: new ProxyAgent("http://proxy.internal:3128"),
  },
});

// Or wrap fetch entirely: caching, rate limiting, SSRF guards, test fixtures.
await run(definition, { inputs, fetch: myCachingFetch });
```

## Merge order

Later layers win:

1. Library defaults: `Accept` per source type, `redirect: "follow"`.
2. The top-level `request`.
3. The source's `request` (or `sources.<name>.request` / `follow.request`).
4. Runtime `fetchOptions`: scalar fields replace, `headers` merge per name, and `signal` is combined with the per-attempt timeout.

Identical `GET` requests (same URL, headers, and request policy) share one response within a run.

## Secrets

- Header values are never included in errors, diagnostics, or `runWithReport()` request logs.
- URLs in errors and logs are **redacted**: user info, and query/fragment parameters whose names end in `key`, `token`, `secret`, `password`, `auth`, `sig`/`signature`, `session`, `code`, ... become `REDACTED`.
- `recordFetch()` fixtures store redacted URLs, no request headers, and only a SHA-256 hash of request bodies (see [Testing](./testing.md)).
- Pass secrets through `inputs` (or runtime `fetchOptions`), never as literals in a definition you share An input that is `undefined` (an unset environment variable) counts as absent.
- **Content-chosen URLs don't get your credentials.** Some URLs come from the fetched content: `follow` targets produced by an extractor, `next` pagination links, and child sitemaps. When they point at a different origin than the document they were found on, they are fetched **without** the definition's sensitive headers. Sensitive means computed (`{ "jsonata": ... }`) headers, plus names like `Authorization`, `Cookie`, `X-Api-Key`, or anything containing `auth`, `token`, `key`, `secret`, `session`, `cookie`, or `signature`. A `CREDENTIALS_WITHHELD` diagnostic records each case. To send credentials to another origin on purpose, use a URL **template** (author-chosen), or runtime `fetchOptions`/`fetch`.
