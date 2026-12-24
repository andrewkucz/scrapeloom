import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import api from "./app.ts";
import { closeBrowser } from "./network.ts";

const port = Number(process.env.PORT ?? 3000);
// The API fetches any URL it is given and has no authentication, so only
// listen on loopback unless told otherwise.
const hostname = process.env.HOST ?? "127.0.0.1";

const app = new Hono()
  .route("/", api)
  .use("/*", serveStatic({ root: "./dist" }))
  .get("*", serveStatic({ path: "./dist/index.html" }));

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`ScrapeLoom playground on http://${hostname}:${info.port}`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void closeBrowser();
    server.close(() => process.exit(0));
  });
}
