import type { JsonSchema, JsonValue } from "./json.ts";

// ---------------------------------------------------------------------------
// Scraper definition
// ---------------------------------------------------------------------------

/**
 * A declarative, JSON-serializable scraper definition.
 *
 * ```json
 * {
 *   "name": "product",
 *   "inputs": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] },
 *   "source": { "type": "html", "url": "https://shop.example/products/{id}" },
 *   "extract": { "fields": { "title": { "css": "h1" } } },
 *   "example": { "title": "Widget" }
 * }
 * ```
 */
export interface ScraperDefinition {
  /**
   * The definition format this document is written against, as the URL of the
   * published definition schema (also used by editors for autocomplete). A
   * versioned URL pins the format version, the major version of
   * `@scrapeloom/core` (`…/@scrapeloom/core@1/…`): `validateDefinition()`
   * rejects versions this release cannot read. Unversioned and other URLs are
   * accepted and read as the current format.
   *
   * @example "https://unpkg.com/@scrapeloom/core@1/schema/scraper-definition.schema.json"
   */
  $schema?: string;
  /** Human-readable identifier. Included in errors and diagnostics. */
  name: string;
  description?: string;
  /** Free-form version of this definition (not the library version). */
  version?: string;
  /**
   * JSON Schema (draft 2020-12) for the runtime `inputs`. When present, inputs
   * are always validated before any request is made.
   */
  inputs?: JsonSchema;
  /**
   * The URLs this definition handles, as WHATWG URLPattern strings. With
   * `run(definition, { url })`, the first matching pattern's named groups
   * become inputs (and a URL that matches none is rejected before any
   * request). Also used to route a URL to the right definition.
   *
   * @example "https://github.com/:owner/:repo{/*}?"
   */
  urlPattern?: string | string[];
  /** The primary data source. Its document is the root extraction context. */
  source: SourceDefinition;
  /**
   * Additional named sources, fetched lazily (at most once per run) when an
   * extractor references them with `from: { source: "<name>" }`.
   */
  sources?: Record<string, SourceDefinition>;
  /** How to turn the source document into output data. */
  extract: Extractor;
  /**
   * JSON Schema (draft 2020-12) for the extracted result. When present, every
   * run validates its result against it (unless `validateOutput: false`) and
   * throws `ScraperOutputValidationError` on failure. It never changes the
   * data: `default` is not applied and nothing is coerced.
   */
  output?: JsonSchema;
  /** Reusable extractors, referenced with `{ "$ref": "#/fragments/<name>" }`. */
  fragments?: Record<string, Extractor>;
  /**
   * Default request settings for every request the definition makes (the
   * primary source, named sources, `follow`, and pagination). Each source's
   * own `request` is merged over these: headers merge per name, every other
   * field is replaced.
   *
   * @example { "headers": { "User-Agent": "my-bot/1.0 (+https://example.com/bot)" }, "retry": 2 }
   */
  request?: RequestDefinition;
  /** Execution limits that protect against runaway definitions. */
  limits?: Limits;
  /**
   * A JSON illustration of the expected output. Required for documentation and
   * tooling; it is never used to validate results or infer types.
   */
  example: JsonValue;
  /**
   * The inputs that produced `example`. Used by `testScraper()`, `inspect()`
   * drafts, and tooling to re-run the example. Validated against `inputs`.
   */
  exampleInputs?: Record<string, JsonValue>;
  /**
   * A URL that produces `example` (an alternative to `exampleInputs`, merged
   * under it when both are given). Resolved to inputs like `run({ url })`.
   */
  exampleUrl?: string;
  /** Free-form metadata (tags, authorship, ...). Ignored at runtime. */
  metadata?: Record<string, JsonValue>;
}

