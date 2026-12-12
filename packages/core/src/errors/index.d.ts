import type { StandardSchemaV1 } from "@standard-schema/spec";
/** Machine-readable error codes shared by every {@link ScraperError}. */
export type ScraperErrorCode =
  | "INVALID_DEFINITION"
  | "INVALID_INPUT"
  | "INVALID_TEMPLATE"
  | "TEMPLATE_EXPANSION_FAILED"
  | "INVALID_URL"
  | "UNSUPPORTED_PROTOCOL"
  | "TIMEOUT"
  | "ABORTED"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
  | "BOT_PROTECTION"
  | "REQUEST_LIMIT_EXCEEDED"
  | "UNSUPPORTED_CONTENT_TYPE"
  | "PARSE_FAILED"
  | "DATA_NOT_FOUND"
  | "OPTIONAL_DEPENDENCY_MISSING"
  | "GRAPHQL_ERROR"
  | "MISSING_VALUE"
  | "INVALID_CONTEXT"
  | "EXPRESSION_FAILED"
  | "TRANSFORM_FAILED"
  | "LIMIT_EXCEEDED"
  | "INVALID_OUTPUT";
export interface ScraperErrorOptions {
  /** The underlying error, if any. */
  cause?: unknown;
  /** The `name` of the scraper definition being executed. */
  scraper?: string;
  /** The (redacted) URL being processed, when relevant. */
  url?: string;
  /** Location in the extraction tree, e.g. `$.reviews[2].rating`. */
  path?: string;
}
/**
 * Base class of every error thrown by `@scrapeloom/core`.
 *
 * All errors carry a stable {@link ScraperErrorCode}. URLs included in errors
 * are redacted: credentials and well-known secret query parameters are masked.
 */
export declare class ScraperError extends Error {
  readonly name: string;
  readonly code: ScraperErrorCode;
  readonly scraper?: string;
  readonly url?: string;
  readonly path?: string;
  constructor(message: string, code: ScraperErrorCode, options?: ScraperErrorOptions);
}
/** A problem found in a scraper definition, with its JSON Pointer location. */
export interface DefinitionIssue {
  /** JSON Pointer (RFC 6901) into the definition, e.g. `/extract/fields/title/css`. */
  pointer: string;
  message: string;
}
/** The scraper definition is structurally or semantically invalid. */
export declare class ScraperDefinitionError extends ScraperError {
  readonly name: string;
  readonly issues: readonly DefinitionIssue[];
  constructor(message: string, issues: readonly DefinitionIssue[], options?: ScraperErrorOptions);
}
/** A JSON Schema validation failure for a single location in the inputs. */
export interface InputIssue {
  /** JSON Pointer into the inputs object, e.g. `/filters/0`. Empty for the root. */
  instancePath: string;
  /** JSON Pointer into the input schema that produced the failure. */
  schemaPath: string;
  /** The JSON Schema keyword that failed (`type`, `required`, `minimum`, ...). */
  keyword: string;
  message: string;
}
/** The runtime inputs failed validation against the definition's JSON Schema. */
export declare class ScraperInputError extends ScraperError {
  readonly name: string;
  readonly issues: readonly InputIssue[];
  constructor(message: string, issues: readonly InputIssue[], options?: ScraperErrorOptions);
}
/** An RFC 6570 URI Template is malformed or could not be expanded. */
export declare class ScraperTemplateError extends ScraperError {
  readonly name: string;
  readonly template: string;
  /** Character offset of the problem in the template, when known. */
  readonly position?: number;
  constructor(
    message: string,
    template: string,
    options?: ScraperErrorOptions & {
      position?: number;
      code?: ScraperErrorCode;
    },
  );
}
export interface ScraperFetchErrorOptions extends ScraperErrorOptions {
  status?: number;
  method?: string;
  /** Number of attempts made (including retries). */
  attempts?: number;
  /** Bot protection vendor, for `BOT_PROTECTION` errors. */
  provider?: string;
  /** Detection signal, for `BOT_PROTECTION` errors. */
  reason?: string;
}
/** The HTTP request failed, timed out, was aborted, blocked, or returned an error status. */
export declare class ScraperFetchError extends ScraperError {
  readonly name: string;
  readonly status?: number;
  readonly method?: string;
  readonly attempts?: number;
  readonly provider?: string;
  readonly reason?: string;
  constructor(message: string, code: ScraperErrorCode, options?: ScraperFetchErrorOptions);
}
/** The response could not be parsed into the source's data representation. */
export declare class ScraperSourceError extends ScraperError {
  readonly name: string;
  /** The source type that failed (`json`, `html`, `embedded-json`, `rsc`, ...). */
  readonly sourceType?: string;
  constructor(
    message: string,
    code: ScraperErrorCode,
    options?: ScraperErrorOptions & {
      sourceType?: string;
    },
  );
}
/**
 * Extraction failed unexpectedly (bad expression, wrong context type, failed
 * transform) or a value marked `missing: "error"` was not found.
 *
 * Expected missing data never throws unless explicitly required; it yields
 * `null`, `[]`, a default, or an omitted key, and is reported as a diagnostic.
 */
export declare class ScraperExtractionError extends ScraperError {
  readonly name: string;
  /** Which extractor kind failed (`css`, `jsonata`, `follow`, ...). */
  readonly extractor?: string;
  constructor(
    message: string,
    code: ScraperErrorCode,
    options?: ScraperErrorOptions & {
      extractor?: string;
    },
  );
}
/** The extracted output failed the caller-supplied Standard Schema. */
export declare class ScraperOutputValidationError extends ScraperError {
  readonly name: string;
  readonly issues: readonly StandardSchemaV1.Issue[];
  /** The unvalidated extracted value. */
  readonly output: unknown;
  constructor(
    message: string,
    issues: readonly StandardSchemaV1.Issue[],
    output: unknown,
    options?: ScraperErrorOptions,
  );
}
/** Type guard for {@link ScraperError}, optionally narrowing by code. */
export declare function isScraperError(
  error: unknown,
  code?: ScraperErrorCode,
): error is ScraperError;
export declare function errorMessage(error: unknown): string;
