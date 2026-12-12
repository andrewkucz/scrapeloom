import { defineConfig } from "bumpp";

// Both published packages share one version (definitions peer-depends on core).
// `scripts/release.ts` runs bumpp, publishes, then pushes the commit and tag.
export default defineConfig({
  files: ["packages/core/package.json", "packages/definitions/package.json"],
  commit: "release v%s",
  tag: "v%s",
  push: false,
});
