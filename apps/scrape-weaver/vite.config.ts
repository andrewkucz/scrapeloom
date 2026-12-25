import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import devServer from "@hono/vite-dev-server";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

// The dev server runs the API in this process, so give it the app's `.env`
// (auth secret, access list). Variables already set in the shell win.
const envFile = fileURLToPath(new URL(".env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Scrape Weaver runs against the workspace *sources*, so edits to core or the
// curated definitions show up on the next request without a rebuild.
const workspace = (path: string) =>
  fileURLToPath(new URL(`../../packages/${path}`, import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    // Serves the Hono API from the Vite dev server; everything outside /api goes to Vite.
    devServer({ entry: "server/app.ts", exclude: [/^(?!\/api(\/|$)).*/] }),
  ],
  resolve: {
    alias: [
      { find: /^@scrapeloom\/core\/yaml$/, replacement: workspace("core/src/yaml/index.ts") },
      { find: /^@scrapeloom\/core$/, replacement: workspace("core/src/index.ts") },
      { find: /^@scrapeloom\/definitions$/, replacement: workspace("definitions/src/index.ts") },
    ],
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
      build: {
        command: "tsc && vp build",
        dependsOn: [{ task: "build", from: "dependencies" }],
      },
    },
  },
});
