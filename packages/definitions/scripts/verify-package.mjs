#!/usr/bin/env node
/**
 * Verifies @scrapeloom/definitions as a consumer would see it: packs it (and
 * @scrapeloom/core), checks the tarball, installs both into a fresh project,
 * runs a definition against a fixture fetch, imports a JSON definition, and
 * type-checks `OutputOf` under nodenext and bundler resolution.
 *
 * Usage: vp run verify:package   (build both packages first)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dirname, "..");
const coreDir = resolve(packageDir, "../core");
const work = mkdtempSync(join(tmpdir(), "scrapeloom-definitions-verify-"));
const sh = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
};

try {
  sh("pnpm", ["pack", "--pack-destination", work], packageDir);
  sh("pnpm", ["pack", "--pack-destination", work], coreDir);
  const tarballs = sh("ls", [work]).trim().split("\n");
  const tarball = tarballs.find((file) => file.startsWith("scrapeloom-definitions-"));
  const coreTarball = tarballs.find((file) => file.startsWith("scrapeloom-core-"));
  if (!tarball || !coreTarball) throw new Error("pnpm pack produced no tarball");
  console.log(`✓ packed ${tarball}`);

  const files = sh("tar", ["-tzf", tarball], work).trim().split("\n").sort();
  const unexpected = files.filter(
    (file) =>
      !/^package\/(dist\/index\.(mjs|d\.mts)|definitions\/[\w-]+\.json|package\.json|README\.md|LICENSE)$/.test(
        file,
      ),
  );
  if (unexpected.length > 0) fail(`unexpected files in tarball: ${unexpected.join(", ")}`);
  const definitionFiles = files.filter((file) => file.startsWith("package/definitions/"));
  if (definitionFiles.length < 23)
    fail(`expected at least 23 definition files, found ${definitionFiles.length}`);
  sh("tar", ["-xzf", tarball], work);
  const manifest = JSON.parse(readFileSync(join(work, "package", "package.json"), "utf8"));
  for (const [name, spec] of Object.entries({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
  })) {
    if (/^(catalog|workspace|link|file):/.test(spec))
      fail(`dependency ${name} has unpublishable specifier ${spec}`);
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
        "@scrapeloom/core": `file:../${coreTarball}`,
        "@scrapeloom/definitions": `file:../${tarball}`,
        typescript: "^5.9.0",
        "@types/node": "^22.0.0",
      },
    }),
  );
  sh("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], app);
  console.log("✓ installed alongside @scrapeloom/core");

  writeFileSync(
    join(app, "consumer.mjs"),
    `import { run } from "@scrapeloom/core";
import { catalog, product } from "@scrapeloom/definitions";
import productJson from "@scrapeloom/definitions/definitions/product.json" with { type: "json" };
const fetch = async (url) => {
  const response = new Response('<script type="application/ld+json">{"@type":"Product","name":"Widget","offers":{"price":"9.99","priceCurrency":"EUR"}}</script>', { headers: { "content-type": "text/html" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
};
const data = await run(product, { inputs: { url: "https://shop.example/w" }, fetch });
if (data.name !== "Widget" || data.price !== 9.99 || data.currency !== "EUR") throw new Error("unexpected " + JSON.stringify(data));
if (productJson.name !== "product") throw new Error("JSON export missing");
if (catalog.length < 23) throw new Error("catalog incomplete");
console.log("ok", data.name, data.price, data.currency);
`,
  );
  console.log(`✓ runtime: ${sh("node", ["consumer.mjs"], app).trim()}`);

  writeFileSync(
    join(app, "consumer.ts"),
    `import { run } from "@scrapeloom/core";
import { githubRepository, type InputsOf, type OutputOf, recipe } from "@scrapeloom/definitions";
export async function main() {
  const repo: OutputOf<typeof githubRepository> = await run<OutputOf<typeof githubRepository>>(githubRepository, {
    inputs: { owner: "a", repo: "b" } satisfies InputsOf<typeof githubRepository>,
  });
  const stars: number = repo.stars;
  const steps: string[] = (await run<OutputOf<typeof recipe>>(recipe, { inputs: { url: "https://x" } })).instructions;
  // @ts-expect-error not a field of the output
  repo.nope;
  return { stars, steps };
}
`,
  );
  const tsc = join(app, "node_modules", "typescript", "bin", "tsc");
  for (const resolution of [
    ["--module", "nodenext", "--moduleResolution", "nodenext"],
    ["--module", "esnext", "--moduleResolution", "bundler"],
  ]) {
    sh(
      "node",
      [
        tsc,
        "--noEmit",
        "--strict",
        "--target",
        "es2022",
        "--lib",
        "es2022,dom",
        "--types",
        "node",
        ...resolution,
        "consumer.ts",
      ],
      app,
    );
    console.log(`✓ types (${resolution[3]})`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (process.exitCode) console.error("Package verification failed");
else console.log("Package verification passed");
