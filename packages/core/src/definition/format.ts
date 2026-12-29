/**
 * The definition format version.
 *
 * A definition declares the format it was written against through its
 * `$schema` URL, the JSON Schema way of naming the vocabulary a document
 * uses (as `https://json-schema.org/draft/2020-12/schema` does for schemas).
 * The version is the major version of `@scrapeloom/core` in the URL:
 * `https://unpkg.com/@scrapeloom/core@2/schema/scraper-definition.schema.json`.
 * The format only changes incompatibly in a major release, so stored
 * definitions can be recognized and migrated by later majors.
 */

/** The current definition format version (the major version of `@scrapeloom/core`). */
export const DEFINITION_FORMAT_VERSION = 2;

/** The definition format versions this release can run. Format 2 is format 1 unchanged. */
const SUPPORTED_VERSIONS: readonly number[] = [1, DEFINITION_FORMAT_VERSION];

/**
 * The `$schema` URL for definitions written in the current format. Stamp it
 * on definitions you store: `{ $schema: DEFINITION_SCHEMA_URL, ...definition }`.
 */
export const DEFINITION_SCHEMA_URL = `https://unpkg.com/@scrapeloom/core@${DEFINITION_FORMAT_VERSION}/schema/scraper-definition.schema.json`;

/**
 * The format version a definition declares through its `$schema` URL, or
 * `undefined` when it declares none (no `$schema`, an unversioned URL such
 * as `https://unpkg.com/@scrapeloom/core/schema/…`, a local path, or a
 * dist-tag like `@latest`). Undeclared versions are read as the current format.
 *
 * Recognizes any URL or path containing `@scrapeloom/core@<version>/`
 * (unpkg, jsDelivr, esm.sh, ...), where `<version>` is a major (`1`), a
 * version (`1.4.0`), or a range (`^1.2`, `1.x`).
 *
 * @example
 * ```ts
 * definitionFormatVersion({ $schema: "https://unpkg.com/@scrapeloom/core@2/schema/scraper-definition.schema.json" }); // 2
 * ```
 */
export function definitionFormatVersion(definition: unknown): number | undefined {
  if (!definition || typeof definition !== "object") return undefined;
  const schema = (definition as { $schema?: unknown }).$schema;
  return typeof schema === "string" ? formatVersionOf(schema) : undefined;
}

/** The format version in a `$schema` URL (see {@link definitionFormatVersion}). */
export function formatVersionOf(schemaUrl: string): number | undefined {
  const match = /@scrapeloom\/core@([^/?#]+)[/?#]/.exec(schemaUrl);
  if (!match) return undefined;
  let spec = match[1]!;
  try {
    spec = decodeURIComponent(spec);
  } catch {
    // Keep the raw text.
  }
  const major = /^[\^~=v]*(\d+)(?:$|[.\-+])/.exec(spec.trim());
  return major ? Number(major[1]) : undefined;
}

/** An explanation when `$schema` declares a format version this release cannot read. */
export function checkFormatVersion(schemaUrl: string): string | undefined {
  const version = formatVersionOf(schemaUrl);
  if (version === undefined || SUPPORTED_VERSIONS.includes(version)) return undefined;
  return version > DEFINITION_FORMAT_VERSION
    ? `The definition is written for format version ${version} (@scrapeloom/core ${version}.x), which this version of @scrapeloom/core cannot read (it reads format ${SUPPORTED_VERSIONS.join(", ")}). Upgrade @scrapeloom/core to run it.`
    : `The definition is written for format version ${version} (@scrapeloom/core ${version}.x), which is no longer supported (this version reads format ${SUPPORTED_VERSIONS.join(", ")}). Migrate the definition and update "$schema" to "${DEFINITION_SCHEMA_URL}".`;
}
