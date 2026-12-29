#!/usr/bin/env node
/**
 * Generates the definition JSON Schema from the TypeScript definition types,
 * so it cannot drift from them. Writes two identical copies:
 * - schema/scraper-definition.schema.json, shipped in the npm package;
 * - docs/schema/v<format version>/definition.json at the repository root,
 *   served by GitHub Pages at DEFINITION_SCHEMA_URL. Earlier versions' files
 *   stay in place: stored definitions point at them.
 *
 * Usage: node scripts/generate-schema.mjs [--check]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { createGenerator } from "ts-json-schema-generator";
import { DEFINITION_FORMAT_VERSION, DEFINITION_SCHEMA_URL } from "../src/definition/format.ts";

const root = resolve(import.meta.dirname, "..");
const outputs = [
  resolve(root, "schema/scraper-definition.schema.json"),
  resolve(root, `../../docs/schema/v${DEFINITION_FORMAT_VERSION}/definition.json`),
];

export function generateSchema() {
  const schema = createGenerator({
    path: resolve(root, "src/types/definition.ts"),
    type: "ScraperDefinition",
    skipTypeCheck: true,
    additionalProperties: false,
    expose: "export",
    topRef: true,
  }).createSchema("ScraperDefinition");

  // Allow vendor extension keys (`x-*`) wherever unknown keys are rejected,
  // mirroring validateDefinition().
  const allowExtensions = (node) => {
    if (Array.isArray(node)) return node.forEach(allowExtensions);
    if (!node || typeof node !== "object") return;
    if (node.additionalProperties === false && node.properties) {
      node.patternProperties = { "^x-": {}, ...node.patternProperties };
    }
    Object.values(node).forEach(allowExtensions);
  };
  allowExtensions(schema);

  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: DEFINITION_SCHEMA_URL,
    title: "ScrapeLoom scraper definition",
    description: "A declarative, JSON-serializable scraper definition for @scrapeloom/core.",
    ...Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$schema")),
  };
}

const text = `${JSON.stringify(generateSchema(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  const stale = outputs.filter((path) => !existsSync(path) || readFileSync(path, "utf8") !== text);
  if (stale.length > 0) {
    for (const path of stale) console.error(`${relative(root, path)} is out of date`);
    console.error("Run `vp run generate:schema`");
    process.exit(1);
  }
  console.log("Definition schema is up to date");
} else {
  for (const path of outputs) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    console.log(`Wrote ${path}`);
  }
}
