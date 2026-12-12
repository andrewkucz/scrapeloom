import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { expandUriTemplate, parseUriTemplate, ScraperTemplateError } from "../src/index.ts";

interface Suite {
  level?: number;
  variables: Record<string, unknown>;
  testcases: [string, string | string[] | false][];
}

const dir = new URL("./fixtures/uritemplate-test/", import.meta.url);
const files = [
  "spec-examples.json",
  "spec-examples-by-section.json",
  "extended-tests.json",
  "negative-tests.json",
];

// Official conformance suite: https://github.com/uri-templates/uritemplate-test
describe.each(files)("uritemplate-test %s", (file) => {
  const suites = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as Record<string, Suite>;
  const cases = Object.entries(suites).flatMap(([name, suite]) =>
    suite.testcases.map(([template, expected]) => ({
      name,
      template,
      expected,
      variables: suite.variables,
    })),
  );

  test.each(cases)("$name: $template", ({ template, expected, variables }) => {
    if (expected === false) {
      expect(() => expandUriTemplate(template, variables)).toThrow(ScraperTemplateError);
      return;
    }
    const result = expandUriTemplate(template, variables);
    if (Array.isArray(expected)) expect(expected).toContain(result);
    else expect(result).toBe(expected);
  });
});

describe("parseUriTemplate", () => {
  test("lists variables without duplicates", () => {
    expect(parseUriTemplate("https://x/{id}/{+path}{?q,page,id}{#frag}").variables).toEqual([
      "id",
      "path",
      "q",
      "page",
      "frag",
    ]);
  });

  test("reports the position of syntax errors", () => {
    try {
      parseUriTemplate("https://x/{id");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ScraperTemplateError);
      expect((error as ScraperTemplateError).position).toBe(10);
      expect((error as ScraperTemplateError).code).toBe("INVALID_TEMPLATE");
    }
  });

  test("treats null and undefined as undefined, and stringifies scalars", () => {
    expect(expandUriTemplate("/a{?x,y,z,n}", { x: null, y: undefined, z: 0, n: false })).toBe(
      "/a?z=0&n=false",
    );
  });
});
