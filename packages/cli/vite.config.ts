import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

// Tests run against the workspace *sources*, so they never depend on a stale build.
const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@scrapeloom\/core\/testing$/, replacement: source("core/src/testing/index.ts") },
      { find: /^@scrapeloom\/core\/yaml$/, replacement: source("core/src/yaml/index.ts") },
      { find: /^@scrapeloom\/core$/, replacement: source("core/src/index.ts") },
      { find: /^@scrapeloom\/definitions$/, replacement: source("definitions/src/index.ts") },
    ],
  },
  pack: {
    // `cli` is the `scrapeloom` binary; `index` exports `main()` for embedding and tests.
    entry: { cli: "src/cli.ts", index: "src/index.ts" },
    tsconfig: "tsconfig.build.json",
    dts: { generator: "tsgo" },
  },
});
