# Scrape Weaver

A web app for exploring pages and building ScrapeLoom definitions (formerly the ScrapeLoom playground). The workbench sits behind email-and-password sign-in ([Better Auth](https://better-auth.com)), and only addresses on an access list can sign up or sign in.

```bash
cp apps/scrape-weaver/.env.example apps/scrape-weaver/.env   # then add your email to the access list
vp run weaver              # from the repo root: http://localhost:5173
```

The dev server resolves `@scrapeloom/core` and `@scrapeloom/definitions` to their **sources**, so changes to the engine or the curated definitions show up on the next request without a rebuild.

## Pages

| Path                                          | What it is                                                          |
| --------------------------------------------- | ------------------------------------------------------------------- |
| `/`                                           | Landing page                                                        |
| `/sign-in`, `/sign-up`                        | Email and password; sign-up only works for addresses on the list    |
| `/app/inspect`, `/app/studio`, `/app/catalog` | The workbench (signed in only). Old `/#/studio` links redirect here |
| `/account`                                    | Name, password, signed-in sessions, sign out                        |

Every `/api/*` route except `/api/auth/*` returns 401 without a session, and 403 once the signed-in address is no longer on the access list. The workbench's own state (the draft definition, saved definitions, recent URLs, request headers) still lives in the browser's `localStorage`, under the same keys as before the rename.

## Access list

Only listed addresses can create an account or sign in. Set either or both:

- `SCRAPE_WEAVER_ALLOWED_EMAILS`: entries separated by commas.
- `SCRAPE_WEAVER_ALLOWED_EMAILS_FILE`: a file with one entry per line (`#` starts a comment). It is re-read when it changes.

An entry is an address (`ada@example.com`, case-insensitive), a whole domain (`@example.com`), or `*` for anyone. An empty list lets nobody in. The list is checked at sign-up, at every sign-in, and on every API request, so removing an address locks its sessions out straight away; editing the file applies without a restart, but a change to the environment variable needs one.

There is no email sending yet, so addresses are not verified and there is no "forgot password" flow. To reset a password, delete the user's row from the database and have them sign up again.

## Configuration

See [`.env.example`](.env.example). The dev server and `vp run start` both read `apps/scrape-weaver/.env`; variables set in the shell take precedence.

| Variable                                 | Default                   | Notes                                                                              |
| ---------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                     | (dev default)             | Required in production: `openssl rand -base64 32`                                  |
| `BETTER_AUTH_URL`                        | the request's origin      | The public URL, e.g. `https://weaver.example.com`. Cookies are `Secure` on `https` |
| `SCRAPE_WEAVER_ALLOWED_EMAILS` / `_FILE` | (empty: nobody)           | The access list                                                                    |
| `SCRAPE_WEAVER_DATABASE`                 | `./data/scrape-weaver.db` | SQLite file (Node's built-in `node:sqlite`); tables are created on start           |
| `SCRAPE_WEAVER_IP_HEADER`                | (unset)                   | Behind a proxy, the client-IP header it sets, for per-client rate limits           |
| `PORT`, `HOST`                           | `3000`, `127.0.0.1`       | Production server only                                                             |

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
cd apps/scrape-weaver && vp exec playwright install chromium
```

## Production build

```bash
vp run scrape-weaver#build    # builds core and definitions first, then type-checks and bundles
cd apps/scrape-weaver && vp run start   # http://127.0.0.1:3000 (PORT, HOST)
```

`start` refuses to run without `BETTER_AUTH_SECRET`. It listens on loopback by default: to expose it, put it behind a TLS-terminating proxy, set `BETTER_AUTH_URL` to the public `https://` URL and `SCRAPE_WEAVER_IP_HEADER` to the proxy's client-IP header. Signed-in users can make the server fetch any URL (and load it in a browser), so also give it an egress policy that blocks private networks.

## Docker and Dokploy

The repository root's [`docker-compose.yml`](../../docker-compose.yml) builds [`Dockerfile`](Dockerfile) with the whole workspace as the build context. The image builds with the Vite+ image, then runs on `node:24-bookworm-slim` with Chromium's headless shell, so network capture works inside the container.

```bash
BETTER_AUTH_SECRET=$(openssl rand -base64 32) BETTER_AUTH_URL=https://weaver.example.com \
SCRAPE_WEAVER_ALLOWED_EMAILS=you@example.com docker compose up -d --build
```

The compose file publishes no host ports: the app listens on port 3000 inside the compose network. To deploy on Dokploy:

1. Create a **Compose** service that points at this repository, with compose path `./docker-compose.yml`.
2. In **Environment**, set `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (the public `https://` URL) and `SCRAPE_WEAVER_ALLOWED_EMAILS`.
3. In **Domains**, add the domain on the `scrape-weaver` service with container port 3000 and HTTPS turned on.

The SQLite database lives in the `scrape-weaver-data` volume at `/app/data`, so accounts survive redeploys. For an access list you can edit without redeploying, set `SCRAPE_WEAVER_ALLOWED_EMAILS_FILE=/app/data/allowed-emails.txt` and edit that file in the volume. `SCRAPE_WEAVER_IP_HEADER` defaults to `x-forwarded-for`, which Traefik sets.
