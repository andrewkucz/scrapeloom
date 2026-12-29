import { DEFINITION_SCHEMA_URL, validateDefinition } from "@scrapeloom/core";
import { describe, expect, it } from "vite-plus/test";
import { BLANK_DEFINITION } from "../src/lib/builder.ts";
import { EMPTY_DEFINITION, refreshStarter, toText } from "../src/lib/definitionText.ts";

describe("what New starts from", () => {
  it("declares core's current format, and lacks only an address", () => {
    expect(BLANK_DEFINITION.$schema).toBe(DEFINITION_SCHEMA_URL);
    const source = { type: "html", url: "https://example.com/" };
    expect(validateDefinition({ ...BLANK_DEFINITION, source })).toEqual([]);
  });
});

describe("the Studio's old starter definition", () => {
  it("is valid and declares core's current format", () => {
    expect(EMPTY_DEFINITION.$schema).toBe(DEFINITION_SCHEMA_URL);
    expect(validateDefinition(EMPTY_DEFINITION)).toEqual([]);
  });

  it.each(["json", "yaml"] as const)("refreshes only an untouched old starter (%s)", (format) => {
    for (const major of [1, 2]) {
      const $schema = `https://unpkg.com/@scrapeloom/core@${major}/schema/scraper-definition.schema.json`;
      const old = toText({ ...EMPTY_DEFINITION, $schema }, format);
      expect(refreshStarter(old, format)).toBe(toText(EMPTY_DEFINITION, format));
      const edited = toText({ ...EMPTY_DEFINITION, $schema, name: "mine" }, format);
      expect(refreshStarter(edited, format)).toBe(edited);
    }
  });
});
