/**
 * Releases the published packages together, at one version: @scrapeloom/core,
 * @scrapeloom/definitions, @scrapeloom/cli, @scrapeloom/sites, @scrapeloom/client and
 * @scrapeloom/bridge (the list is `files` in bump.config.ts).
 *
 *   vp run release                # bumpp asks which version
 *   vp run release patch          # or minor, major, prerelease, 1.2.3, ...
 *   vp run release prerelease --preid beta
 *
 * Arguments are passed to bumpp (see bump.config.ts). Steps:
 * 1. Require a clean working tree and an npm login (`vp pm whoami`).
 * 2. Check, test, build and verify the packed packages (`release:check`).
 * 3. Bump every version, commit "release vX.Y.Z" and tag vX.Y.Z (bumpp).
 * 4. Publish to npm. Prereleases go to the `next` dist-tag, not `latest`.
 * 5. Push the commit and tag.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const run = (command: string, args: string[]) =>
  execFileSync(command, args, { cwd: root, stdio: "inherit" });
const output = (command: string, args: string[]) =>
  execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();

if (output("git", ["status", "--porcelain"])) {
  console.error("✗ Working tree is not clean. Commit or stash your changes first.");
  process.exit(1);
}

// Check the npm login before anything is bumped or tagged, so a missing
// login cannot leave a release commit and tag that exist only locally.
try {
  const user = output("vp", ["pm", "whoami"]);
  console.log(`✓ Logged in to npm as ${user}`);
} catch {
  console.error("✗ Not logged in to npm. Run `vp pm login` first.");
  process.exit(1);
}

run("vp", ["run", "release:check"]);

const before = output("git", ["rev-parse", "HEAD"]);
run("vpx", ["bumpp", ...process.argv.slice(2)]);
if (output("git", ["rev-parse", "HEAD"]) === before) {
  console.log("No version bump was made; nothing published.");
  process.exit(0);
}

const { version } = JSON.parse(
  readFileSync(resolve(root, "packages/core/package.json"), "utf8"),
) as { version: string };
const distTag = version.includes("-") ? "next" : "latest";

try {
  run("vp", ["pm", "publish", "-r", "--access", "public", "--tag", distTag]);
} catch {
  console.error(
    `\n✗ Publishing failed. The release commit and tag v${version} exist only locally.\n` +
      `  Fix the problem and run: vp pm publish -r --access public --tag ${distTag} && git push --follow-tags\n` +
      `  Or undo the bump with:   git tag -d v${version} && git reset --hard HEAD~1`,
  );
  process.exit(1);
}

run("git", ["push", "--follow-tags"]);
console.log(`\n✓ Released v${version} (npm dist-tag: ${distTag})`);
