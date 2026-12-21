import { Validator } from "@cfworker/json-schema";
import { DEFAULT_LIMITS, type ResolvedLimits } from "../engine/state.ts";
import {
  type DefinitionIssue,
  ScraperDefinitionError,
  ScraperInputError,
} from "../errors/index.ts";
import { getByPointer, parsePointer } from "../extract/json-pointer.ts";
import { checkJsonata } from "../extract/jsonata.ts";
import { stepName, TRANSFORM_NAMES } from "../extract/transforms.ts";
import { checkXPath } from "../extract/xpath.ts";
import { checkUrlPattern, inputsFromUrl } from "../inputs/url.ts";
import { validateInputs } from "../inputs/validate.ts";
import { loadHtmlFragment } from "../html/load.ts";
import { parseUriTemplate } from "../templates/uri-template.ts";
import { checkJsonSchema } from "../validation/json-schema.ts";
import { checkFormatVersion } from "./format.ts";
import type { Extractor, ScraperDefinition } from "../types/definition.ts";

/** A validated definition plus derived runtime data. */
export interface CompiledDefinition {
  readonly definition: ScraperDefinition;
  readonly limits: ResolvedLimits;
  resolveRef(ref: string): Extractor | undefined;
}

const compiled = new WeakMap<object, CompiledDefinition>();

/**
 * Validates and compiles a definition (cached per definition object; treat
 * definitions as immutable once run). Throws {@link ScraperDefinitionError}.
 */
export function compileDefinition(definition: unknown): CompiledDefinition {
  if (definition && typeof definition === "object") {
    const cached = compiled.get(definition);
    if (cached) return cached;
  }

  const issues = validateDefinition(definition);
  const name =
    definition &&
    typeof definition === "object" &&
    typeof (definition as { name?: unknown }).name === "string"
      ? (definition as { name: string }).name
      : "(unnamed)";
  if (issues.length > 0) {
    const summary = issues
      .slice(0, 8)
      .map((issue) => `${issue.pointer || "/"}: ${issue.message}`)
      .join("; ");
    const more = issues.length > 8 ? ` (+${issues.length - 8} more)` : "";
    throw new ScraperDefinitionError(
      `Invalid scraper definition "${name}": ${summary}${more}`,
      issues,
      {
        scraper: name,
      },
    );
  }

  const def = definition as ScraperDefinition;
  const result: CompiledDefinition = {
    definition: def,
    limits: { ...DEFAULT_LIMITS, ...stripUndefined(def.limits ?? {}) },
    resolveRef: (ref) => resolveRefTarget(def, ref),
  };
  compiled.set(def, result);
  return result;
}

