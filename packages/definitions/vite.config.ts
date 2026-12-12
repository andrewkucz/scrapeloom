import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

// Tests and scripts run against the core *sources*, so they never depend on a
// stale `@scrapeloom/core` build.
const core = (path: string) => fileURLToPath(new URL(`../core/src/${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@scrapeloom\/core\/testing$/, replacement: core("testing/index.ts") },
      { find: /^@scrapeloom\/core$/, replacement: core("index.ts") },
    ],
  },
  pack: {
    // `@scrapeloom/core` is a peer dependency, so it is never bundled. The build
    // tsconfig drops the `paths` mapping to core's sources (see its comment).
    tsconfig: "tsconfig.build.json",
    dts: { generator: "tsgo" },
  },
});
