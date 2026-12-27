import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import api from "./app.ts";
import { ensureSchema } from "./auth.ts";
import { bridges } from "./bridge/registry.ts";
import { attachBridgeSocket } from "./bridge/socket.ts";
import { queue } from "./jobs/index.ts";
import { connectSweeper } from "./connect/store.ts";
import { closeBrowser } from "./network.ts";
import { oauthRefresher } from "./oauth/scheduler.ts";
import { isPagePath, PAGE_HEADERS } from "./page-headers.ts";
import { secrets } from "./secrets.ts";
import { sessionChecks } from "./sites/index.ts";

const port = Number(process.env.PORT ?? 3000);
// The API fetches any URL it is given (for signed-in users only), so listen on
// loopback unless told otherwise: put a TLS proxy in front to expose it.
const hostname = process.env.HOST ?? "127.0.0.1";

const app = new Hono()
  .route("/", api)
  .use("/*", async (c, next) => {
    await next();
    if (isPagePath(c.req.path)) {
      for (const [name, value] of Object.entries(PAGE_HEADERS)) c.res.headers.set(name, value);
    }
  })
  .use("/*", serveStatic({ root: "./dist" }))
  .get("*", serveStatic({ path: "./dist/index.html" }));

if (process.env.NODE_ENV === "production" && !process.env.BETTER_AUTH_SECRET) {
  console.error(
    "BETTER_AUTH_SECRET is not set. Generate one with `openssl rand -base64 32` and set it in the environment or apps/scrape-weaver/.env.",
  );
  process.exit(1);
}

if (process.env.NODE_ENV === "production") {
  // Logins, sessions and OAuth tokens are sealed with this key: refuse to run without it.
  try {
    if (!process.env.SCRAPE_WEAVER_SECRET_KEY) throw new Error("not set");
    secrets();
  } catch {
    console.error(
      "SCRAPE_WEAVER_SECRET_KEY is missing or not 32 bytes. Generate one with `openssl rand -base64 32` and set it in the environment or apps/scrape-weaver/.env. Keep it: what's sealed with it can't be read without it.",
    );
    process.exit(1);
  }
  if (!process.env.BETTER_AUTH_URL) {
    console.warn(
      "BETTER_AUTH_URL is not set: links in API answers and the OAuth callback URL will follow the Host header. Set it to the public URL.",
    );
  }
}

await ensureSchema();

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`Scrape Weaver on http://${hostname}:${info.port}`);
});
// Bridges connect with a WebSocket on the same port.
attachBridgeSocket(server);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    oauthRefresher.stop();
    connectSweeper.stop();
    sessionChecks.stop();
    bridges.closeAll();
    queue.close();
    void closeBrowser();
    server.close(() => process.exit(0));
  });
}
