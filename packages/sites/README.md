# @scrapeloom/sites

Signed-in websites as data, for [ScrapeLoom](https://github.com/andrewkucz/scrapeloom). It describes how to sign in to a site, keeps what a sign-in captured usable from code, and turns what a person does on the site into named, tested operations.

```sh
npm install @scrapeloom/sites
```

It needs Node.js 22.18 or later, and runs in browsers and edge runtimes too: there's no database, no browser automation, and no network access except through the `fetch` you pass. [Scrape Weaver](https://github.com/andrewkucz/scrapeloom/tree/main/apps/scrape-weaver) is built on it, with [`@scrapeloom/bridge`](https://github.com/andrewkucz/scrapeloom/tree/main/packages/bridge) as the browser.

## What's in it

- **Sign-in definitions** (`parseSignIn`, `signInDefinitionSchema`): how to sign in, as a closed set of steps a browser runs (`goto`, `click`, `fill` with a credential field, `press`, `waitFor`, `handOver`), a success check, and a check that tells later whether a session is still signed in. `detectLoginForm` and `draftSignIn` draft one from a page snapshot; `checkSignInDomains` checks that its pages stay on the site (or its sign-in domains), and `credentialDomainsOf` says where credentials may be typed.
- **Sessions** (`sessionFromState`, `sessionFetch`, `checkSession`): what a sign-in captured (cookies, storage, the user agent), used from code. A session fetch sends the cookies and any session headers only to the site's domains, follows redirects only inside them, and keeps the cookies the site rotates. `checkSession` says `authenticated`, `expired` or `inconclusive` (a 403, 429, 5xx or network error says nothing about the session).
- **Capabilities** (`parseCapability`, `executeHttpCapability`, `replayFixture`): named operations on a site (`orders.list`) with input and output JSON Schemas, run as an HTTP request template (with an optional prelude, pagination and a JSONata output mapping) or as browser steps. Recorded fixtures replay them offline.
- **Recording** (`redactCapture`, `detectCandidates`): what a person did once (requests and actions), redacted, and turned into capability drafts.
- **TOTP** (`totp`, `normalizeTotpSecret`): RFC 6238 codes on WebCrypto.
- **Limits** (`readTextCapped`, `regexProblem`, `MAPPING_LIMITS`, `isPrivateHost`): response bodies are read with a byte cap, JSONata mappings stop at a time, depth and size limit, the regular expressions definitions carry are restricted to shapes that can't backtrack catastrophically, and private addresses are recognised in every notation (IPv4 written as IPv6, NAT64, trailing dots, single-label names).
- **The bridge protocol** (`commandSchema`, `BRIDGE_PROTOCOL`, `BRIDGE_PATH`, `BRIDGE_CLOSE`): how a server drives a browser on someone's own computer without being able to run code in it.

## Scrape as the signed-in user

Pass a session fetch to `run()` from `@scrapeloom/core`. Requests outside the site's domains fail instead of carrying the cookies elsewhere.

```ts
import { run, type ScraperDefinition } from "@scrapeloom/core";
import { sessionFetch, sessionFromState, type SessionState } from "@scrapeloom/sites";

declare const state: SessionState; // what a sign-in captured, stored encrypted
declare const definition: ScraperDefinition;

const session = sessionFromState(state, null, ["shop.example"]);
const { fetch } = sessionFetch(session);
const result = await run(definition, { inputs: { page: 1 }, fetch });
```

## License

MIT
