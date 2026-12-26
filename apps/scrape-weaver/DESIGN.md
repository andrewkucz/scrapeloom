# Scrape Weaver: design notes

How the server handles outbound work, and how it is meant to grow: more users, more than one process, and rotating proxies. Then how it keeps secrets, talks to bridges, makes requests as signed-in accounts, and serves its public API. What exists today is a single Node process with SQLite; the seams below are where the next pieces go.

## Outbound work is a job

Everything that makes the server talk to another site is a **job** in [`server/jobs/queue.ts`](server/jobs/queue.ts): inspect, network capture and preview, run, check, scheduled health checks, and AI generation. Validation and the catalog are local and stay plain requests.

```text
client ── POST /api/jobs {kind, input} ──▶ admit ─▶ queue ─▶ pool slot ─▶ handler ─▶ egress ─▶ site
       ◀─ GET /api/jobs/:id/events (SSE): job (position, state) · progress · done (result or error)
```

- **Pools.** Each kind runs in a pool with its own capacity: `fetch` (cheap, 8), `browser` (a Chromium page, memory-heavy, 2), `llm` (long and paid, 2). A job can borrow a slot from another pool for a sub-step (`ctx.use("browser", ...)`): an AI generation loads the page in the browser pool, so AI work never exceeds the browser limit. Borrowed slots wait ahead of new jobs, so started work finishes first.
- **Fairness.** Waiting jobs are ordered by priority, then by how many jobs their owner already has running, then by age. One user's batch can't starve the others. Per-user caps (3 running, 12 waiting or running) and a global cap on waiting jobs (200) turn excess work away with a 429 at submission instead of letting the queue grow without bound.
- **Background work** (scheduled checks) has its own cap, so it never takes the last slots from interactive work. A due check is claimed with a conditional `UPDATE` of `nextCheckAt` before it is submitted, which is safe with several schedulers.
- **Lifetimes.** Each kind has a time limit once it starts. An interactive job nobody is watching (the tab closed, no SSE subscriber) is cancelled after 15 s; cancelling from the UI aborts it on the server. Finished jobs stay readable for a few minutes, so an SSE reconnect replays the outcome.
- **Admission.** A kind can refuse a submission before it is queued (`JobHandler.admit`): AI generation checks that it is configured and that the user is under the daily limit.

The client hook [`useJob`](src/lib/useJob.ts) wraps all of this: it submits, follows events (reconnecting a few times), shows the position and steps ([`JobStatus`](src/components/JobStatus.tsx)), and cancels on unmount or when a newer job replaces it.

## Egress

All outbound HTTP goes through [`server/egress.ts`](server/egress.ts): `egressFetch()` for ScrapeLoom runs, inspects and checks, and `withHostSlot()` around browser loads. Today it adds one thing, a **per-host limit** (4 requests in flight to one host across every job), held until the response headers arrive. It is the single place where outbound policy belongs:

- an SSRF guard (block private and link-local addresses after DNS resolution) for public deployments;
- per-host rate limits and backoff on 429/503, learned from responses;
- **proxies** (below).

## Proxies (planned, not built)

The seam is `EgressRoute` / `ProxyProvider` in `egress.ts`:

1. A `ProxyProvider` picks a route for a request: direct, a static proxy, or a session from a rotating pool, chosen per host (sites that need residential IPs), per scraper (a setting on the saved scraper), or on retry after a block.
2. `egressFetch()` sends through the route with an undici `ProxyAgent` (`dispatcher`), keyed so connections are reused per route.
3. Browser loads take the route through `browserContextOptions(url)`, which already feeds `browser.newContext()`; Playwright supports a proxy per context, so each capture can use its own.
4. Sticky sessions: a generation or check keeps one route for all its requests (cookies and IP stay consistent), by passing a session key through the job context.
5. Block detection already exists in ScrapeLoom (`botProtection` in inspect, `ScraperFetchError.provider`); a provider would use it to rotate and retry.
6. Credentials for paid pools stay in environment variables or a secrets table, never in definitions.

## Scaling beyond one process

The queue is in memory, which is right for one instance. The interfaces are chosen so it can move out without touching handlers or the client:

