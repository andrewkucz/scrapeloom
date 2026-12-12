/**
 * Re-runs every definition against its recorded fixtures and writes the
 * output into the definition's `example` (like `vitest -u` for snapshots).
 * Review the diff before committing: the example is documentation.
 *
 * Usage: vp run update:examples [name...]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run, type ScraperDefinition } from "@scrapeloom/core";
import { loadFixtures, replayFetch } from "@scrapeloom/core/testing";

const root = join(import.meta.dirname, "..");
const only = process.argv.slice(2);

for (const file of readdirSync(join(root, "definitions")).filter((name) =>
  name.endsWith(".json"),
)) {
  const name = file.replace(/\.json$/, "");
  if (only.length > 0 && !only.includes(name)) continue;
  const path = join(root, "definitions", file);
  const definition = JSON.parse(readFileSync(path, "utf8")) as ScraperDefinition;
  const fixtures = await loadFixtures(join(root, "tests", "fixtures", file));
  const output = await run(definition, {
    fetch: replayFetch(fixtures),
    ...(definition.exampleInputs ? { inputs: definition.exampleInputs } : {}),
  });
  const updated = { ...definition, example: output };
  writeFileSync(path, `${JSON.stringify(updated, null, 2)}\n`);
  console.log(`✓ ${name}`);
}