function resolveRefTarget(definition: unknown, ref: string): Extractor | undefined {
  if (!ref.startsWith("#")) return undefined;
  try {
    const target = getByPointer(definition, ref);
    return target && typeof target === "object" && !Array.isArray(target)
      ? (target as Extractor)
      : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------

const ROOT_KEYS = new Set([
  "$schema",
  "name",
  "description",
  "version",
  "inputs",
  "source",
  "sources",
  "extract",
  "output",
  "fragments",
  "request",
  "limits",
  "example",
  "exampleInputs",
  "exampleUrl",
  "urlPattern",
  "metadata",
]);
const SOURCE_TYPES = new Set([
  "json",
  "html",
  "embedded-json",
  "rsc",
  "xml",
  "text",
  "graphql",
  "sitemap",
  "feed",
  "csv",
  "sse",
  "ical",
]);
const SOURCE_BASE_KEYS = ["type", "url", "variables", "request", "pagination"];
const SOURCE_KEYS: Record<string, string[]> = {
  json: ["format"],
  html: [],
  "embedded-json": ["kind", "selector", "attribute", "variable", "callee", "match", "all"],
  rsc: ["mode", "select", "match", "all"],
  xml: [],
  text: [],
  graphql: ["query", "operationName", "queryVariables", "persistedQuery", "errors"],
  sitemap: ["recurse", "maxSitemaps"],
  feed: [],
  csv: ["delimiter", "header", "columns"],
  sse: ["format", "data", "maxEvents", "until", "done"],
  ical: [],
};
const REQUEST_KEYS = new Set([
  "method",
  "headers",
  "body",
  "timeout",
  "retry",
  "acceptStatus",
  "detectBotProtection",
  "redirect",
  "credentials",
  "cache",
  "mode",
  "referrer",
  "referrerPolicy",
  "integrity",
  "keepalive",
  "priority",
]);
const EMBEDDED_KINDS = new Set([
  "json-ld",
  "json",
  "next-data",
  "nuxt",
  "remix",
  "react-router",
  "apollo",
  "inertia",
  "astro",
  "assignment",
  "attribute",
  "sveltekit",
  "qwik",
  "angular",
  "gatsby",
  "shopify",
  "livewire",
  "call",
]);
const KIND_KEYS = [
  "css",
  "jsonata",
  "path",
  "const",
  "first",
  "merge",
  "if",
  "pipe",
  "follow",
  "$ref",
  "xpath",
] as const;
const BASE_KEYS = new Set([
  "description",
  "from",
  "let",
  "all",
  "fields",
  "extract",
  "filter",
  "transform",
  "default",
  "missing",
]);
const KIND_EXTRA_KEYS: Record<string, string[]> = {
  css: ["value", "attr", "resolveUrls"],
  xpath: ["value", "namespaces", "resolveUrls"],
  if: ["then", "else"],
};
const CSS_VALUES = new Set([
  "text",
  "rawText",
  "ownText",
  "html",
  "outerHtml",
  "tag",
  "attrs",
  "exists",
  "count",
  "table",
  "element",
]);
const FROM_STRINGS = new Set([
  "document",
  "response",
  "inputs",
  "jsonLd",
  "jsonScripts",
  "embedded",
  "nextData",
  "rsc",
  "metadata",
  "openGraph",
  "microdata",
  "openGraphObjects",
  "microformats",
  "rdfa",
  "article",
]);
const LIMIT_KEYS = new Set([
  "maxRequests",
  "concurrency",
  "maxDepth",
  "delay",
  "expressionTimeout",
]);

/**
 * Returns every structural and semantic problem in a definition (an empty
 * array means valid). Checks keys, kinds, CSS selectors, JSONata expressions,
 * regular expressions, URI templates, JSON Pointers, `$ref`s, named sources,
 * pagination, the `inputs` and `output` JSON Schemas, the format version
 * declared by `$schema`, and JSON-serializability.
 */
export function validateDefinition(definition: unknown): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const issue = (pointer: string, message: string) => issues.push({ pointer, message });

  if (!isObject(definition)) {
    issue("", "A scraper definition must be an object");
    return issues;
  }
  const def = definition as Record<string, unknown>;
  checkSerializable(def, "", issue);
  checkKeys(def, ROOT_KEYS, "", issue);

  if (typeof def.name !== "string" || def.name.trim() === "")
    issue("/name", '"name" must be a non-empty string');
  for (const key of ["description", "version", "$schema"]) {
    if (def[key] !== undefined && typeof def[key] !== "string")
      issue(`/${key}`, `"${key}" must be a string`);
  }
  if (typeof def.$schema === "string") {
    const unsupported = checkFormatVersion(def.$schema);
    if (unsupported) issue("/$schema", unsupported);
  }
  if (!("example" in def) || def.example === undefined) {
    issue("/example", '"example" is required: a JSON illustration of the expected output');
  }

  if (def.inputs !== undefined) {
    if (typeof def.inputs !== "boolean" && !isObject(def.inputs)) {
      issue("/inputs", '"inputs" must be a JSON Schema (object or boolean)');
    } else if (isObject(def.inputs)) {
      const type = (def.inputs as { type?: unknown }).type;
      if (type !== undefined && type !== "object")
        issue("/inputs/type", 'The inputs schema must describe an object ("type": "object")');
      try {
        new Validator(def.inputs as never, "2020-12");
      } catch (error) {
        issue("/inputs", `Invalid JSON Schema: ${message(error)}`);
      }
    }
  }

  if (def.output !== undefined) {
    if (!isObject(def.output)) issue("/output", '"output" must be a JSON Schema object');
    else checkJsonSchema(def.output, "/output", issue);
  }

  const sourceNames = new Set(isObject(def.sources) ? Object.keys(def.sources as object) : []);
  const context: CheckContext = { root: def, sourceNames, issue };

  if (!isObject(def.source)) issue("/source", '"source" must be a source definition object');
  else checkSource(def.source as Record<string, unknown>, "/source", context, false);

  if (def.sources !== undefined) {
    if (!isObject(def.sources)) issue("/sources", '"sources" must be an object of named sources');
    else {
      for (const [name, source] of Object.entries(def.sources as object)) {
        if (!isObject(source)) issue(`/sources/${escape(name)}`, "A source must be an object");
        else
          checkSource(
            source as Record<string, unknown>,
            `/sources/${escape(name)}`,
            context,
            false,
          );
      }
    }
  }

  if (def.extract === undefined) issue("/extract", '"extract" is required');
  else checkExtractor(def.extract, "/extract", context);

  if (def.fragments !== undefined) {
    if (!isObject(def.fragments))
      issue("/fragments", '"fragments" must be an object of extractors');
    else {
      for (const [name, fragment] of Object.entries(def.fragments as object)) {
        checkExtractor(fragment, `/fragments/${escape(name)}`, context);
      }
    }
  }

  if (def.limits !== undefined) {
    if (!isObject(def.limits)) issue("/limits", '"limits" must be an object');
    else {
      checkKeys(def.limits as Record<string, unknown>, LIMIT_KEYS, "/limits", issue);
      for (const [key, value] of Object.entries(def.limits as object)) {
        if (
          LIMIT_KEYS.has(key) &&
          (typeof value !== "number" || !Number.isFinite(value) || value < 0)
        ) {
          issue(`/limits/${key}`, `"${key}" must be a non-negative number`);
        } else if (
          (key === "expressionTimeout" || key === "maxRequests" || key === "concurrency") &&
          value === 0
        ) {
          // 0 would disable the JSONata time limit or forbid all work.
          issue(`/limits/${key}`, `"${key}" must be at least 1`);
        }
      }
    }
  }

  if (def.request !== undefined) checkRequest(def.request, "/request", issue);

  if (def.urlPattern !== undefined) {
    const patterns = Array.isArray(def.urlPattern) ? def.urlPattern : [def.urlPattern];
    if (patterns.length === 0) issue("/urlPattern", '"urlPattern" must not be empty');
    patterns.forEach((pattern, index) => {
      const pointer = Array.isArray(def.urlPattern) ? `/urlPattern/${index}` : "/urlPattern";
      if (typeof pattern !== "string" || pattern === "")
        return issue(pointer, "A URL pattern must be a non-empty string");
      const error = checkUrlPattern(pattern);
      if (error) issue(pointer, `Invalid URLPattern ${JSON.stringify(pattern)}: ${error}`);
    });
  }

  if (def.exampleUrl !== undefined && issues.length === 0) {
    if (typeof def.exampleUrl !== "string")
      issue("/exampleUrl", '"exampleUrl" must be a URL string');
    else {
      try {
        const fromUrl = inputsFromUrl(def as unknown as ScraperDefinition, def.exampleUrl);
        if (def.inputs !== undefined)
          validateInputs(
            def.inputs as never,
            { ...fromUrl, ...(isObject(def.exampleInputs) ? (def.exampleInputs as object) : {}) },
            String(def.name),
          );
      } catch (error) {
        const details =
          error instanceof ScraperInputError && error.issues.length > 0
            ? error.issues
                .map((item) => `${item.instancePath || ""} ${item.message}`.trim())
                .join("; ")
            : message(error);
        issue("/exampleUrl", `"exampleUrl" is not accepted: ${details}`);
      }
    }
  }

  if (def.exampleInputs !== undefined) {
    if (!isObject(def.exampleInputs)) {
      issue("/exampleInputs", '"exampleInputs" must be an object of input values');
    } else if (
      def.inputs !== undefined &&
      issues.every((item) => !item.pointer.startsWith("/inputs"))
    ) {
      try {
        validateInputs(
          def.inputs as never,
          def.exampleInputs as Record<string, unknown>,
          String(def.name),
        );
      } catch (error) {
        const details =
          error instanceof ScraperInputError && error.issues.length > 0
            ? error.issues.map((item) => `${item.instancePath || "/"} ${item.message}`).join("; ")
            : message(error);
        issue("/exampleInputs", `"exampleInputs" do not match "inputs": ${details}`);
      }
    }
  }

  if (def.metadata !== undefined && !isObject(def.metadata))
    issue("/metadata", '"metadata" must be an object');
  return issues;
}

function checkSse(
  source: Record<string, unknown>,
  pointer: string,
  issue: (pointer: string, message: string) => void,
): void {
  if (source.format !== undefined)
    checkEnum(source.format, ["auto", "event-stream", "ndjson"], `${pointer}/format`, issue);
  if (source.data !== undefined)
    checkEnum(source.data, ["auto", "json", "text"], `${pointer}/data`, issue);
  if (
    source.maxEvents !== undefined &&
    (!Number.isInteger(source.maxEvents) || (source.maxEvents as number) < 1)
  )
    issue(`${pointer}/maxEvents`, '"maxEvents" must be a positive integer');
  const until = source.until;
  if (
    until !== undefined &&
    !(typeof until === "string" && until !== "") &&
    !(
      Array.isArray(until) &&
      until.length > 0 &&
      until.every((name) => typeof name === "string" && name !== "")
    )
  )
    issue(`${pointer}/until`, '"until" must be an event type or a non-empty array of event types');
  if (source.done !== undefined && source.done !== false && typeof source.done !== "string")
    issue(`${pointer}/done`, '"done" must be a string or false');
}

interface CheckContext {
  root: Record<string, unknown>;
  sourceNames: ReadonlySet<string>;
  issue: (pointer: string, message: string) => void;
}

function checkSource(
  source: Record<string, unknown>,
  pointer: string,
  context: CheckContext,
  inFollow: boolean,
): void {
  const { issue } = context;
  const type = source.type;
  if (typeof type !== "string" || !SOURCE_TYPES.has(type)) {
    issue(`${pointer}/type`, `"type" must be one of ${[...SOURCE_TYPES].join(", ")}`);
    return;
  }
  checkKeys(source, new Set([...SOURCE_BASE_KEYS, ...SOURCE_KEYS[type]!]), pointer, issue);

  let templateVariables: readonly string[] | undefined;
  if (typeof source.url === "string") {
    try {
      templateVariables = parseUriTemplate(source.url).variables;
    } catch (error) {
      issue(`${pointer}/url`, message(error));
    }
  } else if (inFollow && isObject(source.url)) {
    checkExtractor(source.url, `${pointer}/url`, context);
  } else {
    issue(
      `${pointer}/url`,
      inFollow
        ? '"url" must be a URI template string or an extractor'
        : '"url" must be an RFC 6570 URI template string',
    );
  }

  checkExtractorRecord(source.variables, `${pointer}/variables`, context);
  if (source.request !== undefined) checkRequest(source.request, `${pointer}/request`, issue);

  if (type === "json" && source.format !== undefined) {
    checkEnum(
      source.format,
      ["auto", "json", "ndjson", "jsonp", "turbo-stream", "remix-deferred", "devalue"],
      `${pointer}/format`,
      issue,
    );
  }
  if (type === "embedded-json") checkEmbeddedSelector(source, pointer, issue);
  if (type === "graphql") checkGraphql(source, pointer, issue);
  if (type === "sitemap") {
    if (source.recurse !== undefined && typeof source.recurse !== "boolean")
      issue(`${pointer}/recurse`, '"recurse" must be a boolean');
    if (
      source.maxSitemaps !== undefined &&
      (!Number.isInteger(source.maxSitemaps) || (source.maxSitemaps as number) < 1)
    )
      issue(`${pointer}/maxSitemaps`, '"maxSitemaps" must be a positive integer');
  }
  if (type === "csv") {
    if (
      source.delimiter !== undefined &&
      (typeof source.delimiter !== "string" ||
        source.delimiter === "" ||
        /["\r\n]/.test(source.delimiter))
    )
      issue(
        `${pointer}/delimiter`,
        '"delimiter" must be a non-empty string without quotes or newlines',
      );
    if (source.header !== undefined && typeof source.header !== "boolean")
      issue(`${pointer}/header`, '"header" must be a boolean');
    if (
      source.columns !== undefined &&
      (!Array.isArray(source.columns) ||
        !source.columns.every((column) => typeof column === "string"))
    )
      issue(`${pointer}/columns`, '"columns" must be an array of strings');
  }
  if (type === "sse") checkSse(source, pointer, issue);
  if (type === "rsc") {
    if (source.mode !== undefined)
      checkEnum(source.mode, ["inline", "standalone"], `${pointer}/mode`, issue);
    checkRscSelector(source, pointer, issue);
  }

  if (source.pagination !== undefined) {
    const pagination = source.pagination;
    const p = `${pointer}/pagination`;
    if (!isObject(pagination)) {
      issue(p, '"pagination" must be an object');
      return;
    }
    const pag = pagination as Record<string, unknown>;
    const keys: Record<string, string[]> = {
      next: ["next"],
      increment: ["variable", "start", "step"],
      cursor: ["variable", "cursor"],
    };
    if (typeof pag.type !== "string" || !(pag.type in keys)) {
      issue(`${p}/type`, '"type" must be "next", "increment", or "cursor"');
      return;
    }
    checkKeys(
      pag,
      new Set(["type", "maxPages", "stopWhen", "stopWhenEmpty", "combine", ...keys[pag.type]!]),
      p,
      issue,
    );
    if (
      pag.maxPages !== undefined &&
      (!Number.isInteger(pag.maxPages) || (pag.maxPages as number) < 1)
    ) {
      issue(`${p}/maxPages`, '"maxPages" must be a positive integer');
    }
    if (pag.combine !== undefined)
      checkEnum(pag.combine, ["concat", "pages"], `${p}/combine`, issue);
    if (pag.stopWhenEmpty !== undefined && typeof pag.stopWhenEmpty !== "boolean") {
      issue(`${p}/stopWhenEmpty`, '"stopWhenEmpty" must be a boolean');
    }
    if (pag.stopWhen !== undefined) checkExtractor(pag.stopWhen, `${p}/stopWhen`, context);
    if (pag.type === "next") checkExtractor(pag.next, `${p}/next`, context);
    if (pag.type === "cursor") checkExtractor(pag.cursor, `${p}/cursor`, context);
    if (pag.type === "increment" || pag.type === "cursor") {
      if (typeof pag.variable !== "string" || pag.variable === "") {
        issue(`${p}/variable`, '"variable" must name a URI template variable');
      } else if (
        templateVariables &&
        !templateVariables.includes(pag.variable) &&
        // GraphQL sources usually pass the variable in `queryVariables`, not the URL.
        type !== "graphql" &&
        // The variable may also be used by JSONata in the definition-wide `request`.
        !usesJsonata(source.request) &&
        !usesJsonata(context.root.request)
      ) {
        issue(
          `${p}/variable`,
          `The URL template does not use the pagination variable "${pag.variable}"`,
        );
      } else if (typeof source.url !== "string") {
        issue(`${p}/type`, `"${pag.type}" pagination requires a URI template "url"`);
      }
      for (const key of ["start", "step"]) {
        if (pag[key] !== undefined && typeof pag[key] !== "number")
          issue(`${p}/${key}`, `"${key}" must be a number`);
      }
    }
  }
}

function checkRequest(request: unknown, pointer: string, issue: CheckContext["issue"]): void {
  if (!isObject(request)) {
    issue(pointer, '"request" must be an object');
    return;
  }
  const req = request as Record<string, unknown>;
  checkKeys(req, REQUEST_KEYS, pointer, issue);
  if (
    req.method !== undefined &&
    (typeof req.method !== "string" || !/^[A-Za-z]+$/.test(req.method))
  ) {
    issue(`${pointer}/method`, '"method" must be an HTTP method name');
  }
  if (req.headers !== undefined) {
    if (!isObject(req.headers)) issue(`${pointer}/headers`, '"headers" must be an object');
    else {
      for (const [name, value] of Object.entries(req.headers as object)) {
        const p = `${pointer}/headers/${escape(name)}`;
        if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) issue(p, `Invalid header name "${name}"`);
        if (typeof value === "string") continue;
        if (isObject(value) && typeof (value as { jsonata?: unknown }).jsonata === "string") {
          const error = checkJsonata((value as { jsonata: string }).jsonata);
          if (error) issue(`${p}/jsonata`, `Invalid JSONata: ${error}`);
        } else issue(p, 'A header value must be a string or { "jsonata": "..." }');
      }
    }
  }
  if (req.body !== undefined) {
    const body = req.body as Record<string, unknown>;
    if (!isObject(body) || !["json", "form", "text"].includes(body.type as string)) {
      issue(
        `${pointer}/body`,
        '"body" must be { "type": "json" | "form" | "text", "value" | "jsonata": ... }',
      );
    } else {
      checkKeys(
        body,
        new Set(["type", "value", "jsonata", "contentType"]),
        `${pointer}/body`,
        issue,
      );
      if (body.value !== undefined && body.jsonata !== undefined)
        issue(`${pointer}/body`, 'Use either "value" or "jsonata", not both');
      if (body.jsonata !== undefined) {
        const error =
          typeof body.jsonata === "string" ? checkJsonata(body.jsonata) : "must be a string";
        if (error) issue(`${pointer}/body/jsonata`, `Invalid JSONata: ${error}`);
      }
    }
  }
  if (req.timeout !== undefined && (typeof req.timeout !== "number" || req.timeout < 0)) {
    issue(`${pointer}/timeout`, '"timeout" must be a non-negative number of milliseconds');
  }
  if (req.retry !== undefined) {
    if (typeof req.retry === "number") {
      if (!Number.isInteger(req.retry) || req.retry < 0)
        issue(`${pointer}/retry`, '"retry" must be a non-negative integer');
    } else if (isObject(req.retry)) {
      checkKeys(
        req.retry as Record<string, unknown>,
        new Set(["retries", "backoff", "factor", "maxDelay", "statuses", "respectRetryAfter"]),
        `${pointer}/retry`,
        issue,
      );
      const retry = req.retry as Record<string, unknown>;
      for (const key of ["retries", "backoff", "factor", "maxDelay"]) {
        const value = retry[key];
        if (
          value !== undefined &&
          (typeof value !== "number" || !Number.isFinite(value) || value < 0)
        ) {
          issue(`${pointer}/retry/${key}`, `"${key}" must be a non-negative number`);
        }
      }
      if (
        retry.statuses !== undefined &&
        (!Array.isArray(retry.statuses) || !retry.statuses.every(Number.isInteger))
      ) {
        issue(`${pointer}/retry/statuses`, '"statuses" must be an array of status codes');
      }
      if (retry.respectRetryAfter !== undefined && typeof retry.respectRetryAfter !== "boolean") {
        issue(`${pointer}/retry/respectRetryAfter`, '"respectRetryAfter" must be a boolean');
      }
    } else issue(`${pointer}/retry`, '"retry" must be a number or a retry policy object');
  }
  if (
    req.acceptStatus !== undefined &&
    (!Array.isArray(req.acceptStatus) || !req.acceptStatus.every(Number.isInteger))
  ) {
    issue(`${pointer}/acceptStatus`, '"acceptStatus" must be an array of status codes');
  }
}

function checkGraphql(
  source: Record<string, unknown>,
  pointer: string,
  issue: CheckContext["issue"],
): void {
  if (source.query === undefined && source.persistedQuery === undefined)
    issue(pointer, 'A "graphql" source needs a "query" (or a "persistedQuery")');
  if (
    source.query !== undefined &&
    (typeof source.query !== "string" || source.query.trim() === "")
  )
    issue(`${pointer}/query`, '"query" must be a GraphQL document string');
  if (source.operationName !== undefined && typeof source.operationName !== "string")
    issue(`${pointer}/operationName`, '"operationName" must be a string');
  const variables = source.queryVariables;
  if (variables !== undefined) {
    if (!isObject(variables)) {
      issue(
        `${pointer}/queryVariables`,
        '"queryVariables" must be an object or { "jsonata": "..." }',
      );
    } else if (
      Object.keys(variables as object).length === 1 &&
      "jsonata" in (variables as object)
    ) {
      checkJsonataField(
        (variables as { jsonata: unknown }).jsonata,
        `${pointer}/queryVariables/jsonata`,
        issue,
      );
    }
  }
  if (source.persistedQuery !== undefined) {
    const persisted = source.persistedQuery as Record<string, unknown>;
    if (
      !isObject(persisted) ||
      typeof persisted.sha256Hash !== "string" ||
      !/^[0-9a-f]{64}$/i.test(persisted.sha256Hash)
    ) {
      issue(
        `${pointer}/persistedQuery`,
        '"persistedQuery" must be { "sha256Hash": "<64 hex characters>" }',
      );
    } else {
      checkKeys(persisted, new Set(["sha256Hash", "version"]), `${pointer}/persistedQuery`, issue);
      if (persisted.version !== undefined && !Number.isInteger(persisted.version))
        issue(`${pointer}/persistedQuery/version`, '"version" must be an integer');
    }
  }
  if (source.errors !== undefined)
    checkEnum(source.errors, ["error", "ignore"], `${pointer}/errors`, issue);
  if (isObject(source.request) && (source.request as { body?: unknown }).body !== undefined)
    issue(
      `${pointer}/request/body`,
      'A "graphql" source builds its own body; use "query" and "queryVariables"',
    );
}

function usesJsonata(request: unknown): boolean {
  if (!isObject(request)) return false;
  const req = request as { body?: { jsonata?: unknown }; headers?: Record<string, unknown> };
  if (typeof req.body?.jsonata === "string") return true;
  return Object.values(req.headers ?? {}).some((value) => isObject(value));
}

function checkEmbeddedSelector(
  selector: Record<string, unknown>,
  pointer: string,
  issue: CheckContext["issue"],
): void {
  if (selector.kind !== undefined) {
    const kinds = Array.isArray(selector.kind) ? selector.kind : [selector.kind];
    for (const kind of kinds) {
      if (!EMBEDDED_KINDS.has(kind as string))
        issue(`${pointer}/kind`, `Unknown embedded kind "${String(kind)}"`);
    }
  }
  if (selector.selector !== undefined)
    checkCssSelector(selector.selector, `${pointer}/selector`, issue);
  if (selector.attribute !== undefined && typeof selector.attribute !== "string")
    issue(`${pointer}/attribute`, '"attribute" must be a string');
  if (selector.variable !== undefined) {
    const variables = Array.isArray(selector.variable) ? selector.variable : [selector.variable];
    if (!variables.every((v) => typeof v === "string" && v !== ""))
      issue(`${pointer}/variable`, '"variable" must be a string or array of strings');
  }
  if (selector.callee !== undefined) {
    const callees = Array.isArray(selector.callee) ? selector.callee : [selector.callee];
    if (callees.length === 0 || !callees.every((c) => typeof c === "string" && c !== ""))
      issue(`${pointer}/callee`, '"callee" must be a string or array of strings');
    const kinds = selector.kind === undefined ? undefined : [selector.kind].flat();
    if (kinds && !kinds.includes("call"))
      issue(`${pointer}/callee`, '"callee" applies to the "call" kind; add "call" to "kind"');
  }
  if (selector.match !== undefined) checkJsonataField(selector.match, `${pointer}/match`, issue);
  if (selector.all !== undefined && typeof selector.all !== "boolean")
    issue(`${pointer}/all`, '"all" must be a boolean');
}

function checkRscSelector(
  selector: Record<string, unknown>,
  pointer: string,
  issue: CheckContext["issue"],
): void {
  if (selector.select !== undefined)
    checkEnum(
      selector.select,
      ["payload", "props", "elements", "root", "chunks"],
      `${pointer}/select`,
      issue,
    );
  if (selector.match !== undefined) checkJsonataField(selector.match, `${pointer}/match`, issue);
  if (selector.all !== undefined && typeof selector.all !== "boolean")
    issue(`${pointer}/all`, '"all" must be a boolean');
}

function checkExtractor(value: unknown, pointer: string, context: CheckContext): void {
  const { issue } = context;
  if (typeof value === "string") {
    issue(
      pointer,
      `Extractors must be objects; did you mean { "css": ${JSON.stringify(value)} } or { "jsonata": ${JSON.stringify(value)} }?`,
    );
    return;
  }
  if (!isObject(value)) {
    issue(pointer, "An extractor must be an object");
    return;
  }
  const ex = value as Record<string, unknown>;
  const kinds = KIND_KEYS.filter((key) => ex[key] !== undefined);
  if (kinds.length > 1)
    issue(
      pointer,
      `An extractor can have only one of ${KIND_KEYS.join(", ")}; found ${kinds.join(" and ")}`,
    );
  const kind = kinds[0];
  // `then`/`else` are always "known" so a misplaced one gets the more specific message below.
  checkKeys(
    ex,
    new Set([
      ...BASE_KEYS,
      ...KIND_KEYS,
      "then",
      "else",
      ...(kind ? (KIND_EXTRA_KEYS[kind] ?? []) : []),
    ]),
    pointer,
    issue,
  );

  if ((ex.then !== undefined || ex.else !== undefined) && kind !== "if")
    issue(pointer, '"then"/"else" require "if"');
  if (ex.fields !== undefined && ex.extract !== undefined)
    issue(pointer, 'Use either "fields" or "extract", not both');

  switch (kind) {
    case "css": {
      const selectors = Array.isArray(ex.css) ? ex.css : [ex.css];
      if (selectors.length === 0) issue(`${pointer}/css`, '"css" must not be empty');
      selectors.forEach((selector, index) =>
        checkCssSelector(
          selector,
          Array.isArray(ex.css) ? `${pointer}/css/${index}` : `${pointer}/css`,
          issue,
        ),
      );
      if (ex.value !== undefined && !CSS_VALUES.has(ex.value as string)) {
        issue(`${pointer}/value`, `"value" must be one of ${[...CSS_VALUES].join(", ")}`);
      }
      if (ex.attr !== undefined && (typeof ex.attr !== "string" || ex.attr === ""))
        issue(`${pointer}/attr`, '"attr" must be a non-empty string');
      if (ex.attr !== undefined && ex.value !== undefined)
        issue(pointer, 'Use either "attr" or "value", not both');
      if (ex.resolveUrls !== undefined && typeof ex.resolveUrls !== "boolean")
        issue(`${pointer}/resolveUrls`, '"resolveUrls" must be a boolean');
      break;
    }
    case "xpath": {
      const expressions = Array.isArray(ex.xpath) ? ex.xpath : [ex.xpath];
      if (expressions.length === 0) issue(`${pointer}/xpath`, '"xpath" must not be empty');
      expressions.forEach((expression, index) => {
        const p = Array.isArray(ex.xpath) ? `${pointer}/xpath/${index}` : `${pointer}/xpath`;
        if (typeof expression !== "string" || expression.trim() === "") {
          issue(p, "An XPath expression must be a non-empty string");
          return;
        }
        const error = checkXPath(expression);
        if (error) issue(p, `Invalid XPath ${JSON.stringify(expression)}: ${error}`);
      });
      if (ex.value !== undefined)
        checkEnum(
          ex.value,
          ["text", "rawText", "html", "outerHtml", "element"],
          `${pointer}/value`,
          issue,
        );
      if (ex.namespaces !== undefined) {
        if (
          !isObject(ex.namespaces) ||
          !Object.values(ex.namespaces as object).every((uri) => typeof uri === "string")
        )
          issue(`${pointer}/namespaces`, '"namespaces" must map prefixes to namespace URIs');
      }
      if (ex.resolveUrls !== undefined && typeof ex.resolveUrls !== "boolean")
        issue(`${pointer}/resolveUrls`, '"resolveUrls" must be a boolean');
      break;
    }
    case "jsonata":
      checkJsonataField(ex.jsonata, `${pointer}/jsonata`, issue);
      break;
    case "path":
      if (typeof ex.path !== "string")
        issue(`${pointer}/path`, '"path" must be a JSON Pointer string');
      else {
        try {
          parsePointer(ex.path);
        } catch (error) {
          issue(`${pointer}/path`, message(error));
        }
      }
      break;
    case "first":
    case "merge":
    case "pipe": {
      const list = ex[kind];
      if (!Array.isArray(list) || list.length === 0)
        issue(`${pointer}/${kind}`, `"${kind}" must be a non-empty array of extractors`);
      else
        list.forEach((item, index) => checkExtractor(item, `${pointer}/${kind}/${index}`, context));
      break;
    }
    case "if":
      checkExtractor(ex.if, `${pointer}/if`, context);
      if (ex.then === undefined) issue(pointer, '"if" requires "then"');
      else checkExtractor(ex.then, `${pointer}/then`, context);
      if (ex.else !== undefined) checkExtractor(ex.else, `${pointer}/else`, context);
      break;
    case "follow":
      if (!isObject(ex.follow))
        issue(`${pointer}/follow`, '"follow" must be a source definition with a "url"');
      else checkSource(ex.follow as Record<string, unknown>, `${pointer}/follow`, context, true);
      break;
    case "$ref":
      if (typeof ex.$ref !== "string" || !ex.$ref.startsWith("#")) {
        issue(
          `${pointer}/$ref`,
          '"$ref" must be a local JSON Pointer reference such as "#/fragments/price"',
        );
      } else if (!/^#\/(?:fragments\/|extract(?:\/|$))/.test(ex.$ref)) {
        issue(`${pointer}/$ref`, '"$ref" must point into "#/fragments/..." or "#/extract"');
      } else if (!resolveRefTarget(context.root, ex.$ref)) {
        issue(`${pointer}/$ref`, `"$ref" target ${ex.$ref} does not exist or is not an extractor`);
      }
      break;
  }

  if (ex.from !== undefined) checkFrom(ex.from, `${pointer}/from`, context);
  checkExtractorRecord(ex.let, `${pointer}/let`, context);
  checkExtractorRecord(ex.fields, `${pointer}/fields`, context);
  if (ex.extract !== undefined) checkExtractor(ex.extract, `${pointer}/extract`, context);
  if (ex.filter !== undefined) checkJsonataField(ex.filter, `${pointer}/filter`, issue);
  if (ex.transform !== undefined) {
    const steps = Array.isArray(ex.transform) ? ex.transform : [ex.transform];
    steps.forEach((step, index) =>
      checkTransform(
        step,
        Array.isArray(ex.transform) ? `${pointer}/transform/${index}` : `${pointer}/transform`,
        issue,
      ),
    );
  }
  if (ex.missing !== undefined)
    checkEnum(ex.missing, ["null", "omit", "error"], `${pointer}/missing`, issue);
  if (ex.all !== undefined && typeof ex.all !== "boolean")
    issue(`${pointer}/all`, '"all" must be a boolean');
}

function checkExtractorRecord(value: unknown, pointer: string, context: CheckContext): void {
  if (value === undefined) return;
  if (!isObject(value)) {
    context.issue(pointer, "Expected an object of extractors");
    return;
  }
  for (const [key, extractor] of Object.entries(value as object))
    checkExtractor(extractor, `${pointer}/${escape(key)}`, context);
}

function checkFrom(from: unknown, pointer: string, context: CheckContext): void {
  const { issue } = context;
  if (typeof from === "string") {
    if (!FROM_STRINGS.has(from))
      issue(pointer, `"from" must be one of ${[...FROM_STRINGS].join(", ")}, or an object`);
    return;
  }
  if (!isObject(from)) {
    issue(pointer, '"from" must be a string or an object');
    return;
  }
  const ref = from as Record<string, unknown>;
  const keys = Object.keys(ref);
  if (keys.length !== 1) {
    issue(pointer, '"from" objects have exactly one key: "embedded", "rsc", "source", or "var"');
    return;
  }
  if (isObject(ref.embedded)) {
    checkKeys(
      ref.embedded as Record<string, unknown>,
      new Set(["kind", "selector", "attribute", "variable", "callee", "match", "all"]),
      `${pointer}/embedded`,
      issue,
    );
    checkEmbeddedSelector(ref.embedded as Record<string, unknown>, `${pointer}/embedded`, issue);
  } else if (isObject(ref.rsc)) {
    checkKeys(
      ref.rsc as Record<string, unknown>,
      new Set(["select", "match", "all"]),
      `${pointer}/rsc`,
      issue,
    );
    checkRscSelector(ref.rsc as Record<string, unknown>, `${pointer}/rsc`, issue);
  } else if (typeof ref.source === "string") {
    if (!context.sourceNames.has(ref.source))
      issue(`${pointer}/source`, `Unknown source "${ref.source}"; define it in "sources"`);
  } else if (typeof ref.var !== "string") {
    issue(pointer, '"from" objects have exactly one key: "embedded", "rsc", "source", or "var"');
  }
}

function checkTransform(step: unknown, pointer: string, issue: CheckContext["issue"]): void {
  if (typeof step === "string") {
    if (
      !TRANSFORM_NAMES.has(step) ||
      ["regex", "replace", "split", "join", "slice", "map", "jsonata"].includes(step)
    ) {
      issue(pointer, `Unknown transform "${step}"`);
    }
    return;
  }
  if (!isObject(step)) {
    issue(pointer, "A transform must be a string or an object");
    return;
  }
  const record = step as Record<string, unknown>;
  const name = stepName(step as never);
  if (!TRANSFORM_NAMES.has(name)) {
    issue(pointer, `Unknown transform "${name}"`);
    return;
  }
  const allowed: Record<string, string[]> = {
    regex: ["regex", "flags", "group", "all"],
    replace: ["replace", "with", "flags"],
    map: ["map", "default"],
  };
  checkKeys(record, new Set(allowed[name] ?? [name]), pointer, issue);

  const regexOf = (source: unknown, flags: unknown, p: string) => {
    if (typeof source !== "string") return issue(p, "Expected a regular expression string");
    try {
      new RegExp(source, typeof flags === "string" ? flags : undefined);
    } catch (error) {
      issue(p, `Invalid regular expression: ${message(error)}`);
    }
  };
  switch (name) {
    case "regex":
      regexOf(record.regex, record.flags, `${pointer}/regex`);
      break;
    case "replace":
      regexOf(record.replace, record.flags, `${pointer}/replace`);
      if (record.with !== undefined && typeof record.with !== "string")
        issue(`${pointer}/with`, '"with" must be a string');
      break;
    case "split":
    case "join":
      if (typeof record[name] !== "string")
        issue(`${pointer}/${name}`, `"${name}" must be a string`);
      break;
    case "slice":
      if (
        !Array.isArray(record.slice) ||
        record.slice.length < 1 ||
        record.slice.length > 2 ||
        !record.slice.every(Number.isInteger)
      ) {
        issue(`${pointer}/slice`, '"slice" must be [start] or [start, end]');
      }
      break;
    case "number":
      if (!isObject(record.number))
        issue(`${pointer}/number`, '"number" options must be an object');
      else if ((record.number as { decimal?: unknown }).decimal !== undefined) {
        checkEnum(
          (record.number as { decimal?: unknown }).decimal,
          [".", ","],
          `${pointer}/number/decimal`,
          issue,
        );
      }
      break;
    case "date":
      if (!isObject(record.date)) issue(`${pointer}/date`, '"date" options must be an object');
      else {
        const { unit, picture } = record.date as { unit?: unknown; picture?: unknown };
        if (unit !== undefined) checkEnum(unit, ["s", "ms"], `${pointer}/date/unit`, issue);
        if (picture !== undefined && typeof picture !== "string")
          issue(`${pointer}/date/picture`, '"picture" must be a string');
      }
      break;
    case "url":
      if (!isObject(record.url) || typeof (record.url as { base?: unknown }).base !== "string") {
        issue(`${pointer}/url`, '"url" options must be { "base": "<absolute URL>" }');
      }
      break;
    case "map":
      if (!isObject(record.map)) issue(`${pointer}/map`, '"map" must be an object');
      break;
    case "jsonata":
      checkJsonataField(record.jsonata, `${pointer}/jsonata`, issue);
      break;
  }
}

const selectorProbe = (() => {
  let probe: ReturnType<typeof loadHtmlFragment> | undefined;
  return () => (probe ??= loadHtmlFragment("<div><p></p></div>"));
})();

function checkCssSelector(selector: unknown, pointer: string, issue: CheckContext["issue"]): void {
  if (typeof selector !== "string" || selector.trim() === "") {
    issue(pointer, "A CSS selector must be a non-empty string");
    return;
  }
  try {
    const $ = selectorProbe();
    $.root().find(selector);
  } catch (error) {
    issue(pointer, `Invalid CSS selector ${JSON.stringify(selector)}: ${message(error)}`);
  }
}

function checkJsonataField(
  expression: unknown,
  pointer: string,
  issue: CheckContext["issue"],
): void {
  if (typeof expression !== "string") {
    issue(pointer, "Expected a JSONata expression string");
    return;
  }
  const error = checkJsonata(expression);
  if (error) issue(pointer, `Invalid JSONata: ${error}`);
}

function checkEnum(
  value: unknown,
  allowed: readonly string[],
  pointer: string,
  issue: CheckContext["issue"],
): void {
  if (typeof value !== "string" || !allowed.includes(value)) {
    issue(pointer, `Must be one of ${allowed.map((v) => JSON.stringify(v)).join(", ")}`);
  }
}

function checkKeys(
  object: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  pointer: string,
  issue: CheckContext["issue"],
): void {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key) && !key.startsWith("x-")) {
      issue(`${pointer}/${escape(key)}`, `Unknown property "${key}"`);
    }
  }
}

function checkSerializable(
  value: unknown,
  pointer: string,
  issue: CheckContext["issue"],
  seen = new Set<object>(),
): void {
  switch (typeof value) {
    case "function":
    case "symbol":
    case "bigint":
      issue(pointer, `Definitions must be JSON-serializable; found a ${typeof value}`);
      return;
    case "number":
      if (!Number.isFinite(value))
        issue(pointer, "Definitions must be JSON-serializable; found a non-finite number");
      return;
    case "object":
      break;
    default:
      return;
  }
  if (value === null) return;
  if (seen.has(value)) {
    issue(pointer, "Definitions must be JSON-serializable; found a circular reference");
    return;
  }
  seen.add(value);
  if (Array.isArray(value))
    value.forEach((item, index) => checkSerializable(item, `${pointer}/${index}`, issue, seen));
  else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      issue(
        pointer,
        `Definitions must be JSON-serializable; found a ${prototype?.constructor?.name ?? "class"} instance`,
      );
    } else {
      for (const [key, item] of Object.entries(value))
        checkSerializable(item, `${pointer}/${escape(key)}`, issue, seen);
    }
  }
  seen.delete(value);
}

function isObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escape(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stripUndefined<T extends object>(object: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}