| Piece           | Today                         | Next                                                                                   |
| --------------- | ----------------------------- | -------------------------------------------------------------------------------------- |
| Database        | SQLite (`node:sqlite`), WAL   | Postgres: Kysely's dialect swap; better-auth shares the same Kysely instance           |
| Job queue       | `JobQueue` in memory          | A `jobs` table with `FOR UPDATE SKIP LOCKED` (Postgres), or Redis streams / BullMQ     |
| Progress events | in-process listeners          | Postgres `LISTEN/NOTIFY` or Redis pub/sub, so any web instance can serve any job's SSE |
| Workers         | the web process runs handlers | Separate worker processes per pool (browser workers on bigger machines), same handlers |
| Per-host limits | in-process semaphore          | A Redis token bucket shared by all workers                                             |
| Scheduler       | interval in each process      | Already safe with several instances (conditional claim); or one cron worker            |
| Results         | kept in memory for minutes    | Large results (screenshots, rendered HTML) to object storage, referenced by URL        |

Handlers take `(input, ctx)` and talk to the outside world only through `ctx` and egress, so they run the same in a worker. The SSE protocol (`job` / `progress` / `done`) does not change.

Today's limits worth knowing: screenshots and rendered HTML travel inside job results (a few MB per browser job), held in memory until the result is delivered; and every web process launches its own Chromium.

## Saved scrapers

Tables (see [`server/db/schema.ts`](server/db/schema.ts)): `scraper`, `scraperRevision`, `checkRun`, `aiGeneration`, beside better-auth's.

- A scraper stores the definition **text** as written (JSON or YAML, comments kept) plus derived columns for search and routing: URL patterns, source host and type, tags.
- Every text change is a new revision. Saves carry the revision they were based on, and a stale one is a conflict, not a silent overwrite.
- Visibility: `private`, `unlisted` (link only), `public` (listed in Explore and matched against inspected URLs). The public JSON/YAML link serves unlisted and public definitions without sign-in, for the CLI and code.
- Forks are private copies with `forkedFrom`.
- Health: checks record status, coverage and the full check result (without data); the last 200 per scraper are kept.
- URL matching (`/api/scrapers/match`) runs `matchDefinitionUrl()` over your scrapers and public ones; with many public scrapers it would pre-filter by `sourceHost` (indexed) before matching.

## AI generation

[`server/ai/`](server/ai): an OpenRouter client (`openrouter.ts`), the definition reference split into always-included core sections and on-demand ones (`docs.ts`), the tool session (`session.ts`), and the loop (`generate.ts`).

- The model works through tools: search the page, try CSS selectors, capture the network in a browser, view suggestions and captured responses, read docs, run a draft, submit, give up.
- Every request the drafts make goes through a per-generation cache, so the site sees each URL once, and there are caps on requests (40), runs (14) and turns (16).
- Submission runs the definition again and must return data. A field that never matched is pointed out once. `$schema` and `example` are filled in from the real output.
- Provider errors (no credits, rate limits, errors inside 200 responses) are mapped to clear messages, and transient ones are retried. Each generation is recorded with tokens and cost for the daily limit and for later review.

## Tokens

[`server/tokens/`](server/tokens): one `token` table for two kinds. **API tokens** (`swk_…`) authenticate `/api/v1`; **bridge tokens** (`swb_…`) authenticate the bridge's WebSocket. Only a SHA-256 hash and a short prefix (for telling tokens apart) are stored; the token is shown once. A token acts as the user who made it and stops working when it's revoked, when it expires (API tokens may have an expiry), or when its user's address leaves the access list, which is checked on every use. `lastUsedAt` is written at most once a minute.

## Secrets at rest

[`server/secrets.ts`](server/secrets.ts) seals everything secret with AES-256-GCM under `SCRAPE_WEAVER_SECRET_KEY` (format `v1.<iv>.<tag>.<data>`): site logins (username, password, TOTP secret), signed-in sessions, OAuth tokens and client secrets, and the OAuth flow's state. Production refuses to start without the key. No API returns a password, TOTP secret, session or client secret; connections carry a `hint` instead. The one secret that leaves on purpose is an OAuth access token, from `POST /api/v1/connections/:id/token`.

## The bridge

[`server/bridge/`](server/bridge): the bridge (`@scrapeloom/bridge`) runs a browser on its owner's computer. It dials out to `/api/bridge/connect` with `Authorization: Bearer swb_…` (browsers can't set that header on a WebSocket, so a web page can't open it with someone's cookies). The upgrade is authenticated before it's accepted: 401 for unknown, revoked or expired tokens, 403 when the user left the access list. The token is checked once more after the socket opens, before the bridge is registered (a revoke during the upgrade can't slip in), and a sweep every minute closes live bridges whose token was revoked or expired or whose user left the access list (close code 4003).

