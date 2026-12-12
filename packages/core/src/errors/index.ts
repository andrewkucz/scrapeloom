import type { StandardSchemaV1 } from "@standard-schema/spec";

/** Machine-readable error codes shared by every {@link ScraperError}. */
export type ScraperErrorCode =
  // Definition
  | "INVALID_DEFINITION"
  // Inputs
  | "INVALID_INPUT"
  // Templates
  | "INVALID_TEMPLATE"
  | "TEMPLATE_EXPANSION_FAILED"
  // Fetching
  | "INVALID_URL"
  | "UNSUPPORTED_PROTOCOL"
  | "TIMEOUT"
  | "ABORTED"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
  | "BOT_PROTECTION"
  | "REQUEST_LIMIT_EXCEEDED"
  // Sources
  | "UNSUPPORTED_CONTENT_TYPE"
  | "PARSE_FAILED"
  | "DATA_NOT_FOUND"
  | "OPTIONAL_DEPENDENCY_MISSING"
  | "GRAPHQL_ERROR"
  // Extraction
  | "MISSING_VALUE"
  | "INVALID_CONTEXT"
  | "EXPRESSION_FAILED"
  | "TRANSFORM_FAILED"
  | "LIMIT_EXCEEDED"
  // Output validation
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
export class ScraperError extends Error {
  public override readonly name: string = "ScraperError";
  public readonly code: ScraperErrorCode;
  public readonly scraper?: string;
  public readonly url?: string;
  public readonly path?: string;

  constructor(message: string, code: ScraperErrorCode, options: ScraperErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    if (options.scraper !== undefined) this.scraper = options.scraper;
    if (options.url !== undefined) this.url = options.url;
    if (options.path !== undefined) this.path = options.path;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** A problem found in a scraper definition, with its JSON Pointer location. */
export interface DefinitionIssue {
  /** JSON Pointer (RFC 6901) into the definition, e.g. `/extract/fields/title/css`. */
  pointer: string;
  message: string;
  /** 1-based line in the definition text, when it was parsed from text (see `@scrapeloom/core/yaml`). */
  line?: number;
  /** 1-based column in the definition text, when `line` is set. */
  column?: number;
}

/** The scraper definition is structurally or semantically invalid. */
export class ScraperDefinitionError extends ScraperError {
  public override readonly name: string = "ScraperDefinitionError";
  public readonly issues: readonly DefinitionIssue[];

  constructor(
    message: string,
    issues: readonly DefinitionIssue[],
    options: ScraperErrorOptions = {},
  ) {
    super(message, "INVALID_DEFINITION", options);
    this.issues = issues;
  }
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
export class ScraperInputError extends ScraperError {
  public override readonly name: string = "ScraperInputError";
  public readonly issues: readonly InputIssue[];

  constructor(message: string, issues: readonly InputIssue[], options: ScraperErrorOptions = {}) {
    super(message, "INVALID_INPUT", options);
    this.issues = issues;
  }
}

/** An RFC 6570 URI Template is malformed or could not be expanded. */
export class ScraperTemplateError extends ScraperError {
  public override readonly name: string = "ScraperTemplateError";
  public readonly template: string;
  /** Character offset of the problem in the template, when known. */
  public readonly position?: number;

  constructor(
    message: string,
    template: string,
    options: ScraperErrorOptions & { position?: number; code?: ScraperErrorCode } = {},
  ) {
    super(message, options.code ?? "INVALID_TEMPLATE", options);
    this.template = template;
    if (options.position !== undefined) this.position = options.position;
  }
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
export class ScraperFetchError extends ScraperError {
  public override readonly name: string = "ScraperFetchError";
  public readonly status?: number;
  public readonly method?: string;
  public readonly attempts?: number;
  public readonly provider?: string;
  public readonly reason?: string;

  constructor(message: string, code: ScraperErrorCode, options: ScraperFetchErrorOptions = {}) {
    super(message, code, options);
    if (options.status !== undefined) this.status = options.status;
    if (options.method !== undefined) this.method = options.method;
    if (options.attempts !== undefined) this.attempts = options.attempts;
    if (options.provider !== undefined) this.provider = options.provider;
    if (options.reason !== undefined) this.reason = options.reason;
  }
}

/** The response could not be parsed into the source's data representation. */
export class ScraperSourceError extends ScraperError {
  public override readonly name: string = "ScraperSourceError";
  /** The source type that failed (`json`, `html`, `embedded-json`, `rsc`, ...). */
  public readonly sourceType?: string;

  constructor(
    message: string,
    code: ScraperErrorCode,
    options: ScraperErrorOptions & { sourceType?: string } = {},
  ) {
    super(message, code, options);
    if (options.sourceType !== undefined) this.sourceType = options.sourceType;
  }
}

/**
 * Extraction failed unexpectedly (bad expression, wrong context type, failed
 * transform) or a value marked `missing: "error"` was not found.
 *
 * Expected missing data never throws unless explicitly required; it yields
 * `null`, `[]`, a default, or an omitted key, and is reported as a diagnostic.
 */
export class ScraperExtractionError extends ScraperError {
  public override readonly name: string = "ScraperExtractionError";
  /** Which extractor kind failed (`css`, `jsonata`, `follow`, ...). */
  public readonly extractor?: string;

  constructor(
    message: string,
    code: ScraperErrorCode,
    options: ScraperErrorOptions & { extractor?: string } = {},
  ) {
    super(message, code, options);
    if (options.extractor !== undefined) this.extractor = options.extractor;
  }
}

/**
 * One output validation failure. Issues from the definition's `output` JSON
 * Schema also carry JSON Pointer locations (like {@link InputIssue}); issues
 * from a Standard Schema (`options.schema`) carry only `message` and `path`.
 */
export interface OutputIssue extends StandardSchemaV1.Issue {
  /** JSON Pointer into the output, e.g. `/items/0/price`. Empty for the root. (`output` schema only.) */
  readonly instancePath?: string;
  /** JSON Pointer into the `output` schema that produced the failure. (`output` schema only.) */
  readonly schemaPath?: string;
  /** The JSON Schema keyword that failed (`type`, `required`, ...). (`output` schema only.) */
  readonly keyword?: string;
}

/**
 * Which schema rejected the output: the definition's `output` JSON Schema
 * (`"definition"`) or the Standard Schema passed as `options.schema` (`"runtime"`).
 */
export type OutputValidationOrigin = "definition" | "runtime";

/** The extracted output failed the definition's `output` JSON Schema or the caller-supplied Standard Schema. */
export class ScraperOutputValidationError extends ScraperError {
  public override readonly name: string = "ScraperOutputValidationError";
  public readonly issues: readonly OutputIssue[];
  /** The unvalidated extracted value. */
  public readonly output: unknown;
  /** Which schema failed. */
  public readonly origin: OutputValidationOrigin;

  constructor(
    message: string,
    issues: readonly OutputIssue[],
    output: unknown,
    options: ScraperErrorOptions & { origin?: OutputValidationOrigin } = {},
  ) {
    super(message, "INVALID_OUTPUT", options);
    this.issues = issues;
    this.output = output;
    this.origin = options.origin ?? "runtime";
  }
}

/** Type guard for {@link ScraperError}, optionally narrowing by code. */
export function isScraperError(error: unknown, code?: ScraperErrorCode): error is ScraperError {
  return error instanceof ScraperError && (code === undefined || error.code === code);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
