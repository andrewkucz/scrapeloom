import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    // `@scrapeloom/core`, `@scrapeloom/core/testing` (kept separate so the
    // main entry never references Node-only modules), and `@scrapeloom/core/yaml`
    // (kept separate so only it imports the optional `yaml` peer dependency).
    entry: { index: "src/index.ts", testing: "src/testing/index.ts", yaml: "src/yaml/index.ts" },
    deps: {
      // tsdown <0.23 compatibility: resolve external dependency subpaths.
      // Remove to preserve subpath imports as written (the new default).
      // https://tsdown.dev/options/dependencies#deps-resolvedepsubpath
      resolveDepSubpath: true,
    },
    dts: {
      generator: "tsgo",
    },
    exports: {
      // `exports` is regenerated on every build; keep the JSON Schema subpath.
      customExports: {
        "./schema.json": "./schema/scraper-definition.schema.json",
      },
    },
  },
});
