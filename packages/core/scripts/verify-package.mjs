#!/usr/bin/env node
/**
 * Verifies @scrapeloom/core as a consumer would see it:
 *
 * 1. Packs the package with pnpm (catalog: specifiers are rewritten).
 * 2. Checks the tarball's manifest and file list.
 * 3. Installs the tarball into a fresh project outside the monorepo.
 * 4. Runs ESM code against it (no network: a fixture fetch is injected).
 * 5. Type-checks consumer code with `nodenext` and `bundler` resolution.
 *
 * Usage: vp run verify:package   (run `vp run build` first)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "scrapeloom-verify-"));
const sh = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
};

try {
  // 1. Pack
  sh("pnpm", ["pack", "--pack-destination", work], packageDir);
  const tarball = sh("ls", [work])
    .trim()
    .split("\n")
    .find((file) => file.endsWith(".tgz"));
  if (!tarball) throw new Error("pnpm pack produced no tarball");
  console.log(`✓ packed ${tarball}`);

  // 2. Manifest and files
  sh("tar", ["-xzf", tarball], work);
  const manifest = JSON.parse(readFileSync(join(work, "package", "package.json"), "utf8"));
  if (manifest.name !== "@scrapeloom/core") fail(`unexpected name ${manifest.name}`);
  if (manifest.publishConfig?.access !== "public") fail("publishConfig.access must be public");
  for (const [name, spec] of Object.entries({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
  })) {
    if (/^(catalog|workspace|link|file):/.test(spec))
      fail(`dependency ${name} has unpublishable specifier ${spec}`);
  }
  const files = sh("tar", ["-tzf", tarball], work).trim().split("\n").sort();
  const unexpected = files.filter(
    (file) =>
      !/^package\/(dist\/[\w-]+\.(mjs|d\.mts)|schema\/scraper-definition\.schema\.json|package\.json|README\.md|LICENSE)$/.test(
        file,
      ),
  );
  if (unexpected.length > 0) fail(`unexpected files in tarball: ${unexpected.join(", ")}`);
  for (const required of [
    "package/dist/index.mjs",
    "package/dist/index.d.mts",
    "package/dist/testing.mjs",
    "package/dist/testing.d.mts",
    "package/dist/yaml.mjs",
    "package/dist/yaml.d.mts",
    "package/schema/scraper-definition.schema.json",
    "package/README.md",
    "package/LICENSE",
  ]) {
    if (!files.includes(required)) fail(`missing ${required}`);
  }
  console.log(`✓ manifest and files: ${files.map((f) => f.replace("package/", "")).join(", ")}`);

  // Only the `./yaml` entry may import the optional `yaml` peer dependency.
  if (manifest.exports?.["./yaml"] !== "./dist/yaml.mjs") fail("missing ./yaml export");
  if (manifest.peerDependenciesMeta?.yaml?.optional !== true)
    fail("yaml must be an optional peer dependency");
  if (manifest.dependencies?.yaml) fail("yaml must not be a runtime dependency");
  const importsYaml = files.filter(
    (file) =>
      file.endsWith(".mjs") &&
      /\bfrom\s*["']yaml["']|\bimport\s*\(?\s*["']yaml["']/.test(
        readFileSync(join(work, file), "utf8"),
      ),
  );
  if (importsYaml.join() !== "package/dist/yaml.mjs")
    fail(`only dist/yaml.mjs may import "yaml"; found: ${importsYaml.join(", ") || "none"}`);
  console.log("✓ yaml is imported only by the ./yaml entry");

  // 3. Install into a fresh consumer project
  const app = join(work, "app");
  sh("mkdir", ["-p", app]);
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify(
      {
        name: "consumer",
        private: true,
        type: "module",
        dependencies: {
          "@scrapeloom/core": `file:../${tarball}`,
          zod: "^4.0.0",
          yaml: "^2.6.0",
          typescript: "^5.9.0",
          "@types/node": "^22.0.0",
        },
      },
      null,
      2,
    ),
  );
  sh("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], app);
  console.log("✓ installed as a normal dependency");

  // 4. Run
  writeFileSync(
    join(app, "consumer.mjs"),
    `import { run, ScraperInputError, isScraperError } from "@scrapeloom/core";
const fetch = async (url) => {
  const response = new Response('<h1>Widget</h1><script type="application/ld+json">{"@type":"Product","offers":{"price":"9.99"}}</script>', { headers: { "content-type": "text/html" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
};
const definition = {
  name: "consumer",
  inputs: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  source: { type: "html", url: "https://shop.example/p/{id}" },
  extract: { fields: { title: { css: "h1" }, price: { from: "jsonLd", jsonata: "offers.price", transform: "number" } } },
  example: { title: "Widget", price: 9.99 },
};
const result = await run(definition, { inputs: { id: "1" }, fetch });
if (JSON.stringify(result) !== '{"title":"Widget","price":9.99}') throw new Error("unexpected result " + JSON.stringify(result));
const schema = (await import("@scrapeloom/core/schema.json", { with: { type: "json" } })).default;
if (schema.title !== "ScrapeLoom scraper definition") throw new Error("schema.json export missing");
const { DEFINITION_SCHEMA_URL, ScraperOutputValidationError } = await import("@scrapeloom/core");
if (schema.$id !== DEFINITION_SCHEMA_URL) throw new Error("schema.json $id does not match DEFINITION_SCHEMA_URL");
const invalidOutput = await run({ ...definition, $schema: DEFINITION_SCHEMA_URL, output: { type: "object", properties: { price: { type: "string" } } } }, { inputs: { id: "1" }, fetch }).catch((e) => e);
if (!(invalidOutput instanceof ScraperOutputValidationError) || invalidOutput.origin !== "definition") throw new Error("expected output schema validation");
const error = await run(definition, { fetch }).catch((e) => e);
if (!(error instanceof ScraperInputError) || !isScraperError(error, "INVALID_INPUT")) throw new Error("expected ScraperInputError");
const { testScraper, replayFetch, recordFetch } = await import("@scrapeloom/core/testing");
const recorder = recordFetch(fetch);
await run(definition, { inputs: { id: "1" }, fetch: recorder.fetch });
const test = await testScraper({ ...definition, exampleInputs: { id: "1" } }, { fixtures: recorder.fixtures() });
if (!test.pass) throw new Error("testScraper failed: " + JSON.stringify(test.differences));
if (typeof replayFetch !== "function") throw new Error("testing export missing");
const { checkScraper, checkScrapers } = await import("@scrapeloom/core");
const check = await checkScraper({ ...definition, exampleInputs: { id: "1" } }, { fetch });
if (check.status !== "ok" || JSON.parse(JSON.stringify(check)).status !== "ok") throw new Error("checkScraper failed: " + JSON.stringify(check));
const [invalid] = await checkScrapers([definition], { fetch });
if (invalid.status !== "invalid" || invalid.error.code !== "INVALID_INPUT") throw new Error("checkScrapers failed: " + JSON.stringify(invalid));
const { parseDefinition } = await import("@scrapeloom/core/yaml");
const yamlDefinition = parseDefinition("name: consumer\\nsource: { type: html, url: 'https://shop.example/p/{id}' }\\nextract: { fields: { title: { css: h1 } } }\\nexample: { title: Widget, released: 2024-05-01 }\\n");
if (yamlDefinition.example.released !== "2024-05-01") throw new Error("YAML dates must stay strings");
if (JSON.stringify(await run(yamlDefinition, { inputs: { id: "1" }, fetch })) !== '{"title":"Widget"}') throw new Error("YAML definition run failed");
const yamlError = (() => { try { parseDefinition("name: a\\nname: b\\n"); } catch (e) { return e; } })();
if (!isScraperError(yamlError, "INVALID_DEFINITION") || yamlError.issues[0]?.line !== 2) throw new Error("expected a located ScraperDefinitionError");
const { inspect } = await import("@scrapeloom/core");
const report = await inspect({ content: "<h1>Widget</h1>", url: "https://shop.example/" });
if (report.format !== "html") throw new Error("inspect failed");
console.log("ok", JSON.stringify(result));
`,
  );
  const output = sh("node", ["consumer.mjs"], app).trim();
  console.log(`✓ runtime: ${output}`);

  // 5. Type-check consumer code
  writeFileSync(
    join(app, "consumer.ts"),
    `import { checkScraper, defineScraper, run, runWithReport, type ScraperCheckResult, type ScraperCheckStatus, type ScraperDefinition, ScraperOutputValidationError } from "@scrapeloom/core";
import { testScraper, type ScraperTestResult } from "@scrapeloom/core/testing";
import { parseDefinition, type DefinitionFormat } from "@scrapeloom/core/yaml";
import { z } from "zod";
const definition = defineScraper({
  name: "typed",
  source: { type: "json", url: "https://api.example/items{?page}" },
  extract: { jsonata: "items", all: true, fields: { id: { path: "/id" } } },
  example: [{ id: 1 }],
}) satisfies ScraperDefinition;
interface Item { id: number }
export async function main() {
  const untyped = await run(definition);
  const unknownCheck: unknown = untyped;
  const explicit: Item[] = await run<Item[]>(definition, { inputs: { page: 1 }, fetchOptions: { headers: { "x-a": "b" } } });
  const inferred = await run(definition, { schema: z.array(z.object({ id: z.number() })) });
  const id: number = inferred[0]!.id;
  const report = await runWithReport(definition, { schema: z.array(z.object({ id: z.number() })).transform((items) => items.length) });
  const count: number = report.data;
  // @ts-expect-error unknown is not assignable without a generic or schema
  const notTyped: Item[] = untyped;
  const tested: ScraperTestResult = await testScraper(definition, { mode: "subset", minCoverage: 1 });
  const coverage: number | undefined = report.fields[0]?.coverage;
  const checked: ScraperCheckResult = await checkScraper(definition, { mode: "shape", minCoverage: 0.9, timeout: 1000 });
  const status: ScraperCheckStatus = checked.status;
  // @ts-expect-error not a status
  const badStatus: ScraperCheckStatus = "fine";
  const format: DefinitionFormat = "yaml";
  const parsed: ScraperDefinition = parseDefinition("name: x", { format });
  return { unknownCheck, explicit, id, count, notTyped, tested, coverage, status, badStatus, parsed, ScraperOutputValidationError };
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