/** Per-run execution limits. */
export interface Limits {
  /** Maximum HTTP requests (excluding retries) in a single run. Default `100`. */
  maxRequests?: number;
  /** Maximum concurrent requests when following lists of links. Default `4`. */
  concurrency?: number;
  /** Maximum nesting of `follow` extractors. Default `5`. */
  maxDepth?: number;
  /** Minimum delay in milliseconds between the start of consecutive requests. Default `0`. */
  delay?: number;
  /** Maximum evaluation time of a single JSONata expression in milliseconds. Default `5000`. */
  expressionTimeout?: number;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export type SourceType = SourceDefinition["type"];

/** Every supported source type. */
export type SourceDefinition =
  | JsonSourceDefinition
  | HtmlSourceDefinition
  | EmbeddedJsonSourceDefinition
  | RscSourceDefinition
  | XmlSourceDefinition
  | TextSourceDefinition
  | GraphqlSourceDefinition
  | SitemapSourceDefinition
  | FeedSourceDefinition
  | CsvSourceDefinition
  | SseSourceDefinition
  | ICalSourceDefinition;

/** Settings shared by every source, apart from its URL. */
export interface SourceOptions {
  /**
   * Extra template variables computed by extractors evaluated against the
   * inputs object (or, inside `follow`, against the current context).
   * They override inputs with the same name.
   */
  variables?: Record<string, Extractor>;
  /** HTTP request settings. Merged with the runtime `fetchOptions`. */
  request?: RequestDefinition;
  /** Fetch and combine multiple pages. */
  pagination?: PaginationDefinition;
}

export interface SourceBase extends SourceOptions {
  /**
   * RFC 6570 (Level 4) URI Template, expanded with the inputs, any
   * `variables`, and the pagination variable.
   *
   * @example "https://api.example.com/products/{id}{?page,tags*}"
   */
  url: string;
}

/** Options specific to `json` sources. */
export interface JsonSourceOptions {
  type: "json";
  /**
   * Body format. `auto` (default) detects by `Content-Type` and falls back to
   * JSON. `ndjson` yields an array of lines; `jsonp` unwraps `callback(...)`;
   * `turbo-stream` decodes React Router 7 / Remix single-fetch `.data`
   * responses; `remix-deferred` decodes Remix v1/v2 `defer()` responses;
   * `devalue` decodes Nuxt `_payload.json` and SvelteKit `__data.json`
   * responses (SvelteKit's become `{ nodes, data }`).
   */
  format?: "auto" | "json" | "ndjson" | "jsonp" | "turbo-stream" | "remix-deferred" | "devalue";
}

/** Options specific to `html` sources. */
export interface HtmlSourceOptions {
  type: "html";
}

/** Options specific to `embedded-json` sources. */
export interface EmbeddedJsonSourceOptions extends EmbeddedSelector {
  type: "embedded-json";
}

/** Options specific to `rsc` sources. */
export interface RscSourceOptions extends RscSelector {
  type: "rsc";
  /**
   * `inline` (default) fetches HTML and decodes inline Flight data.
   * `standalone` requests the Flight stream directly (sends `RSC: 1`).
   * The response is auto-detected either way.
   */
  mode?: "inline" | "standalone";
}

/** Options specific to `xml` sources. */
export interface XmlSourceOptions {
  type: "xml";
}

/** Options specific to `text` sources. */
export interface TextSourceOptions {
  type: "text";
}

/** Options specific to `graphql` sources. */
export interface GraphqlSourceOptions {
  type: "graphql";
  /** The GraphQL document. Required unless `persistedQuery` is set. */
  query?: string;
  operationName?: string;
  /**
   * GraphQL variables: a static object, or `{ "jsonata": "..." }` evaluated
   * against the template variables (inputs, `variables`, pagination).
   *
   * @example { "jsonata": "{ 'id': id, 'after': cursor }" }
   */
  queryVariables?: Record<string, JsonValue> | DynamicValue;
  /** Automatic persisted query (Apollo APQ): sent as `extensions.persistedQuery`. */
  persistedQuery?: { sha256Hash: string; version?: number };
  /**
   * How GraphQL `errors` are handled: `error` (default) fails when the
   * response has errors and no `data`; partial data is kept with a
   * diagnostic. `ignore` never fails on `errors`.
   */
  errors?: "error" | "ignore";
}

/** Options specific to `sitemap` sources. */
export interface SitemapSourceOptions {
  type: "sitemap";
  /** Fetch child sitemaps of a sitemap index (and `Sitemap:` lines of robots.txt). Default `true`. */
  recurse?: boolean;
  /** Maximum number of sitemap documents fetched, including the first. Default `50`. */
  maxSitemaps?: number;
}

/** Options specific to `feed` sources. */
export interface FeedSourceOptions {
  type: "feed";
}

/** Options specific to `csv` sources. */
export interface CsvSourceOptions {
  type: "csv";
  /**
   * Field delimiter. Default: tab for `text/tab-separated-values` responses
   * and `.tsv` URLs, otherwise detected from the first line among
   * `,`, `;`, tab and `|`.
   */
  delimiter?: string;
  /**
   * `true` (default) uses the first row as column names and yields objects;
   * `false` yields arrays of strings.
   */
  header?: boolean;
  /** Explicit column names (implies the first row is data unless `header` is `true`). */
  columns?: string[];
}

/** Options specific to `sse` sources. */
export interface SseSourceOptions {
  type: "sse";
  /**
   * Wire format. `auto` (default) reads NDJSON media types
   * (`application/x-ndjson`, `application/jsonl`, ...) as `ndjson` and
   * everything else as `event-stream` (`text/event-stream`). In `auto` mode a
   * JSON or HTML response fails with `UNSUPPORTED_CONTENT_TYPE`.
   */
  format?: "auto" | "event-stream" | "ndjson";
  /**
   * How each event's `data` is returned. `auto` (default) parses data that is
   * a JSON object or array (any JSON value in NDJSON) and keeps the rest as
   * text; `json` parses every event (failing with `PARSE_FAILED`); `text`
   * never parses.
   */
  data?: "auto" | "json" | "text";
  /** Stop reading after this many events. */
  maxEvents?: number;
  /** Stop reading after the first event of this type (or of any of these types). It is included. */
  until?: string | string[];
  /**
   * A `data` value that marks the end of the stream; it is not returned.
   * Default `"[DONE]"` (OpenAI-style streams). `false` disables it.
   */
  done?: string | false;
}

/** Options specific to `ical` sources. */
export interface ICalSourceOptions {
  type: "ical";
}

/**
 * A JSON API response. The parsed body is the root context.
 * `format` also decodes common JSON-based framework wire formats.
 */
export interface JsonSourceDefinition extends SourceBase, JsonSourceOptions {}

/** An HTML page. The document root element is the root context. */
export interface HtmlSourceDefinition extends SourceBase, HtmlSourceOptions {}

/**
 * Structured data embedded in an HTML page (or a JavaScript response):
 * JSON-LD, JSON script tags, framework hydration state, JS assignments, or
 * JSON in attributes. The selected value is the root context.
 */
export interface EmbeddedJsonSourceDefinition extends SourceBase, EmbeddedJsonSourceOptions {}

/**
 * React Server Components / React Flight data, either inlined in a Next.js
 * App Router page (`self.__next_f.push`) or a standalone `text/x-component`
 * response. The selected value is the root context.
 */
export interface RscSourceDefinition extends SourceBase, RscSourceOptions {}

/** An XML document (RSS, Atom, sitemaps, SOAP, ...) queried with CSS selectors. */
export interface XmlSourceDefinition extends SourceBase, XmlSourceOptions {}

/** A plain-text response. The body string is the root context. */
export interface TextSourceDefinition extends SourceBase, TextSourceOptions {}

/**
 * A GraphQL endpoint. Sends `{ query, variables, operationName }` (POST by
 * default; `request.method: "GET"` sends them as query parameters). The
 * response's `data` is the root context.
 */
export interface GraphqlSourceDefinition extends SourceBase, GraphqlSourceOptions {}

/**
 * An XML sitemap, sitemap index, plain-text sitemap, or robots.txt (`.gz`
 * supported). The root context is an array of
 * `{ loc, lastmod, changefreq, priority, images, videos, news, alternates }`
 * entries from every sitemap reached.
 */
export interface SitemapSourceDefinition extends SourceBase, SitemapSourceOptions {}

/**
 * An RSS (0.9x, 1.0, 2.0), Atom 1.0, or JSON Feed 1.x document, normalized to
 * `{ format, title, link, description, language, updated, image, authors, items }`.
 */
export interface FeedSourceDefinition extends SourceBase, FeedSourceOptions {}

/** CSV / TSV (RFC 4180). The root context is an array of rows. */
export interface CsvSourceDefinition extends SourceBase, CsvSourceOptions {}

/**
 * Server-sent events (`text/event-stream`, WHATWG HTML) or an NDJSON stream.
 * The root context is an array of `{ id?, event, data, retry? }` events. The
 * body is read incrementally: reading stops at `maxEvents`, `until`, the
 * `done` sentinel, or the request `timeout` (keeping the events received so
 * far), whichever comes first.
 */
export interface SseSourceDefinition extends SourceBase, SseSourceOptions {}

/**
 * An iCalendar (RFC 5545, `text/calendar`) document, normalized to
 * `{ calendar, events, todos, journals }`. `webcal:` URLs are fetched over HTTPS.
 */
export interface ICalSourceDefinition extends SourceBase, ICalSourceOptions {}

/** Which embedded payload kinds to discover. */
export type EmbeddedKind =
  /** `<script type="application/ld+json">`, with `@graph` flattened. */
  | "json-ld"
  /** `<script type="application/json">` and other `*+json` script types. */
  | "json"
  /** Next.js Pages Router `<script id="__NEXT_DATA__">`. */
  | "next-data"
  /** Nuxt 3 `__NUXT_DATA__` (devalue) and Nuxt 2 `window.__NUXT__`. */
  | "nuxt"
  /** Remix `window.__remixContext`. */
  | "remix"
  /** React Router 7 `window.__reactRouterContext` including streamed turbo-stream data. */
  | "react-router"
  /** Apollo Client `window.__APOLLO_STATE__`. */
  | "apollo"
  /** Inertia.js `data-page` attribute. */
  | "inertia"
  /** Astro island `props` attributes. */
  | "astro"
  /** Any `window.X = …` / `var X = …` assignment of a literal to a well-known or configured name. */
  | "assignment"
  /** JSON in an element attribute, selected with `selector` + `attribute`. */
  | "attribute"
  /** SvelteKit hydration data (`kit.start(...)` node data) and `data-sveltekit-fetched` responses. */
  | "sveltekit"
  /** Qwik `<script type="qwik/json">` state (raw; Qwik's object graph is not resolved). */
  | "qwik"
  /** Angular TransferState (`<script id="ng-state">`, legacy `*-state` scripts with `&q;` escaping). */
  | "angular"
  /** Gatsby page info: `{ pagePath, pageDataUrl }`, for following `page-data.json`. */
  | "gatsby"
  /** Shopify storefront data: `ShopifyAnalytics.meta` and product JSON scripts. */
  | "shopify"
  /**
   * Laravel Livewire components (`wire:snapshot` in v3, `wire:initial-data` in v2), one
   * candidate per component: `{ name, id, version, parent, data, snapshot, effects }`.
   */
  | "livewire"
  /**
   * Literal arguments of function calls in inline scripts, e.g. `dataLayer.push({...})`. The
   * value is the argument when the call has one, else the arguments array (non-literal
   * arguments are `null`). Automatic discovery reads only `dataLayer.push`, `gtag`, and
   * `jQuery.extend`/`$.extend`/`Object.assign` into `Drupal.settings` or a state-like global,
   * with object/array arguments; `callee` names the calls to read. Reported after every other kind.
   */
  | "call";

/** Selects embedded structured data from a page. */
export interface EmbeddedSelector {
  /** Kinds to consider. Defaults to every kind (automatic discovery). */
  kind?: EmbeddedKind | EmbeddedKind[];
  /** CSS selector restricting which elements are inspected. */
  selector?: string;
  /** For `attribute` kind: the attribute holding JSON. Implies `kind: "attribute"` when set. */
  attribute?: string;
  /**
   * JavaScript assignment targets to read, e.g. `"window.__INITIAL_STATE__"`.
   * Implies `kind: "assignment"` when set.
   */
  variable?: string | string[];
  /**
   * Functions whose literal call arguments to read, e.g. `"dataLayer.push"`.
   * Implies `kind: "call"` when set.
   */
  callee?: string | string[];
  /** JSONata predicate evaluated against each candidate value; only truthy candidates are kept. */
  match?: string;
  /** Return every matching candidate (array) instead of the first. */
  all?: boolean;
}

/** Selects data from decoded React Server Component payloads. */
export interface RscSelector {
  /**
   * - `payload` (default without `match`): `{ root, chunks, elements, props }`
   * - `props` (default with `match`): the props of every React element, breadth-first
   * - `elements`: every React element as `{ $$typeof, type, key, props }`
   * - `root`: the decoded root model (chunk `0`)
   * - `chunks`: every model chunk by id
   */
  select?: "payload" | "props" | "elements" | "root" | "chunks";
  /** JSONata predicate; selects the first item (of `props`/`elements`) for which it is truthy. */
  match?: string;
  /** With `match`, return every matching item instead of the first. */
  all?: boolean;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** A value computed with a JSONata expression. */
export interface DynamicValue {
  jsonata: string;
}

/**
 * Declarative request settings: a JSON-serializable subset of `RequestInit`
 * plus timeout, retry, and status policies.
 */
export interface RequestDefinition {
  /** HTTP method. Default `GET`. */
  method?: string;
  /** Header values are static strings or JSONata expressions over the template variables. */
  headers?: Record<string, string | DynamicValue>;
  body?: RequestBody;
  /** Per-attempt timeout in milliseconds. Default `30000`; `0` disables. */
  timeout?: number;
  /** Retries for network errors and retryable statuses. A number sets `retries`. Default: no retries. */
  retry?: number | RetryPolicy;
  /** Non-2xx statuses to treat as successful responses (e.g. `[404]`). */
  acceptStatus?: number[];
  /** Detect bot-protection block/challenge pages and fail with `BOT_PROTECTION`. Default `true`. */
  detectBotProtection?: boolean;
  redirect?: "follow" | "error" | "manual";
  credentials?: "omit" | "same-origin" | "include";
  cache?: "default" | "no-store" | "reload" | "no-cache" | "force-cache" | "only-if-cached";
  mode?: "cors" | "no-cors" | "same-origin" | "navigate";
  referrer?: string;
  referrerPolicy?:
    | ""
    | "no-referrer"
    | "no-referrer-when-downgrade"
    | "origin"
    | "origin-when-cross-origin"
    | "same-origin"
    | "strict-origin"
    | "strict-origin-when-cross-origin"
    | "unsafe-url";
  integrity?: string;
  keepalive?: boolean;
  priority?: "high" | "low" | "auto";
}

/**
 * A request body. Provide either a static `value` or a `jsonata` expression
 * evaluated against the template variables (inputs + variables + page).
 */
export type RequestBody =
  | { type: "json"; value?: JsonValue; jsonata?: string }
  | { type: "form"; value?: Record<string, string | string[]>; jsonata?: string }
  | { type: "text"; value?: string; jsonata?: string; contentType?: string };

export interface RetryPolicy {
  /** Maximum number of retries after the first attempt. Default `2`. */
  retries?: number;
  /** Initial backoff delay in milliseconds. Default `500`. */
  backoff?: number;
  /** Backoff multiplier. Default `2`. */
  factor?: number;
  /** Maximum backoff delay in milliseconds. Default `10000`. */
  maxDelay?: number;
  /** Statuses to retry. Default `[408, 425, 429, 500, 502, 503, 504]`. */
  statuses?: number[];
  /** Honour `Retry-After` headers (capped at `maxDelay`). Default `true`. */
  respectRetryAfter?: boolean;
}

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

export type PaginationDefinition = NextPagination | IncrementPagination | CursorPagination;

export interface PaginationBase {
  /** Maximum number of pages, including the first. Default `10`. */
  maxPages?: number;
  /** Evaluated against each page's document; a truthy result stops after that page. */
  stopWhen?: Extractor;
  /** Stop when a page's extracted result is empty. Default `true`. */
  stopWhenEmpty?: boolean;
  /**
   * How page results are combined: `concat` (default) flattens array results
   * into one array (non-arrays are appended); `pages` returns one entry per page.
   */
  combine?: "concat" | "pages";
}

/** Follow a "next page" URL extracted from each page (relative URLs are resolved). */
export interface NextPagination extends PaginationBase {
  type: "next";
  next: Extractor;
}

/** Increment a numeric template variable (page number or offset). */
export interface IncrementPagination extends PaginationBase {
  type: "increment";
  /** Template variable to set, e.g. `page` in `{?page}`. */
  variable: string;
  /** First value. Default `1`. */
  start?: number;
  /** Increment per page. Default `1`. */
  step?: number;
}

/** Pass a cursor extracted from each page into the next request's template. */
export interface CursorPagination extends PaginationBase {
  type: "cursor";
  /** Template variable to set, e.g. `cursor` in `{?cursor}`. Unset on the first request. */
  variable: string;
  /** Extracts the next cursor from each page; missing stops pagination. */
  cursor: Extractor;
}

// ---------------------------------------------------------------------------
// Extractors
// ---------------------------------------------------------------------------

/** Keys that determine an extractor's kind. At most one may be present. */
export type ExtractorKindKey =
  | "css"
  | "jsonata"
  | "path"
  | "const"
  | "first"
  | "merge"
  | "if"
  | "pipe"
  | "follow"
  | "$ref"
  | "xpath";

/** Where an extractor reads from, instead of the current context. */
export type DataReference =
  /** Root of the current document (escapes nested scopes). */
  | "document"
  /** `{ url, status, headers, contentType, links }` of the current document's response (`links`: the parsed `Link` header). */
  | "response"
  /** The validated runtime inputs. */
  | "inputs"
  /** All JSON-LD nodes on the page (`@graph` flattened). */
  | "jsonLd"
  /** All parsed `application/json`-style script values. */
  | "jsonScripts"
  /** Every discovered embedded candidate as `{ kind, name, value }`. */
  | "embedded"
  /** Next.js `__NEXT_DATA__`. */
  | "nextData"
  /** Normalized RSC payload `{ root, chunks, elements, props }`. */
  | "rsc"
  /** Page metadata: title, meta tags, Open Graph, Twitter, links, JSON-LD, microdata. */
  | "metadata"
  /** Open Graph properties as an object (repeated properties become arrays). */
  | "openGraph"
  /** WHATWG microdata items. */
  | "microdata"
  /** Open Graph grouped into objects (`image: [{ url, width, height, alt }]`, `article: { ... }`). */
  | "openGraphObjects"
  /** Microformats2 (`h-card`, `h-entry`, ...) parsed per the mf2 spec: `{ items, rels, rel-urls }`. */
  | "microformats"
  /** RDFa Lite 1.1 items (`vocab`, `typeof`, `property`, `resource`, `prefix`). */
  | "rdfa"
  /** Readable article (requires optional `@mozilla/readability` and `linkedom`). */
  | "article"
  | { embedded: EmbeddedSelector }
  | { rsc: RscSelector }
  /** A named source from `definition.sources`. */
  | { source: string }
  /** A value bound with `let`. */
  | { var: string };

/** What to read from elements matched by a CSS selector. */
export type CssValue =
  /** Text content, trimmed, with whitespace runs collapsed (default). */
  | "text"
  /** Text content exactly as in the document. */
  | "rawText"
  /** Text of direct child text nodes only, trimmed and collapsed. */
  | "ownText"
  /** Inner HTML. */
  | "html"
  /** Outer HTML. */
  | "outerHtml"
  /** Lower-case tag name. */
  | "tag"
  /** All attributes as an object. */
  | "attrs"
  /** `true` if anything matched (never missing). */
  | "exists"
  /** Number of matches (never missing). */
  | "count"
  /** An HTML `<table>` as an array of row objects keyed by header (or arrays when headerless). */
  | "table"
  /** The element itself, as context for `fields` / `extract` (default when they are present). */
  | "element";

/** Options shared by every extractor kind. */
export interface ExtractorBase {
  description?: string;
  /** Read from another data representation instead of the current context. */
  from?: DataReference;
  /**
   * Named values evaluated first (against the current context) and exposed
   * to nested JSONata expressions as `$name` and to `from: { var }`.
   */
  let?: Record<string, Extractor>;
  /**
   * Select every match/item instead of the first. Results are always arrays
   * (`[]` when nothing matched), and `fields` / `extract` apply to each item.
   */
  all?: boolean;
  /** Build an object from the selected value (each item, with `all`). */
  fields?: Record<string, Extractor>;
  /** Apply a nested extractor to the selected value (each item, with `all`). */
  extract?: Extractor;
  /** JSONata predicate applied to each item of an array result; falsy items are removed. */
  filter?: string;
  /** Post-processing steps, applied in order to non-missing values. */
  transform?: Transform | Transform[];
  /** Value used when the result is missing. */
  default?: JsonValue;
  /**
   * What happens when the result is missing and no `default` exists:
   * `null` (default; `[]` with `all`), `omit` the key from the parent object,
   * or throw a `ScraperExtractionError` (`error`).
   */
  missing?: "null" | "omit" | "error";
}

type Exclusive<K extends ExtractorKindKey> = { [P in Exclude<ExtractorKindKey, K>]?: never };

/** Select HTML/XML elements with CSS selectors. */
export interface CssExtractor extends ExtractorBase, Exclusive<"css"> {
  /** A CSS selector, or fallback selectors tried in order until one matches. */
  css: string | string[];
  /** What to read from matched elements. Default `text` (or `element` with `fields`/`extract`). */
  value?: CssValue;
  /** Read an attribute instead (`href`, `src`, `data-id`, ...). */
  attr?: string;
  /**
   * Resolve URL attributes (`href`, `src`, `srcset`, `action`, `poster`, ...)
   * against the document base URL. Default `true`.
   */
  resolveUrls?: boolean;
}

/** Values an XPath extractor can return for node results. */
export type XPathValue =
  /** Text content, trimmed and collapsed (default). */
  | "text"
  /** Text content exactly as in the document. */
  | "rawText"
  /** Inner HTML of element results. */
  | "html"
  /** Outer HTML of element results. */
  | "outerHtml"
  /** The element itself, as context for `fields` / `extract` and `css` (default with them). */
  | "element";

/**
 * Evaluate an XPath 1.0 expression against an HTML/XML context. Node-set
 * results become text (or elements, attributes' values); `string()`,
 * `count()`, and boolean expressions return their scalar result.
 */
export interface XPathExtractor extends ExtractorBase, Exclusive<"xpath"> {
  /** An XPath 1.0 expression, or fallbacks tried in order until one matches. */
  xpath: string | string[];
  /** What to read from element results. Default `text` (or `element` with `fields`/`extract`). */
  value?: XPathValue;
  /** Namespace prefixes for XML documents, e.g. `{ "atom": "http://www.w3.org/2005/Atom" }`. */
  namespaces?: Record<string, string>;
  /** Resolve URL attributes selected with `@href`, `@src`, ... against the base URL. Default `true`. */
  resolveUrls?: boolean;
}

/** Evaluate a JSONata expression against the current JSON context. */
export interface JsonataExtractor extends ExtractorBase, Exclusive<"jsonata"> {
  /**
   * JSONata expression. Bindings: `$inputs`, `$url`, `$response`, `$page`,
   * plus every `let` name. Helper functions: `$resolveUrl`, `$parseNumber`,
   * `$parseDate`, `$collapseWhitespace`.
   */
  jsonata: string;
}

/** Read a value with an RFC 6901 JSON Pointer (`/items/0/name`). */
export interface PathExtractor extends ExtractorBase, Exclusive<"path"> {
  path: string;
}

/** A constant value. */
export interface ConstExtractor extends ExtractorBase, Exclusive<"const"> {
  const: JsonValue;
}

/** Fallbacks: the first extractor producing a non-missing value wins. */
export interface FirstExtractor extends ExtractorBase, Exclusive<"first"> {
  first: Extractor[];
}

/** Shallow-merge object results; later non-missing values override earlier ones. */
export interface MergeExtractor extends ExtractorBase, Exclusive<"merge"> {
  merge: Extractor[];
}

/** Conditional extraction: `then` when `if` is truthy, otherwise `else`. */
export interface ConditionalExtractor extends ExtractorBase, Exclusive<"if"> {
  if: Extractor;
  then: Extractor;
  else?: Extractor;
}

/** Run extractors in sequence; each result becomes the next context. */
export interface PipeExtractor extends ExtractorBase, Exclusive<"pipe"> {
  pipe: Extractor[];
}

/** Request another document (a link, an API call) and extract from it. */
export interface FollowExtractor extends ExtractorBase, Exclusive<"follow"> {
  follow: FollowDefinition;
}

/** Reference a reusable fragment: `{ "$ref": "#/fragments/price" }`. */
export interface RefExtractor extends ExtractorBase, Exclusive<"$ref"> {
  $ref: string;
}

/** Operates on the current context (or `from`) without selecting anything. */
export interface ContextExtractor extends ExtractorBase, Exclusive<never> {}

/** A declarative extraction step. */
export type Extractor =
  | CssExtractor
  | XPathExtractor
  | JsonataExtractor
  | PathExtractor
  | ConstExtractor
  | FirstExtractor
  | MergeExtractor
  | ConditionalExtractor
  | PipeExtractor
  | FollowExtractor
  | RefExtractor
  | ContextExtractor;

/** The `url` of a followed source: a URI template, or an extractor producing URL(s). */
export interface FollowUrl {
  /**
   * An RFC 6570 URI template (expanded with inputs, `variables`, and `let`
   * bindings; relative results resolve against the current document), or an
   * extractor producing a URL — or an array of URLs, fetched concurrently.
   */
  url: string | Extractor;
}

export interface JsonFollowDefinition extends SourceOptions, JsonSourceOptions, FollowUrl {}
export interface HtmlFollowDefinition extends SourceOptions, HtmlSourceOptions, FollowUrl {}
export interface EmbeddedJsonFollowDefinition
  extends SourceOptions, EmbeddedJsonSourceOptions, FollowUrl {}
export interface RscFollowDefinition extends SourceOptions, RscSourceOptions, FollowUrl {}
export interface XmlFollowDefinition extends SourceOptions, XmlSourceOptions, FollowUrl {}
export interface TextFollowDefinition extends SourceOptions, TextSourceOptions, FollowUrl {}
export interface GraphqlFollowDefinition extends SourceOptions, GraphqlSourceOptions, FollowUrl {}
export interface SitemapFollowDefinition extends SourceOptions, SitemapSourceOptions, FollowUrl {}
export interface FeedFollowDefinition extends SourceOptions, FeedSourceOptions, FollowUrl {}
export interface CsvFollowDefinition extends SourceOptions, CsvSourceOptions, FollowUrl {}
export interface SseFollowDefinition extends SourceOptions, SseSourceOptions, FollowUrl {}
export interface ICalFollowDefinition extends SourceOptions, ICalSourceOptions, FollowUrl {}

/** A source to fetch from within extraction (a link, a dependent API call). */
export type FollowDefinition =
  | JsonFollowDefinition
  | HtmlFollowDefinition
  | EmbeddedJsonFollowDefinition
  | RscFollowDefinition
  | XmlFollowDefinition
  | TextFollowDefinition
  | GraphqlFollowDefinition
  | SitemapFollowDefinition
  | FeedFollowDefinition
  | CsvFollowDefinition
  | SseFollowDefinition
  | ICalFollowDefinition;

// ---------------------------------------------------------------------------
// Transforms
// ---------------------------------------------------------------------------

/** Transform steps that need no arguments. */
export type SimpleTransform =
  /** Trim surrounding whitespace. */
  | "trim"
  /** Collapse whitespace runs into single spaces and trim. */
  | "collapseWhitespace"
  | "lowercase"
  | "uppercase"
  /** Convert an HTML string to collapsed text. */
  | "stripTags"
  /** Parse a number from text such as `"$1,299.99"` or `"1.299,99 €"`. */
  | "number"
  /** Like `number`, then truncate to an integer. */
  | "integer"
  /** `true/yes/on/1` → `true`; `false/no/off/0` → `false`. */
  | "boolean"
  /** Parse a date (ISO 8601, RFC 2822, epoch ms) into an ISO 8601 string. */
  | "date"
  /** Parse a JSON string. */
  | "json"
  /** Resolve a (relative) URL against the document base URL. */
  | "url"
  /** Convert a scalar to a string. */
  | "string"
  /** First item of an array. */
  | "first"
  /** Last item of an array. */
  | "last"
  /** Remove duplicate items (deep equality). */
  | "unique"
  /** Remove missing items (`null`, `""`, `[]`). */
  | "compact"
  /** Flatten one level of nested arrays. */
  | "flatten"
  | "reverse"
  /** Length of a string or array. */
  | "length"
  /**
   * Denormalize a JSON:API document: its primary data as `{ id, type, ...attributes }`
   * objects whose relationships are replaced by the included resources (or
   * `{ id, type }` identifiers when not included).
   */
  | "jsonApi"
  /**
   * Parse an llms.txt file into `{ title, summary, details, sections: [{ name, optional,
   * links: [{ title, url, description }] }] }`. Relative URLs are resolved.
   */
  | "llmsTxt"
  /**
   * Read a TanStack Query (React Query v4–v5, tRPC) dehydrated state — or an
   * object whose `dehydratedState`, `trpcState`, or `state` member is one —
   * into `[{ key, hash, status, data, error, updatedAt }]`, one item per query.
   * superjson `{ json, meta }` wrappers are unwrapped.
   */
  | "dehydratedQueries";

/** A single transform step. */
export type Transform =
  | SimpleTransform
  /** Regular-expression match. Returns `group` (default: group 1, or the whole match). */
  | { regex: string; flags?: string; group?: number | string; all?: boolean }
  /** Regular-expression replacement (global by default). `$1` style references are supported. */
  | { replace: string; with?: string; flags?: string }
  /** Split a string by a literal separator. */
  | { split: string }
  /** Join an array of strings. */
  | { join: string }
  /** `Array.prototype.slice` semantics. */
  | { slice: [number] | [number, number] }
  /** Number parsing with an explicit decimal separator. */
  | { number: { decimal?: "." | "," } }
  /**
   * Date parsing. `picture` uses XPath/JSONata picture strings (e.g.
   * `"[D01]/[M01]/[Y0001]"`); `unit` interprets numbers as epoch `s` or `ms`.
   */
  | { date: { picture?: string; unit?: "s" | "ms" } }
  /** Resolve against an explicit base URL. */
  | { url: { base: string } }
  /** Lookup table; unmatched values become `default` (or missing). */
  | { map: Record<string, JsonValue>; default?: JsonValue }
  /** Arbitrary JSONata over the value (`$`), with the usual bindings. */
  | { jsonata: string };
