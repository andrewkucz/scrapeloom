import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    // Vendored test fixtures must stay byte-identical to their upstream sources;
    // generated JSON Schemas are checked against their generator instead.
    ignorePatterns: ["**/tests/fixtures/**", "**/schema/*.schema.json"],
  },
  lint: {
    ignorePatterns: ["**/tests/fixtures/**"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  run: {
    cache: true,
  },
});