- The registry keeps **one live bridge per user**; a new connection replaces the old one (close code 4000), and revoking its token disconnects it (4003). A bridge that speaks another protocol version is refused (4001) with a message to update. The codes are `BRIDGE_CLOSE` in `@scrapeloom/sites`; on any of them the bridge stops instead of reconnecting.
- Messages are the protocol in `@scrapeloom/sites` (`commandSchema`): a closed set of commands on isolated browser sessions, each with a timeout. None runs code; `fillSecret` types a credential only when the field's frame is on the given domains, and the bridge refuses private hosts by default.
- The registry lives on `globalThis`, so the dev server (which re-evaluates modules after edits) and the WebSocket handler share it. `server/index.ts` attaches the socket to the production server; a small Vite plugin in [`vite.config.ts`](vite.config.ts) does it for `vp dev`, next to Vite's own HMR socket.
- Work that needs a browser asks for the user's bridge and fails fast with `NO_BRIDGE` when none is connected.

## Connections and sessions

[`server/connections/`](server/connections) and [`server/sites/sessions.ts`](server/sites/sessions.ts). A **connection** is an account requests are made as:

- a **site login** (`kind: "site"`): a username, an optional password and TOTP secret, and the session its sign-ins capture (`siteSession`: the browser's storage state and user agent, sealed);
- an **OAuth account** (`kind: "oauth"`): tokens from an OAuth app.

A session is bound to its site's domains (`sessionFor` → `Session` from `@scrapeloom/sites`). Requests go through `sessionFetch`, which sends the cookies that match each URL, follows redirects only inside the site, and reports cookies the site rotated, which are saved back. Checks decide whether a session still works: HTTP checks run on the server (`checkSiteSession`), browser checks through the bridge (`setBrowserSessionCheck`, registered by the sites module). A 401, a redirect off the site or a failed assertion marks it expired; a 403, 429, 5xx or network error is inconclusive and leaves it as it was. A 401 seen by the proxy doesn't expire anything: one endpoint refusing says little about the session.

The **proxy** (`POST /api/v1/connections/:id/fetch`) sends one request as a connection: site logins only to the site's domains, OAuth accounts only to the app's `apiDomains` with `Authorization: Bearer` (redirects off those domains are handed back, not followed with the token). Loopback, private and link-local hosts are refused unless `SCRAPE_WEAVER_ALLOW_PRIVATE_HOSTS=1`; the check is on host names as written, not after DNS resolution, so a deployment that must not reach a private network should also block it at the network level. Bodies are capped at 10 MB and come back as text or base64.

Saved scrapers run as a connection through the `api-run` job (`POST /api/v1/scrapers/:id/run` with `connection`): requests to the site's (or API's) domains carry the session (or token); others go out plain. Only your own scrapers can run as a connection, since the definition decides which requests are made.

## Sites

[`server/sites/`](server/sites). A **site** is a set of domains (each covers its subdomains) with versioned sign-in definitions and capabilities, owned by one user; anyone else's ids answer 404. Definitions are data from `@scrapeloom/sites`, validated when saved: requests, navigation and credential domains never leave the site's domains.

