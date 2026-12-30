# Scrape Weaver

A web app for exploring pages and building ScrapeLoom definitions (formerly the ScrapeLoom playground): inspect a page, preview it in a browser, let AI write a definition for what you want from it, save definitions to your account, share them, and health-check them on a schedule. The workbench sits behind email-and-password sign-in ([Better Auth](https://better-auth.com)), and only addresses on an access list can sign up or sign in.

It is also a service other apps use over an API: sign in to websites once and make requests as that account, connect OAuth accounts, and run saved scrapers ([The API](#the-api)). An app pairs with your account through a link, and gets a token that can only use the connections you pick ([Connect sessions](#connect-sessions)). Sign-ins run in a browser on your own computer through the bridge ([The bridge](#the-bridge)).

How the server queues requests, keeps secrets, and would scale out and add proxies, is in [DESIGN.md](DESIGN.md).

```bash
cp apps/scrape-weaver/.env.example apps/scrape-weaver/.env   # then add your email to the access list
vp run weaver              # from the repo root: http://localhost:5173
```

The dev server resolves `@scrapeloom/core`, `definitions`, `sites` and `client` to their **sources**, so changes to the engine or the curated definitions show up on the next request without a rebuild.

## Pages

| Path                                         | What it is                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| `/`                                          | Landing page                                                                 |
| `/docs/api`                                  | The API reference: every `/api/v1` endpoint, with examples (no sign-in)      |
| `/sign-in`, `/sign-up`                       | Email and password; sign-up only works for addresses on the list             |
| `/app/inspect`, `/app/studio`                | The workbench (signed in only). Old `/#/studio` links redirect here          |
| `/app/scrapers`, `/app/scrapers/:id`         | Your saved scrapers and their health, and one scraper's page                 |
| `/app/explore`, `/app/explore/curated`       | Scrapers others made public, and the `@scrapeloom/definitions` catalog       |
| `/account`                                   | Name, password, signed-in sessions, sign out                                 |
| `/connect/:id`                               | Where an app sends you to pair, pick or add accounts, or sign one in again   |
| `/api/public/definitions/:id.json` (`.yaml`) | A public or unlisted scraper's definition, for code and the CLI (no sign-in) |
| `/api/v1/*`                                  | The public API, with an API token ([The API](#the-api))                      |
| `/api/oauth/callback`                        | Where OAuth providers send the browser back (register it with the provider)  |
| `/api/bridge/connect`                        | The bridge's WebSocket, with a bridge token                                  |

Every other `/api/*` route except `/api/auth/*` returns 401 without a session, and 403 once the signed-in address is no longer on the access list. Saved scrapers live in the database; the draft in the Studio, recent URLs and request headers stay in the browser's `localStorage`. Definitions saved in the browser's old library can be imported from the Scrapers page.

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
| `SCRAPE_WEAVER_SECRET_KEY`               | (dev key, with a warning) | Required in production: `openssl rand -base64 32`. Seals logins, sessions, tokens  |
| `BETTER_AUTH_URL`                        | the request's origin      | The public URL, e.g. `https://weaver.example.com`. Cookies are `Secure` on `https` |
| `SCRAPE_WEAVER_SESSION_CHECK_HOURS`      | `6`                       | Hours between HTTP checks of signed-in site sessions                               |
| `SCRAPE_WEAVER_CAPABILITY_PACE_MS`       | `1000`                    | Least time between two capability requests to one site                             |
| `SCRAPE_WEAVER_ALLOW_PRIVATE_HOSTS`      | (unset)                   | `1` lets connections reach localhost and private addresses (local testing only)    |
| `SCRAPE_WEAVER_ALLOWED_EMAILS` / `_FILE` | (empty: nobody)           | The access list                                                                    |
| `SCRAPE_WEAVER_DATABASE`                 | `./data/scrape-weaver.db` | SQLite file (Node's built-in `node:sqlite`); tables are created on start           |
| `SCRAPE_WEAVER_IP_HEADER`                | (unset)                   | Behind a proxy, the client-IP header it sets, for per-client rate limits           |
| `SCRAPE_WEAVER_IP_HOPS`                  | `1`                       | Trusted proxies that append to that header; the address is that many from its end  |
| `SCRAPE_WEAVER_PAIRING_LIMIT`            | `10`                      | Pairing requests (connect sessions without a token) per client address, per 10 min |
| `SCRAPE_WEAVER_PAIRING_PENDING_MAX`      | `200`                     | Pairing requests waiting at once, in all                                           |
| `PORT`, `HOST`                           | `3000`, `127.0.0.1`       | Production server only                                                             |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | (unset: AI off)           | AI generation. The model must support tool calling                                 |
| `SCRAPE_WEAVER_SITES_MODEL`              | `OPENROUTER_MODEL`        | The model for site sign-in and capability drafts                                   |
| `SCRAPE_WEAVER_AI_DAILY_LIMIT`           | `25`                      | AI generations per user per 24 hours                                               |
| `SCRAPE_WEAVER_AI_MAX_TURNS`             | `16`                      | Model turns per generation                                                         |
| `SCRAPE_WEAVER_AI_TIMEOUT_SECONDS`       | `300`                     | The longest a generation may run                                                   |
| `OPENROUTER_MAX_TOKENS`                  | `16000`                   | Output tokens per model reply                                                      |
| `SCRAPE_WEAVER_FETCH_CONCURRENCY`        | `8`                       | Fetch jobs (inspect, run, check) running at once                                   |
| `SCRAPE_WEAVER_BROWSER_CONCURRENCY`      | `2`                       | Browser pages (network capture, preview) at once                                   |
| `SCRAPE_WEAVER_AI_CONCURRENCY`           | `2`                       | AI generations at once                                                             |
| `SCRAPE_WEAVER_USER_RUNNING` / `_QUEUED` | `3` / `12`                | Per user: jobs running, and jobs waiting or running                                |
| `SCRAPE_WEAVER_MAX_QUEUED`               | `200`                     | Jobs waiting across everyone before new ones get a 429                             |
| `SCRAPE_WEAVER_BACKGROUND_RUNNING`       | `2`                       | Scheduled health checks running at once                                            |
| `SCRAPE_WEAVER_PER_HOST_CONCURRENCY`     | `4`                       | Requests in flight to one host, across every job                                   |

## Views

**Inspect**: enter any URL (page, API, feed, sitemap, `.ics`, `llms.txt`, ...) and `inspect()` reports what ScrapeLoom can extract from it. Say what you want from it in the prompt ("the latest posts", "product prices") and _Build with AI_ writes a scraper for it while the page is inspected (see [AI generation](#ai-generation)). The prompt also ranks the suggestions. Without AI set up it is a small optional field that only does that. Pick another method (`POST`, `PUT`, ...) to send a body (JSON, form, or raw text): suggestions for the page keep the method and body in `source.request`.

- _Suggestions_: your saved scrapers and public ones whose URL pattern accepts the page, verified definitions (each one was run against the response, so its example is real output), and the curated definitions that fit the URL. Site-specific ones match by `urlPattern`; generic ones (product, recipe, article, oEmbed, manifest, ...) only show up when the page has the data they read. With a stated intent, the suggestions that mention it come first. Suggestions read structured data, not guessed CSS selectors. The badge on each one says where its data comes from (JSON-LD, meta tags, a data endpoint, ...) and opens the details: the request, the place in the response, and how far to rely on it. For the rest, the last card searches the page's HTML for text you can see on it, and opens the Studio's page picker on the element you choose. When the text isn't in the HTML, it says where it is instead: in the page's scripts, or added later by them.
- _AI_: the steps, and the definition the model wrote. Open the result in the Studio or save it.
- _Preview_: a full-page screenshot from headless Chromium next to the HTML the server sent rendered with JavaScript off, and a verdict: the content works without a browser, is partly or wholly built by scripts, or the site answered with a block page or an error (which is also shown above the tabs). It shares the browser load with the Network tab, and both run with every inspect unless _Load in a browser_ is off in the options.
- _Detected_: embedded framework state, JSON-LD, microdata, RDFa, microformats, Open Graph, next-page links, route-data and linked endpoints, Livewire/LiveView/Turbo, RSC, and JSON arrays.
- _Network_: loads the page in headless Chromium (Playwright) and records every data response it receives until the network goes quiet: fetch/XHR JSON, GraphQL operations, React Server Components, turbo-stream, Remix deferred data, event streams, NDJSON, feeds, and XML. Each one becomes a definition that repeats the request (method, body, and the headers that matter; a `graphql` source for GraphQL operations), decoded by running that definition against the captured response, and gets `inspect()` suggestions verified against it. _Replay without a browser_ runs the definition with a plain fetch to show whether the API works outside the browser; cookies and token headers are left out and listed. Ads and trackers are blocked by default, and the page is scrolled to trigger lazy loading.
- _Payloads_: every decoded embedded payload, the RSC tree, page metadata, and the raw response bodies, all full-text searchable. These come from the same single request (plus endpoint requests with _Fetch endpoints_ on), and after a network capture also every captured response and the rendered DOM.

**Studio**: build, run and save a definition, with live validation from `parseDefinition()`. _Visual_ (the default) and _Code_ edit the same text, so you can switch at any time; the Studio remembers which one you used.

- _Visual_ is a form: the name, where the data is (source type, address, inputs), what to collect (fields with selectors, lists, nested objects, fallbacks and clean-up steps), and pagination. Fields can be renamed, reordered (drag them, or Alt+↑/↓), duplicated and removed, and every change can be undone. Problems show next to the part they are about, and after a run each field shows the value it found or _Matched nothing_.
- _Pick from the page_ loads what the definition reads (with the run form's inputs and headers) and lets you click what to collect: one value, every value like it, or an object for each repeated part, which later picks are read from. It can also search the page's text, links and image addresses, or try a CSS selector. Pages are shown in a sandboxed frame without scripts, as a run sees them, though your browser loads their images and styles from the site. JSON, feeds, CSV and other parsed sources are shown as a tree. The crosshair next to a selector picks a new one. XML and plain text can't be picked from, and neither can fields that read a followed page or another reference.
- The top of the editor shows the scraper's name and whether it is saved, with _New_, _Open…_ and _Save_. Under it are the _Visual_ / _Code_ switch and the tools for the view you are in.
- _New_ is a menu: a blank scraper, one from an example (a small working scraper for each common kind of source), or one written with AI.
- To give an address inputs, select the part that changes and use _Make selection an input_, or pick _Any page like it_ to pass the whole address on each run.
- What the form has no controls for (merged or conditional extractors, shared fragments, request options, `x-*` keys, ...) is listed as advanced, can be edited as code in place, and stays as it is when you edit something else. YAML keeps its comments. Text that can't be parsed is never overwritten: _Visual_ says what is wrong and points to _Code_.
- _Code_ is the JSON or YAML text (switching converts). Problems are underlined at their line and column. _Make URL an input_ turns the literal URL of an `inspect()` suggestion into a `{+url}` template with a `url` input.
- _Run_ uses `runWithReport()`. _Output_ shows the result, _Fields_ switches between per-field coverage and a filterable trace (with the `first` fallbacks that fired), and _Log_ has the diagnostics and the redacted requests. Inputs come from a form generated from the definition's `inputs` JSON Schema, or from a page URL (`urlPattern`, a `url` input, or the source URL template).
- _Save as example_ writes the output into `example` and the inputs into `exampleInputs`/`exampleUrl`.
- _Health check_ uses `checkScraper()` against the live site in `shape`, `subset`, or `exact` mode, with an optional minimum coverage. _How checks work_ explains the modes and coverage. The result is in _Health_, and a dot on that tab shows its status.
- _Save_ stores the draft as a scraper in your account (name, description, visibility); once linked, _Save_ adds a revision, and a newer revision saved elsewhere is caught rather than overwritten. _Save as new…_, in the menu next to _Save_, makes another scraper. _Open…_ loads one of your scrapers.

**Scrapers**: your saved scrapers with their health: the latest status, a strip of recent checks, the schedule, and _Check_ / _Check all_. Each scraper's page has _Try it_, which runs it with any inputs or page URL without changing it, its schedule (hourly to weekly) and comparison mode, the check history (each check's full result), the definition, its revisions (open or restore any), sharing, and a snippet for running it from code.

- _Private_ scrapers are yours alone. _Unlisted_ ones open for anyone signed in who has the link, and their JSON link works without signing in. _Public_ ones are also listed in Explore and offered when someone inspects a URL they accept. Sharing warns about credential headers in the definition.
- _Fork_ (_Duplicate_ for your own) makes a private copy that remembers where it came from.
- Checks run `checkScraper()` with the definition's `exampleInputs`/`exampleUrl` and compare the output with its `example`. Scheduled checks run in the background, a couple at a time, and the last 200 per scraper are kept.

**Explore**: scrapers people on this instance made public (search, open in the Studio, fork), and the `@scrapeloom/definitions` catalog, filterable by category and tag, with live health checks. Generic catalog definitions whose example inputs use a reserved `.example` host are tested against recorded fixtures only, so they are marked _fixture example_ and not live-checked.

Inspect and the Studio each keep their own request headers: those in Inspect's options are sent with inspects, browser captures, and AI generation, and those under the Studio's _Headers_ with its runs and checks.

## Requests and the queue

Every request to another site goes through a job queue, so a burst of users can't overload the server or one site. Inspect, network capture and preview, runs, checks, and AI generations are jobs: the client submits one (`POST /api/jobs`), then follows its progress over server-sent events (`GET /api/jobs/:id/events`): its place in line, each step, and the result.

- Jobs wait for a slot in their pool (fetch, browser, AI). Within a pool, users take turns, so one user's batch doesn't hold everyone else up, and a user can only have a few jobs running and waiting at once. When the queue is full, new jobs are turned away with a 429.
- A job nobody is watching (the tab closed) is cancelled after 15 seconds, and cancelling in the UI stops it on the server.
- Scheduled health checks run in the background with their own small limit, behind interactive work. Each due check is claimed in the database before it runs, so several server instances would not run it twice.
- Requests to one host are limited across every job (4 at a time by default), which keeps the server polite to sites that several people inspect at once.

`GET /api/status` shows the pools and your jobs. [DESIGN.md](DESIGN.md) covers how this scales beyond one process, and where rotating proxies plug in.

## The API

`/api/v1` is for other apps. Every server has the full reference at `/docs/api`; its content is `server/v1/reference.ts`, and a test fails when a route is missing from it. The same content makes the OpenAPI 3.1 document at `/api/v1/openapi.json` (no token needed), for API tools and client generators. There are two kinds of API token, both `swk_…`:

- **Personal** tokens act as you, with everything you can reach. Make one in Settings › API tokens (it's shown once). Use them for your own scripts.
- **Scoped** tokens are what an app gets by pairing with your account ([Connect sessions](#connect-sessions)). They use only the connections you granted, up to an effect (`read`, `write` or `destructive`), and can't add, change or delete anything. See and revoke them under Settings › Connected apps.

```bash
curl -H "Authorization: Bearer swk_…" https://weaver.example.com/api/v1/me
```

From TypeScript, use [`@scrapeloom/client`](../../packages/client):

```ts
import { connectionFetch, createWeaverClient } from "@scrapeloom/client";

const weaver = createWeaverClient({
  url: "https://weaver.example.com",
  token: process.env.SCRAPE_WEAVER_TOKEN!,
});
const [login] = await weaver.connections.list({ site: "shop" });
const res = await weaver.connections.fetch(login.id, { url: "https://shop.example/api/orders" });
// Or a fetch that runs any ScrapeLoom definition as the signed-in account:
const fetch = connectionFetch(weaver, login.id);
```

| Endpoint                                                        | What it does                                                                     |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `GET /me`                                                       | Who the token acts for, and a scoped token's `scope`                             |
| `POST /connect-sessions`; `GET`, `DELETE /connect-sessions/:id` | Hand a person to Scrape Weaver, and poll for the result (`?wait=` up to 25 s)    |
| `DELETE /grant/connections/:id`; `DELETE /grant`                | Scoped tokens: give one connection back, or revoke the token                     |
| `GET /connections`; `GET /connections/:id`                      | Site logins and OAuth accounts (`?site=`, `?app=`, `?kind=` filter lists)        |
| `POST /connections`; `PATCH`, `DELETE /connections/:id`         | Personal tokens: add a site login, change or delete one                          |
| `POST /connections/:id/check`                                   | Checks a site session now (OAuth: refreshes the token if it must)                |
| `POST /connections/:id/fetch`                                   | Sends one request as the connection, only to its domains                         |
| `POST /connections/:id/token`                                   | A fresh access token (OAuth accounts only)                                       |
| `GET /sites`; `GET /sites/:site`; `POST /sites` (personal)      | Sites (by id or slug), with their active sign-in and capabilities                |
| `GET /sites/:site/capabilities`                                 | A site's active capabilities                                                     |
| `POST /sites/:site/capabilities/:key/run`                       | Runs one as a login (`{connection, input?}`)                                     |
| `GET /oauth-apps`; `GET /oauth-apps/:app`                       | Personal tokens: OAuth apps (by id or slug); the client secret is never returned |
| `GET /scrapers`                                                 | Personal tokens: your scrapers, or public ones (`?scope=public`), in pages       |
| `POST /scrapers/:id/run`                                        | Personal tokens: runs a saved scraper (`{inputs?, url?, connection?}`)           |

A scoped token sees only its granted connections (any other id answers 404) and the sites they belong to; anything it may not do answers 403 `NOT_ALLOWED`, and so does a capability above its effect. A capability's effect is the stronger of what it declares and what its request implies (a `POST` is at least `write`), and saving one raises it to that. The proxy judges methods the same way: `GET` and `HEAD` read, `DELETE` is `destructive`, every other method writes (and `X-HTTP-Method-Override` and its variants are dropped). `POST /connections/:id/token` hands a granted OAuth account's access token to the app itself, and what the app does with it directly is up to the provider, not these limits.

Errors are `{"error": {"code", "message", ...}}` with a stable `code`: `UNAUTHENTICATED`, `NOT_ALLOWED`, `NOT_FOUND`, `BAD_REQUEST` (with `issues`), `CONFLICT`, `SIGN_IN_REQUIRED` (sign the connection in again), `CAPABILITY_FAILED` (with `reason`), `OUTSIDE_DOMAINS`, `NO_BRIDGE`, `UPSTREAM_FAILED`, `RATE_LIMITED`, `NOT_CONFIGURED`. Tokens stop working when revoked or expired, and when their user leaves the access list: each answers 401 `UNAUTHENTICATED` (pair again, or make a new token). A session cookie whose user left the list gets 403 `NOT_ALLOWED`.

## Connect sessions

Every step a person takes happens on Scrape Weaver's own pages, so an app needs no callback route and Scrape Weaver needs no setting for any app. The app makes a session, sends the person to its `url` (`/connect/:id`), and polls it until it settles (`completed`, `declined`, `failed`, `expired` or `cancelled`).

- **Pairing** (no token): the person signs in to Scrape Weaver, checks the code matches the one the app shows, and allows it. The app's next poll (with the `swp_…` poll token it got) carries a scoped token, once. A pairing lasts 10 minutes and is limited per client address. It can also ask for connections (`want`), which are granted at once.
- **`oauth`**: pick OAuth accounts, or connect a new one. A new OAuth app is added on the page (prefilled from the app's `suggest`), so client secrets are only ever typed into Scrape Weaver.
- **`site`**: pick a site's logins, or add one (passwords are typed into Scrape Weaver), and sign them in through the bridge.
- **`repair`**: sign a login in again (it starts at once; the page is needed only for a CAPTCHA, a code or a missing bridge), or authorize an OAuth account again.

With a scoped token, what the person allows joins its grant. Only the token's own Scrape Weaver user can act on its sessions. Other sessions last 30 minutes.

```ts
const anonymous = createWeaverClient({ url: "https://weaver.example.com" });
const pairing = await anonymous.connectSessions.create({
  client: { name: "My app", detail: "Acme workspace" },
});
// Send the person to pairing.url; show pairing.code. Then poll:
const session = await anonymous.connectSessions.get(pairing.id, {
  wait: 20,
  pollToken: pairing.pollToken!,
});
```

## Connections

A connection is an account Scrape Weaver makes requests as. Its secrets never leave the server.

- **Site logins**: a username, an optional password and TOTP secret (an `otpauth://` link works), for a site you set up. Signing in runs in your bridge and captures the browser's session, which is then used for requests to the site's domains only. Without a password, every sign-in waits for you to sign in by hand. Sessions are checked every few hours; a session the site ended shows as expired until you sign in again.
- **OAuth accounts**: add an OAuth app (Settings › OAuth apps: client id and secret, authorization and token URLs, scopes, and the API domains its tokens may go to), register `https://<your-weaver>/api/oauth/callback` with the provider, then connect accounts. The callback only finishes in a browser signed in to Scrape Weaver as the account that started it. Tokens are refreshed before they expire. Changing an app's token URL or client ID removes its saved secret (unless you enter it again) and asks every connected account to connect again.

## Sites

A site is a website you sign in to: a name, a start URL and its domains (Sites › New). Requests made as its logins, and their sessions, never leave those domains.

1. **Inspect** it: your bridge opens the start page and finds the sign-in form, and Scrape Weaver drafts a sign-in definition (one from detection, one from the AI when it's set up). You can also write one.
2. **Add a login and sign it in.** Watch it in the browser window, and step in for CAPTCHAs and codes, then press Done. The first version that signs someone in becomes the active one. **By hand** works before there's any definition: sign in yourself in the browser window, and Scrape Weaver keeps a manual definition for the site.
3. **Record a task** once while signed in. Scrape Weaver drafts capabilities from the requests behind it. **Test** a draft against the live site (writes ask you to confirm). One that works becomes active and keeps a redacted fixture, used for offline replay and "copy as curl".

Other apps then run capabilities as a login:

```ts
const sites = await weaver.sites.list();
const { output } = await weaver.capabilities.run("shop", "orders.list", {
  connection: login.id,
  input: { page: 1 },
});
// An expired session fails with SIGN_IN_REQUIRED: sign the login in again.
const repair = await weaver.connectSessions.create({
  want: { kind: "repair", connection: login.id },
}); // starts at once; repair.url is the page for a CAPTCHA or a code
```

A capability that worked and then stops matching what the site returns shows as degraded; ask the AI for a repair, or fix it by hand. AI drafts see page outlines and the shapes of requests, never what you typed, cookies or response values. Session cookies a site echoes back never show up in outputs or fixtures, and a stored password typed somewhere during a recording is scrubbed from it.

## The bridge

Sign-ins need a real browser that you can step into (CAPTCHAs, emailed codes). The bridge runs one on your computer and connects out to Scrape Weaver, so nothing has to reach your machine. Make a bridge token (Settings › Bridge), then:

```bash
npx @scrapeloom/bridge@latest --server https://weaver.example.com   # the first time, it asks for the token
```

One bridge per account is live at a time; starting another replaces it, and revoking its token disconnects it (so does its token expiring, or the account leaving the access list, within a minute). Scrape Weaver can only send it a fixed set of commands (open a page, click, fill, take a screenshot, …), never code, and it types passwords only into fields on the site's own domains.

## AI generation

With `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` set, _Build with AI_ in Inspect asks a model (through [OpenRouter](https://openrouter.ai)) to write a definition for the page and what you want from it. It works the way you would: it starts from the `inspect()` report and its verified suggestions, searches the HTML and tries CSS selectors, loads the page in a browser to find the API behind it when the content needs JavaScript, reads the parts of the definition reference it needs, and runs its drafts against the site. It can only finish with a definition that ran and returned data; `example` is filled in from that output. If the page can't be scraped (a bot check, a login), it says why instead.

- The Studio (_New_ › _With AI_) and Scrapers (_New with AI_) lead to it. In Sites, AI drafts sign-ins and capabilities, and offers to fix them when a run fails or a capability drifts. Everything AI does or wrote carries the same sparkle, and none of it shows when AI is off, apart from the AI tab, which says how to turn it on.
- The steps show live as it works. A generation makes at most 40 requests to the site (repeated requests are served from a cache) and 14 runs, in the same queue and per-host limits as everything else.
- Each generation is recorded with its model, tokens, and OpenRouter cost, and counts against the per-user daily limit.
- The model gets the core of [`docs/definitions.md`](../../docs/definitions.md) in its instructions and reads other sections on demand. The Docker image includes the file; elsewhere set `SCRAPE_WEAVER_DOCS` to its path if the server runs outside the repository.
- For Anthropic models, the instructions are marked for prompt caching; OpenAI, Gemini and DeepSeek models cache them on their own.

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

`start` refuses to run without `BETTER_AUTH_SECRET` and `SCRAPE_WEAVER_SECRET_KEY`. Keep the secret key safe and stable: logins, sessions and OAuth tokens sealed with it can't be read with another one. It listens on loopback by default: to expose it, put it behind a TLS-terminating proxy, set `BETTER_AUTH_URL` to the public `https://` URL and `SCRAPE_WEAVER_IP_HEADER` to the proxy's client-IP header (the address is read from the header's right end, the entry the proxy appended). Behind a CDN, use the header it sets to the client's address, which a client can't forge through the CDN: `cf-connecting-ip` for Cloudflare. `SCRAPE_WEAVER_IP_HOPS=2` with `x-forwarded-for` works only if the inner proxy trusts the CDN's addresses; Dokploy's Traefik doesn't by default. Either way, only let the CDN reach the server. Signed-in users can make the server fetch any URL (and load it in a browser), so also give it an egress policy that blocks private networks.

## Docker and Dokploy

The repository root's [`docker-compose.yml`](../../docker-compose.yml) builds [`Dockerfile`](Dockerfile) with the whole workspace as the build context. The image builds with the Vite+ image, then runs on `node:24-bookworm-slim` with Chromium's headless shell, so network capture works inside the container.

```bash
BETTER_AUTH_SECRET=$(openssl rand -base64 32) SCRAPE_WEAVER_SECRET_KEY=$(openssl rand -base64 32) \
BETTER_AUTH_URL=https://weaver.example.com SCRAPE_WEAVER_ALLOWED_EMAILS=you@example.com \
docker compose up -d --build
```

The compose file publishes no host ports: the app listens on port 3000 inside the compose network. To deploy on Dokploy:

1. Create a **Compose** service that points at this repository, with compose path `./docker-compose.yml`.
2. In **Environment**, set `BETTER_AUTH_SECRET`, `SCRAPE_WEAVER_SECRET_KEY`, `BETTER_AUTH_URL` (the public `https://` URL) and `SCRAPE_WEAVER_ALLOWED_EMAILS`.
3. In **Domains**, add the domain on the `scrape-weaver` service with container port 3000 and HTTPS turned on.

The SQLite database lives in the `scrape-weaver-data` volume at `/app/data`, so accounts, connections and sessions survive redeploys. Bridges connect to the same domain over WebSockets (`wss://…/api/bridge/connect`); Traefik passes them through. For an access list you can edit without redeploying, set `SCRAPE_WEAVER_ALLOWED_EMAILS_FILE=/app/data/allowed-emails.txt` and edit that file in the volume. `SCRAPE_WEAVER_IP_HEADER` defaults to `x-forwarded-for`, which Traefik sets. Behind Cloudflare, set it to `cf-connecting-ip`.
