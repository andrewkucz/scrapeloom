#!/usr/bin/env node
/**
 * Verifies @scrapeloom/cli as a user would install it: packs it (with
 * @scrapeloom/core and @scrapeloom/definitions), checks the tarball, installs
 * it into a fresh project, and runs the installed `scrapeloom` binary offline
 * (help, validate, a run replaying fixtures, inspect on a file, schema).
 *
 * Usage: vp run verify:package   (build the three packages first)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "scrapeloom-cli-verify-"));
const sh = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
};

try {
  for (const dir of [
    packageDir,
    resolve(packageDir, "../core"),
    resolve(packageDir, "../definitions"),
  ]) {
    sh("pnpm", ["pack", "--pack-destination", work], dir);
  }
  const tarballs = sh("ls", [work]).trim().split("\n");
  const find = (prefix) => {
    const tarball = tarballs.find((file) => file.startsWith(prefix));
    if (!tarball) throw new Error(`pnpm pack produced no ${prefix}* tarball`);
    return tarball;
  };
  const tarball = find("scrapeloom-cli-");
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
  if (manifest.bin?.scrapeloom !== "./dist/cli.mjs") fail("bin.scrapeloom is not ./dist/cli.mjs");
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
        "@scrapeloom/cli": `file:../${tarball}`,
        "@scrapeloom/core": `file:../${find("scrapeloom-core-")}`,
        "@scrapeloom/definitions": `file:../${find("scrapeloom-definitions-")}`,
      },
    }),
  );
  sh("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], app);
  console.log("✓ installed");

  const bin = join(app, "node_modules", ".bin", "scrapeloom");
  // CI runners set FORCE_COLOR; plain output keeps the text checks below exact.
  const { FORCE_COLOR: _, ...plainEnv } = process.env;
  const scrapeloom = (...args) =>
    execFileSync(bin, args, {
      cwd: app,
      encoding: "utf8",
      // Status lines go to stderr. If the command fails, the error thrown includes them.
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...plainEnv, NO_COLOR: "1" },
    });

  if (!scrapeloom("--help").includes("Usage: scrapeloom <command>")) fail("--help");
  if (scrapeloom("--version").trim() !== manifest.version) fail("--version");
  if (!scrapeloom("validate", "curated:*").includes("✓ curated:npm-package")) fail("validate");

  writeFileSync(
    join(app, "fixtures.json"),
    JSON.stringify({
      version: 1,
      fixtures: [
        {
          request: { method: "GET", url: "https://shop.example/w" },
          response: {
            status: 200,
            headers: { "content-type": "text/html" },
            body: '<script type="application/ld+json">{"@type":"Product","name":"Widget","offers":{"price":"9.99","priceCurrency":"EUR"}}</script>',
          },
        },
      ],
    }),
  );
  const product = JSON.parse(
    scrapeloom("run", "product", "-i", "url=https://shop.example/w", "--fixtures", "fixtures.json"),
  );
  if (product.name !== "Widget" || product.price !== 9.99) fail(`run: ${JSON.stringify(product)}`);
  console.log(`✓ run: ${product.name} ${product.price} ${product.currency}`);

  writeFileSync(
    join(app, "page.html"),
    "<html><head><title>Hello</title></head><body><h1>Hi</h1></body></html>",
  );
  if (
    !scrapeloom("inspect", "page.html", "--base-url", "https://a.example/").includes("Suggestions")
  ) {
    fail("inspect");
  }
  if (!JSON.parse(scrapeloom("schema")).$id) fail("schema");
  console.log("✓ inspect, schema");
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (process.exitCode) console.error("Package verification failed");
