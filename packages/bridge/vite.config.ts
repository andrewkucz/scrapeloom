import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

// Tests run against the workspace *sources*, so they never depend on a stale build.
const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [{ find: /^@scrapeloom\/sites$/, replacement: source("sites/src/index.ts") }],
  },
  test: {
    // The browser tests start Chromium and sign in to a local site.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  pack: {
    // `cli` is the `scrapeloom-bridge` binary; `index` exports the controller and client for
    // servers that test against a real bridge; `testing` a local sign-in site for those tests.
    entry: { cli: "src/cli.ts", index: "src/index.ts", testing: "src/testing/index.ts" },
    tsconfig: "tsconfig.build.json",
    dts: { generator: "tsgo" },
  },
});