- **Versions** go draft → tested → active → retired, with one active sign-in per site and one active version per capability key. Only a version that worked becomes active (a sign-in or a capability test that passed; `force` overrides), and the first that works activates itself. Nothing rewrites an active version: detections and AI repairs are new drafts.
- **Runs** (`siteRun`): `inspect`, `sign-in` and `record` run in this process through the owner's bridge, not on the job queue: they hold a browser window on someone's computer and may wait minutes for them. The runner writes its progress (log, screenshot, what it's waiting for) to the row; the web app polls `GET /api/sites/runs/:id` and signals with `POST /api/sites/runs/:id/control` (`confirm`, `cancel`). At most 3 run at once per user. Runs a restart interrupted are marked failed when the server starts (once per process; the runner lives on `globalThis`, so dev reloads keep it). Capability `test` runs finish within the request.
- **Sign-in** opens the sign-in page with the login's previous browser state (a remembered device asks for fewer codes), runs the steps, and hands over to the person when stuck: a CAPTCHA, a code, a step that failed, or the manual strategy. Signing in **by hand** works before the site has any definition: it uses the generic manual one (`manualSignIn`: the start page, success when a sign-out link shows), saved as a draft that becomes tested and active once a sign-in with it works; an automatic sign-in still needs a definition. Credentials reach the bridge only in `fillSecret`, bound to the credential domains; they're never logged, stored in a run or sent anywhere else. The captured session is proved with the definition's check (HTTP on the server, or in the bridge's browser) and sealed; one whose check fails is kept as `error`. `POST /api/v1/connections/:id/sign-in` starts one and returns the page to watch it on (`/app/sites/:id?run=<run>`).
- **Capabilities** run as a login: `http` ones on the server through egress, at most one request per site per `SCRAPE_WEAVER_CAPABILITY_PACE_MS` (default 1 s); `browser` ones in the bridge, with the session restored. The output must fit the capability's schema. Cookies the site rotated are saved back. Every session cookie and session header value, from before and after the run, is scrubbed from outputs, errors, run observations and fixtures, wherever the site echoed it. A test that worked keeps a fixture (responses redacted, session values scrubbed, sensitive headers dropped; at most 3) if it still replays offline, for replay and "copy as curl". Tests of `write` and `destructive` capabilities need `confirm`.
- **Health**: a version that worked before and then fails on its output, prelude or a step, or on a status other than 401/403/408/429/5xx, is `degraded` (the error and the response's shape are kept for a repair) until it works again. A sign-out isn't drift: the call answers `SIGN_IN_REQUIRED`, and an HTTP-checked session is checked right away rather than expired on one endpoint's word.
- **Session checks**: a scheduler re-checks HTTP-checked sessions every `SCRAPE_WEAVER_SESSION_CHECK_HOURS` (default 6). Browser checks run when asked, in the owner's bridge, and are inconclusive without one.
- **AI drafts** (sign-ins from an inspection or a failed sign-in; capabilities from a recording or a degraded version) are one tool-less call each with a strict JSON schema, on `SCRAPE_WEAVER_SITES_MODEL` (default `OPENROUTER_MODEL`), recorded in `aiGeneration` (`site-sign-in`, `site-capability`) and counted against the daily AI limit. The model sees value-free page outlines, requests as method, URL (query keys only) and status, recorded actions as targets (what was typed only as a length), and response shapes as types. It never sees cookies, header values, credentials, session state or response values. Page text still reaches it, so a sign-in draft that would type credentials on a host no inspected page was on is refused; capability drafts get the effect their request implies (a POST is at least a write) and lose any fixtures.
- **Recordings** are redacted twice: by the bridge, then here by value, with the session's cookies and every stored password, TOTP secret and current TOTP code of the site's logins (as typed, JSON-escaped and form-encoded). Drafts, run observations and the AI prompt are all made from that capture, so a password typed into an ordinary field doesn't reach them.
- Deleting a site deletes its logins and their sessions, and is refused while one of its runs is going.

## OAuth

[`server/oauth/`](server/oauth): OAuth apps (client id, sealed client secret, endpoints, scopes, extra authorization parameters, API domains) and Arctic's generic OAuth 2 client with authorization code + PKCE (S256).

- The flow's state (user, app, label, `returnTo`, the caller's own state, the PKCE verifier, a 10-minute expiry) travels **sealed in the `state` parameter**: no server-side session, and nothing to read or forge on the way. That's why the callback (`/api/oauth/callback`) can be public: a connect link made with an API token (by another app's server) is opened in a browser that may not be signed in to Scrape Weaver.
- `returnTo` must be on Scrape Weaver's origin or one listed in `SCRAPE_WEAVER_RETURN_ORIGINS`, so connect links can't send people elsewhere. The callback answers with `Referrer-Policy: no-referrer`, keeping the code out of the next page's `Referer`.
- Tokens are refreshed when used (within a minute of expiring), once more after a 401 in the proxy, and by a scheduler every 10 minutes for tokens expiring within 15. Refreshes of one connection are never run twice at once (refresh tokens often rotate). A refresh the provider refuses marks the connection `needs_reauth`; network errors are retried later.
- **Changing an app's token URL or client ID** makes it a new client as far as its tokens go: the saved client secret is dropped unless the same request sends one, and every account connected with the app is marked `needs_reauth`. Refreshes also only go to the token URL that issued the refresh token. So an API token can't send an account's refresh token or the client secret to a host of its choosing.
- Caller-chosen app slugs are normalized (`Scrapbook_Google--x` → `scrapbook-google-x`), and the answer carries the slug in use.
- A residual risk of every "connect an account" flow: someone with their own connect link could get another person to authorize it, connecting that person's account to the link maker's Scrape Weaver. Links expire after 10 minutes, and callers can match the answer to their request with `state`.

## The public API

[`server/v1/`](server/v1), mounted at `/api/v1`, for other apps (the typed client is `@scrapeloom/client`; its `types.ts` is the contract). It authenticates with an API token, or the session cookie for people trying it in a browser (cookies are `SameSite=Lax`, so other sites can't post with them). Answers are the resource itself; errors are `{error: {code, message, reason?, retryable?, status?, issues?}}` with stable codes (`SIGN_IN_REQUIRED`, `OUTSIDE_DOMAINS`, `NO_BRIDGE`, `UPSTREAM_FAILED`, …). The web app keeps its own `/api/*` routes in the `{ok}` envelope; both call the same modules. Both limit request bodies to 16 MB.
