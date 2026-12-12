#!/usr/bin/env node
/**
 * Generates schema/scraper-definition.schema.json from the TypeScript
 * definition types, so the published JSON Schema cannot drift from them.
 *
 * Usage: node scripts/generate-schema.mjs [--check]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createGenerator } from "ts-json-schema-generator";

const root = resolve(import.meta.dirname, "..");
const output = resolve(root, "schema/scraper-definition.schema.json");
// The definition format version is the package's major version (DEFINITION_FORMAT_VERSION in
// src/definition/format.ts; a test keeps the two in sync).
const major = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version.split(".")[0];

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
    $id: `https://unpkg.com/@scrapeloom/core@${major}/schema/scraper-definition.schema.json`,
    title: "ScrapeLoom scraper definition",
    description: "A declarative, JSON-serializable scraper definition for @scrapeloom/core.",
    ...Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$schema")),
  };
}

const text = `${JSON.stringify(generateSchema(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  const current = readFileSync(output, "utf8");
  if (current !== text) {
    console.error(
      "schema/scraper-definition.schema.json is out of date; run `vp run generate:schema`",
    );
    process.exit(1);
  }
  console.log("Definition schema is up to date");
} else {
  writeFileSync(output, text);
  console.log(`Wrote ${output}`);
}
