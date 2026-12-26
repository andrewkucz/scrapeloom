#!/usr/bin/env node
/**
 * Verifies @scrapeloom/bridge as a user would install it: packs it (with @scrapeloom/sites),
 * checks the tarball, installs it into a fresh project, runs the installed `scrapeloom-bridge`
 * binary offline (help, version, a refused command, pairing into a throwaway home), and imports
 * the library and testing entries.
 *
 * Usage: vp run verify:package   (build both packages first; no browser is needed)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "scrapeloom-bridge-verify-"));
const sh = (command, args, cwd, env = process.env, stderr = "inherit") =>
  execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", stderr],
  });
const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
};

try {
  for (const dir of [packageDir, resolve(packageDir, "../sites")]) {
    sh("pnpm", ["pack", "--pack-destination", work], dir);
  }
  const tarballs = sh("ls", [work]).trim().split("\n");
  const find = (prefix) => {
    const tarball = tarballs.find((file) => file.startsWith(prefix));
    if (!tarball) throw new Error(`pnpm pack produced no ${prefix}* tarball`);
    return tarball;
  };
  const tarball = find("scrapeloom-bridge-");
  console.log(`✓ packed ${tarball}`);

  const files = sh("tar", ["-tzf", tarball], work).trim().split("\n").sort();
  const unexpected = files.filter(
    (file) =>
      !/^package\/(dist\/[\w.-]+\.(mjs|d\.mts)|package\.json|README\.md|LICENSE)$/.test(file),
  );
  if (unexpected.length > 0) fail(`unexpected files in tarball: ${unexpected.join(", ")}`);
  sh("tar", ["-xzf", tarball], work);
  const manifest = JSON.parse(readFileSync(join(work, "package", "package.json"), "utf8"));
  for (const [name, spec] of Object.entries({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
  })) {
    if (/^(catalog|workspace|link|file):/.test(spec))
      fail(`dependency ${name} has unpublishable specifier ${spec}`);
  }
  if (manifest.bin?.["scrapeloom-bridge"] !== "./dist/cli.mjs") {
    fail("bin.scrapeloom-bridge is not ./dist/cli.mjs");
  }
  console.log(`✓ manifest and ${files.length} files`);

  const app = join(work, "app");
  sh("mkdir", ["-p", app]);
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({
      name: "consumer",
      private: true,
      type: "module",
      dependencies: {
        "@scrapeloom/bridge": `file:../${tarball}`,
        "@scrapeloom/sites": `file:../${find("scrapeloom-sites-")}`,
      },
    }),
  );
  sh("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], app);
  console.log("✓ installed");

  const home = join(work, "home");
  // CI runners set FORCE_COLOR; plain output keeps the text checks below exact.
  const { FORCE_COLOR: _, ...plainEnv } = process.env;
  const env = { ...plainEnv, NO_COLOR: "1", SCRAPELOOM_BRIDGE_HOME: home };
  const bin = join(app, "node_modules", ".bin", "scrapeloom-bridge");
  const bridge = (...args) => sh(bin, args, app, env);

  if (!bridge("--help").includes("Usage: npx @scrapeloom/bridge@latest")) fail("--help");
  if (bridge("--version").trim() !== manifest.version) fail("--version");
  try {
    sh(bin, ["serve"], app, env, "pipe");
    fail("an unknown command succeeded");
  } catch (error) {
    if (error.status !== 2) fail(`an unknown command exited ${error.status}, not 2`);
  }
  bridge("pair", "--server", "https://weaver.example.com", "--token", "swb_verify");
  const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
  if (config.server !== "https://weaver.example.com" || config.token !== "swb_verify") {
    fail(`pair saved ${JSON.stringify(config)}`);
  }
  if (
    process.platform !== "win32" &&
    (statSync(join(home, "config.json")).mode & 0o777) !== 0o600
  ) {
    fail("the config file is readable by others");
  }
  console.log("✓ help, version, usage errors, pair");

  writeFileSync(
    join(app, "check.mjs"),
    `import { BrowserController, answerCommand, silentLogger, socketUrl } from "@scrapeloom/bridge";
import { startFixtureSite } from "@scrapeloom/bridge/testing";
if (typeof BrowserController !== "function") throw new Error("no BrowserController");
if (socketUrl("https://w.example") !== "wss://w.example/api/bridge/connect") throw new Error("socketUrl");
const reply = await answerCommand(new BrowserController({ headless: true, allowPrivate: false }), silentLogger, "1", { op: "evaluate" });
if (reply.ok || reply.code !== "invalid") throw new Error("an invalid command was not refused");
const site = await startFixtureSite({ email: "a@b.test", password: "pw" });
const res = await fetch(site.url + "/api/me");
await site.close();
if (res.status !== 401) throw new Error("fixture site");
console.log("ok");`,
  );
  if (sh("node", ["check.mjs"], app).trim() !== "ok") fail("importing the library");
  console.log("✓ library and testing entries");
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (process.exitCode) console.error("Package verification failed");
