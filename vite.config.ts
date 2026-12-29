import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    // Vendored test fixtures must stay byte-identical to their upstream sources;
    // generated JSON Schemas are checked against their generator instead.
    ignorePatterns: ["**/tests/fixtures/**", "**/schema/*.schema.json", "docs/schema/**"],
  },
  lint: {
    ignorePatterns: ["**/tests/fixtures/**"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  run: {
    cache: true,
    tasks: {
      // Never cache or replay a release. Uncached tasks also run without file
      // tracking, which the release script's nested `vp` commands need.
      release: { command: "vpx scripts/release.ts", cache: false },
      "release:dry": {
        command: [
          // Publishing needs an npm login: fail before the slow checks, not after the bump.
          "vp pm whoami",
          "vp run release:check",
          "vp pm publish -r --access public --dry-run --no-git-checks",
        ],
        cache: false,
      },
    },
  },
});
