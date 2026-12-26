import { defineConfig } from "bumpp";

// The published packages share one version (definitions peer-depends on core;
// the CLI depends on both; the bridge depends on sites; the client stands alone).
// `scripts/release.ts` runs bumpp, publishes, then pushes the commit and tag.
export default defineConfig({
  files: [
    "packages/core/package.json",
    "packages/definitions/package.json",
    "packages/cli/package.json",
    "packages/sites/package.json",
    "packages/client/package.json",
    "packages/bridge/package.json",
  ],
  commit: "release v%s",
  tag: "v%s",
  push: false,
});
