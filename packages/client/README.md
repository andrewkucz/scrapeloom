# @scrapeloom/client

A typed client for the [Scrape Weaver](https://github.com/andrewkucz/scrapeloom/tree/main/apps/scrape-weaver) API (`/api/v1`). Use it from your own server to act as a user's signed-in accounts without holding their passwords, cookies or OAuth tokens yourself.

```sh
npm install @scrapeloom/client
```

It has no dependencies and needs Node.js 22.18 or later (or any runtime with `fetch`).

## Set up

Make an API token in Scrape Weaver (Settings › API tokens). It starts with `swk_` and acts as the user who made it. Keep it on your server.

```ts
import { createWeaverClient } from "@scrapeloom/client";

const weaver = createWeaverClient({
  url: "https://weaver.example.com",
  token: process.env.SCRAPE_WEAVER_TOKEN!,
});
const { user } = await weaver.me();
```

## What you can do

- **Run a site capability as a login.** A capability is a named, tested operation on a site (`orders.list`). It runs with the login's session, which never leaves Scrape Weaver.

  ```ts
  const [login] = await weaver.connections.list({ site: "shop", kind: "site" });
  const result = await weaver.capabilities.run("shop", "orders.list", {
    connection: login.id,
    input: { page: 1 },
  });
  ```

- **Send your own requests as a connection.** `connectionFetch` is a `fetch` that goes through Scrape Weaver. A site login's requests only go to the site's domains, with its session. An OAuth account's requests only go to the app's API domains, with its token. Pass it to any code that takes a `fetch`, such as `run()` from `@scrapeloom/core`:

  ```ts
  import { run } from "@scrapeloom/core";
  import { connectionFetch } from "@scrapeloom/client";

  const data = await run(definition, { inputs, fetch: connectionFetch(weaver, login.id) });
  ```

- **Connect OAuth accounts.** Register an OAuth app once, then send the person's browser to the link `connect` returns. After they allow access, the browser goes back to `returnTo` with `connection=<id>` (or `error=<message>`) and your `state` added. Its origin must be listed in the server's `SCRAPE_WEAVER_RETURN_ORIGINS`.

  ```ts
  const { url } = await weaver.oauthApps.connect("github", {
    label: "Work",
    returnTo: "https://app.example.com/connected",
    state: mySignedState,
  });
  // Later, whenever you need to call the provider yourself:
  const { accessToken } = await weaver.connections.token(connectionId);
  ```

  Pass `connection: <id>` instead of a label to connect an existing account again, for example after it shows `needs_reauth`.

- **Sign in and check sessions.** `connections.signIn(id)` starts a sign-in in the user's bridge and returns the Scrape Weaver page where they can watch it or step in. `connections.check(id)` checks whether the session still works.

- **Run saved scrapers.** `scrapers.run(id, { inputs, connection })`.

## Errors

Every method throws a `WeaverError` for an error response. Its `code` is one of `WeaverErrorCode`, for example `SIGN_IN_REQUIRED` (the login must sign in again), `NO_BRIDGE` (the user's bridge isn't running), `OUTSIDE_DOMAINS` or `CAPABILITY_FAILED`. `retryable` says whether trying again later may work.

```ts
import { WeaverError } from "@scrapeloom/client";

try {
  await weaver.capabilities.run("shop", "orders.list", { connection: id });
} catch (error) {
  if (error instanceof WeaverError && error.code === "SIGN_IN_REQUIRED") {
    // Ask the person to sign in again.
  }
}
```

## License

MIT
