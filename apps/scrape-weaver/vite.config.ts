import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import devServer from "@hono/vite-dev-server";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite-plus";
import { defineConfig } from "vite-plus";
import { isPagePath, PAGE_HEADERS } from "./server/page-headers.ts";

// The dev server runs the API in this process, so give it the app's `.env`
// (auth secret, access list). Variables already set in the shell win.
const envFile = fileURLToPath(new URL(".env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Scrape Weaver runs against the workspace *sources*, so edits to core or the
// curated definitions show up on the next request without a rebuild.
const workspace = (path: string) =>
  fileURLToPath(new URL(`../../packages/${path}`, import.meta.url));

/** Where bridges connect (`BRIDGE_PATH` in `@scrapeloom/sites`). */
const BRIDGE_PATH = "/api/bridge/connect";

/**
 * Accepts bridge WebSockets in `vp dev`, like `server/index.ts` does in production. Only the
 * bridge's path is handled; Vite's HMR socket (protocol `vite-hmr`) is left alone.
 */
function bridgeSocket(): Plugin {
  return {
    name: "scrape-weaver:bridge-socket",
    configureServer(server) {
      server.httpServer?.on("upgrade", (req, socket, head) => {
        if ((req.url ?? "").split("?")[0] !== BRIDGE_PATH) return;
        server
          .ssrLoadModule("/server/bridge/socket.ts")
          .then((mod) =>
            (mod as typeof import("./server/bridge/socket.ts")).handleBridgeUpgrade(
              req,
              socket,
              head,
            ),
          )
          .catch((error: unknown) => {
            console.error("[bridge] Upgrade failed", error);
            socket.destroy();
          });
      });
    },
  };
}

/** The pages' framing headers in `vp dev`, as `server/index.ts` sends them in production. */
function pageHeaders(): Plugin {
  return {
    name: "scrape-weaver:page-headers",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (isPagePath((req.url ?? "/").split("?")[0]!)) {
          for (const [name, value] of Object.entries(PAGE_HEADERS)) res.setHeader(name, value);
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    pageHeaders(),
    // Serves the Hono API from the Vite dev server; everything outside /api goes to Vite.
    devServer({ entry: "server/app.ts", exclude: [/^(?!\/api(\/|$)).*/] }),
    bridgeSocket(),
  ],
  resolve: {
    alias: [
      { find: /^@scrapeloom\/core\/yaml$/, replacement: workspace("core/src/yaml/index.ts") },
      { find: /^@scrapeloom\/core$/, replacement: workspace("core/src/index.ts") },
      { find: /^@scrapeloom\/definitions$/, replacement: workspace("definitions/src/index.ts") },
      { find: /^@scrapeloom\/sites$/, replacement: workspace("sites/src/index.ts") },
      { find: /^@scrapeloom\/client$/, replacement: workspace("client/src/index.ts") },
    ],
  },
  test: {
    // The server logs the failures these tests cause on purpose. Show a test's output only
    // when it fails.
    silent: "passed-only",
    // Each test file gets its own in-memory database and a throwaway secrets key.
    env: {
      SCRAPE_WEAVER_DATABASE: ":memory:",
      SCRAPE_WEAVER_SECRET_KEY: "dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXktdGVzdC0=",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
      BETTER_AUTH_URL: "https://weaver.test",
      SCRAPE_WEAVER_ALLOWED_EMAILS: "@example.com",
    },
  },
  build: {
    // CodeMirror (with the HTML mode's embedded JS/CSS parsers) and `yaml` make up most
    // of the bundle; none of the engine ships to the browser.
    chunkSizeWarningLimit: 1200,
  },
  run: {
    tasks: {
      // The production server. Never cached: caching would replay it, and an
      // uncached task also sees the shell's environment (secret, access list).
      start: {
        command: "NODE_ENV=production node --env-file-if-exists=.env server/index.ts",
        cache: false,
      },
      // `vp run start` (production) imports the packages' built dist/, so build them first.
      // `--paths null` type-checks against that dist/ too: the packages' sources may use syntax
      // that `erasableSyntaxOnly` forbids here, since they're compiled.
      build: {
        command: "tsc --paths null && vp build",
        dependsOn: [{ task: "build", from: "dependencies" }],
      },
    },
  },
});
