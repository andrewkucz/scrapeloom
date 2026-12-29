import { catalog, getDefinition } from "@scrapeloom/definitions";
import { EMPTY_DEFINITION } from "../src/lib/definitionText.ts";
import { isObject, type JsonObject, type Path } from "../src/lib/textEdits.ts";

export const FORMATS = ["json", "yaml"] as const;
/** The starter and every catalog definition, by name. */
export const definitions = [
  ["the starter", EMPTY_DEFINITION as unknown as JsonObject] as const,
  ...catalog.map(
    (entry) => [entry.name, getDefinition(entry.name) as unknown as JsonObject] as const,
  ),
];

/** Every extractor of a definition that has a place in it. */
export function extractors(value: unknown, path: Path): { path: Path; extractor: JsonObject }[] {
  if (!isObject(value)) return [];
  const inner = [
    ...["fields", "let"].flatMap((key) =>
      isObject(value[key])
        ? Object.entries(value[key]).flatMap(([name, ex]) => extractors(ex, [...path, key, name]))
        : [],
    ),
    ...["first", "merge", "pipe"].flatMap((key) =>
      Array.isArray(value[key])
        ? value[key].flatMap((ex, i) => extractors(ex, [...path, key, i]))
        : [],
    ),
    ...["extract", "if", "then", "else"].flatMap((key) => extractors(value[key], [...path, key])),
  ];
  return [{ path, extractor: value }, ...inner];
}
