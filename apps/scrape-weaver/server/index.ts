import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import api from "./app.ts";
import { ensureAuthSchema } from "./auth.ts";
import { closeBrowser } from "./network.ts";

const port = Number(process.env.PORT ?? 3000);
// The API fetches any URL it is given (for signed-in users only), so listen on
// loopback unless told otherwise: put a TLS proxy in front to expose it.
const hostname = process.env.HOST ?? "127.0.0.1";

const app = new Hono()
  .route("/", api)
  .use("/*", serveStatic({ root: "./dist" }))
  .get("*", serveStatic({ path: "./dist/index.html" }));

if (process.env.NODE_ENV === "production" && !process.env.BETTER_AUTH_SECRET) {
  console.error(
    "BETTER_AUTH_SECRET is not set. Generate one with `openssl rand -base64 32` and set it in the environment or apps/scrape-weaver/.env.",
  );
  process.exit(1);
}

await ensureAuthSchema();

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`Scrape Weaver on http://${hostname}:${info.port}`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void closeBrowser();
    server.close(() => process.exit(0));
  });
}
