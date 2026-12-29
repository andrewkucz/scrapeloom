# @scrapeloom/client

A typed client for the [Scrape Weaver](https://github.com/andrewkucz/scrapeloom/tree/main/apps/scrape-weaver) API (`/api/v1`). Use it from your own server to act as a user's signed-in accounts without holding their passwords, cookies or OAuth tokens yourself.

```sh
npm install @scrapeloom/client
```

It has no dependencies and needs Node.js 22.18 or later (or any runtime with `fetch`).

## Set up

There are two kinds of API token. Both start with `swk_`. Keep yours on your server.

- **A personal token** acts as you, with everything you can reach. Make one in Scrape Weaver (Settings › API tokens). Use it for your own scripts.
- **A scoped token** is what an app gets when someone pairs it. It can only use the connections that person granted it, and only up to the effect they allowed (`read`, `write` or `destructive`). They can see and revoke it under Settings › Connected apps.

An effect is judged by what a request does. Through `connectionFetch`, `GET` and `HEAD` are `read`, `DELETE` is `destructive`, and every other method is `write`. A capability counts as at least what its request implies, so a `POST` is at least `write`. The token `connections.token()` returns is the provider's own access token: these limits don't apply to what an app does with it directly.

```ts
import { createWeaverClient } from "@scrapeloom/client";

const weaver = createWeaverClient({
  url: "https://weaver.example.com",
  token: process.env.SCRAPE_WEAVER_TOKEN!,
});
const { user, token } = await weaver.me(); // token.scope is null for a personal token
```

## Pair an app

An app doesn't need a token to start: it asks for one. Make a connect session without a token, send the person to its `url` (a Scrape Weaver page), and wait. They sign in to Scrape Weaver there, check the `code` matches the one you show, and pick the connections your app may use. Every step happens on Scrape Weaver's pages, so your app needs no callback route and Scrape Weaver needs no setting for your app.

```ts
const anonymous = createWeaverClient({ url: "https://weaver.example.com" });
const pairing = await anonymous.connectSessions.create({
  client: { name: "My app", detail: "Acme workspace" },
});
// Show pairing.url and pairing.code to the person.

let session = pairing;
while (["pending", "working", "waiting"].includes(session.status)) {
  // Waits up to 20 s for a change before it answers.
  session = await anonymous.connectSessions.get(pairing.id, {
    wait: 20,
    pollToken: pairing.pollToken!,
  });
}
if (session.status === "completed") {
  await saveSecret(session.token!); // Only in this answer. Store it now.
}
```

A pairing session lasts 10 minutes. Making one without a token is limited per IP address.

## Connect accounts

With a token, connect sessions add, pick or repair connections. Again the person does it on Scrape Weaver's page, so passwords and OAuth client secrets are only ever typed into Scrape Weaver. With a scoped token, the connections in a completed session are granted to it.

```ts
// Pick or connect GitHub accounts. `suggest` prefills a new OAuth app.
await weaver.connectSessions.create({ want: { kind: "oauth", app: "github" } });

// Pick or add logins of a site, and sign them in through the person's bridge.
await weaver.connectSessions.create({ want: { kind: "site", site: "shop" } });

// Sign a login in again, or authorize an OAuth account again (after SIGN_IN_REQUIRED
// or `needs_reauth`). A sign-in starts at once; the page is needed only for a CAPTCHA or a code.
await weaver.connectSessions.create({ want: { kind: "repair", connection: id } });
```

Wait for each one as above (`pollToken` isn't needed when you have a token). `connectSessions.cancel(id)` cancels one. A scoped token can give a connection back with `grant.release(id)`, or end the pairing with `grant.revoke()`.

## What you can do

- **Run a site capability as a login.** A capability is a named, tested operation on a site (`orders.list`). It runs with the login's session, which never leaves Scrape Weaver. A scoped token can't run a capability above its effect limit.

  ```ts
  const [login] = await weaver.connections.list({ site: "shop", kind: "site" });
  const result = await weaver.capabilities.run("shop", "orders.list", {
    connection: login!.id,
    input: { page: 1 },
  });
  ```

- **Send your own requests as a connection.** `connectionFetch` is a `fetch` that goes through Scrape Weaver. A site login's requests only go to the site's domains, with its session. An OAuth account's requests only go to the app's API domains, with its token. A `read` grant allows only `GET` and `HEAD`. Pass it to any code that takes a `fetch`, such as `run()` from `@scrapeloom/core`:

  ```ts
  import { run } from "@scrapeloom/core";
  import { connectionFetch } from "@scrapeloom/client";

  const data = await run(definition, { inputs, fetch: connectionFetch(weaver, login!.id) });
  ```

- **Call an OAuth provider yourself.** `connections.token(id)` returns a fresh access token for an OAuth account.

- **Check sessions.** `connections.check(id)` checks whether a login's session still works.

- **Find and run saved scrapers** (personal tokens). `scrapers.list()` answers one page of yours, or of everyone's public ones with `scope: "public"`. `scrapers.listAll()` goes through every page:

  ```ts
  for await (const scraper of weaver.scrapers.listAll({ q: "orders" })) {
    console.log(scraper.slug, scraper.inputs); // `inputs` is a JSON Schema
  }
  const { data } = await weaver.scrapers.run("orders", { inputs: { page: 1 } });
  ```

## Errors

Every method throws a `WeaverError` for an error response. Its `code` is one of `WeaverErrorCode`, for example `SIGN_IN_REQUIRED` (the login must sign in again), `NO_BRIDGE` (the user's bridge isn't running), `UNAUTHENTICATED` (the token was revoked, or its user lost access: pair again), `NOT_ALLOWED` (a scoped token can't do that), `OUTSIDE_DOMAINS` or `CAPABILITY_FAILED`. `retryable` says whether trying again later may work.

```ts
import { WeaverError } from "@scrapeloom/client";

try {
  await weaver.capabilities.run("shop", "orders.list", { connection: id });
} catch (error) {
  if (error instanceof WeaverError && error.code === "SIGN_IN_REQUIRED") {
    // Ask the person to sign in again: a `repair` connect session.
  }
}
```

## License

MIT
