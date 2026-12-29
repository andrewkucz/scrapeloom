/**
 * What the Studio's visual builder knows about definitions: how to read each
 * part, which parts it can show as controls, and the text edits behind every
 * control. The definition text stays the only copy of the data; everything
 * here is a pure function of the parsed definition.
 *
 * Whatever is not modelled is reported by the `other…` functions, so the UI
 * can list it and offer it as code.
 */
import type { FieldReport } from "@scrapeloom/core";
import { deepEqual, type Edit, getAt, isObject, type JsonObject, type Path } from "./textEdits.ts";

const keysAfter = (order: readonly string[], key: string) => order.slice(order.indexOf(key) + 1);

/** Sets a key, putting a new one at its usual place in the object. */
function put(order: readonly string[], parent: Path, key: string, value: unknown): Edit {
  return { op: "set", path: [...parent, key], value, before: keysAfter(order, key) };
}

const drop = (parent: Path, object: JsonObject, ...keys: string[]): Edit[] =>
  keys
    .filter((key) => Object.hasOwn(object, key))
    .map((key) => ({ op: "remove", path: [...parent, key] }));

/** `base`, or `base2`, `base3`, … when it is taken. */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base}${i}`)) return `${base}${i}`;
}

// ---------------------------------------------------------------------------
// Values typed into a text box
// ---------------------------------------------------------------------------

/** Shows a JSON value in a text box: strings as they are, unless they read as something else. */
export function formatLiteral(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string" && parseLiteral(value) === value) return value;
  return JSON.stringify(value);
}

/** A setting that should be text, for a text box. Anything else shows as JSON, not `[object Object]`. */
export const plainText = (value: unknown): string =>
  value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);

/** Reads a text box as JSON when it is JSON (`12`, `true`, `[]`, `"12"`), else as text. */
export function parseLiteral(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function literalType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "list";
  if (typeof value === "string") return "text";
  if (typeof value === "boolean") return "true/false";
  return typeof value;
}

// ---------------------------------------------------------------------------
// The top level
// ---------------------------------------------------------------------------

export const TOP_ORDER = [
  "$schema",
  "name",
  "description",
  "version",
  "metadata",
  "urlPattern",
  "inputs",
  "exampleInputs",
  "exampleUrl",
  "request",
  "source",
  "sources",
  "fragments",
  "extract",
  "output",
  "limits",
  "example",
];

/** Top-level parts with their own section; the rest is listed under Advanced. */
const TOP_MODELLED = new Set([
  "name",
  "description",
  "inputs",
  "exampleInputs",
  "source",
  "extract",
]);

/** Advanced top-level parts: what they are, and what adding one starts from. */
export const TOP_ADVANCED: Record<string, { hint: string; starter?: unknown }> = {
  request: {
    hint: "Headers, method, timeout and retries for every request",
    starter: { headers: { "Accept-Language": "en" } },
  },
  urlPattern: {
    hint: "Which page URLs this scraper accepts",
    starter: "https://example.com/:section/:id",
  },
  limits: { hint: "Request limits and delays", starter: { maxRequests: 100, delay: 0 } },
  sources: { hint: "Other pages or APIs that fields can read from", starter: {} },
  fragments: { hint: "Extraction steps shared by several fields", starter: {} },
  output: { hint: "A JSON Schema every result must satisfy", starter: { type: "object" } },
  exampleUrl: { hint: "A page URL that produces the example", starter: "https://example.com/" },
  metadata: { hint: "Your own notes; ignored when running", starter: {} },
  version: { hint: "Your own version of this definition", starter: "1" },
  example: { hint: "Sample output that health checks compare with", starter: null },
  $schema: { hint: "The definition format version" },
};

export const otherTopKeys = (definition: JsonObject): string[] =>
  Object.keys(definition).filter((key) => !TOP_MODELLED.has(key));

export const setTop = (key: string, value: unknown): Edit => put(TOP_ORDER, [], key, value);

/** `description` is optional: clearing the box removes it. */
export function setDescription(definition: JsonObject, value: string): Edit[] {
  return value === "" ? drop([], definition, "description") : [setTop("description", value)];
}

/** The format new definitions are written in. A test keeps it equal to core's `DEFINITION_SCHEMA_URL`. */
export const DEFINITION_SCHEMA =
  "https://unpkg.com/@scrapeloom/core@2/schema/scraper-definition.schema.json";

/** The least a definition needs: what New starts from. */
export const BLANK_DEFINITION = {
  $schema: DEFINITION_SCHEMA,
  name: "my-scraper",
  source: { type: "html", url: "" },
  extract: { fields: {} },
  example: null,
};

// ---------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------

/** What extractors read: elements, parsed data, or plain text. */
export type ContextKind = "markup" | "data" | "text";

export const SOURCE_TYPES: { type: string; label: string; hint: string }[] = [
  { type: "html", label: "Web page (HTML)", hint: "Read elements of a page with CSS selectors." },
  { type: "json", label: "JSON API", hint: "Read values from a JSON response by their path." },
  {
    type: "embedded-json",
    label: "Data inside a page",
    hint: "Read JSON a page carries in its scripts, such as JSON-LD or framework state.",
  },
  { type: "feed", label: "RSS or Atom feed", hint: "Entries are under /items." },
  { type: "sitemap", label: "Sitemap", hint: "A list of { loc, lastmod, … } entries." },
  { type: "csv", label: "CSV or TSV file", hint: "A list of rows, named by the first row." },
  { type: "xml", label: "XML document", hint: "Read elements with CSS selectors or XPath." },
  { type: "graphql", label: "GraphQL API", hint: "Send a query and read the response's data." },
  { type: "ical", label: "Calendar (iCal)", hint: "Events are under /events." },
  {
    type: "text",
    label: "Plain text",
    hint: "Read parts of the text with JSONata and clean-up steps.",
  },
  { type: "rsc", label: "React Server Components", hint: "Data streamed into a Next.js page." },
  { type: "sse", label: "Event stream (SSE)", hint: "A list of { event, data } messages." },
];

export function sourceContext(type: unknown): ContextKind {
  if (type === "html" || type === "xml") return "markup";
  return type === "text" ? "text" : "data";
}

const SOURCE_ORDER = [
  "type",
  "url",
  "query",
  "operationName",
  "queryVariables",
  "kind",
  "variables",
  "request",
  "pagination",
];

/** Keys of `source` (or `follow`) that have no control of their own. */
export function otherSourceKeys(source: JsonObject, { follow = false } = {}): string[] {
  const modelled = new Set(["type", "url"]);
  if (!follow) modelled.add("pagination");
  if (source.type === "graphql" && typeof (source.query ?? "") === "string") modelled.add("query");
  if (source.type === "embedded-json" && typeof (source.kind ?? "") === "string") {
    modelled.add("kind");
  }
  return Object.keys(source).filter((key) => !modelled.has(key));
}

export const setSource = (path: Path, key: string, value: unknown): Edit =>
  put(SOURCE_ORDER, path, key, value);

export const EMBEDDED_KINDS = [
  "json-ld",
  "json",
  "next-data",
  "nuxt",
  "remix",
  "react-router",
  "apollo",
  "inertia",
  "astro",
  "sveltekit",
  "qwik",
  "angular",
  "gatsby",
  "shopify",
  "livewire",
];

// ---- URL variables --------------------------------------------------------

export interface TemplateVariable {
  name: string;
  /** The expression's operator: `+`, `#`, `.`, `/`, `;`, `?`, `&`, or "". */
  operator: string;
}

const EXPRESSION = /\{([+#./;?&]?)([^{}]*)\}/g;

/** The variables of an RFC 6570 URL template, each once. */
export function templateVariables(url: unknown): TemplateVariable[] {
  if (typeof url !== "string") return [];
  const found = new Map<string, TemplateVariable>();
  for (const [, operator = "", list = ""] of url.matchAll(EXPRESSION)) {
    for (const spec of list.split(",")) {
      const name = spec.replace(/\*$|:\d+$/, "").trim();
      if (name && !found.has(name)) found.set(name, { name, operator });
    }
  }
  return [...found.values()];
}

/** Where a URL variable's value comes from; `null` when nothing provides it. */
export function variableOrigin(
  definition: JsonObject,
  name: string,
): "input" | "pagination" | "computed" | null {
  if (getAt(definition, ["source", "pagination", "variable"]) === name) return "pagination";
  if (getAt(definition, ["source", "variables", name]) !== undefined) return "computed";
  if (getAt(definition, ["inputs", "properties", name]) !== undefined) return "input";
  return null;
}

/**
 * Renames a variable. In `{?q}` the name is also the query parameter (`?q=`),
 * so those are left alone unless `parameters` is set.
 */
function renameInTemplate(
  url: string,
  from: string,
  to: string,
  { parameters = false } = {},
): string {
  return url.replaceAll(EXPRESSION, (whole, operator: string, list: string) =>
    !parameters && operator !== "" && ";?&".includes(operator)
      ? whole
      : `{${operator}${list
          .split(",")
          .map((spec) => spec.replace(/^([^*:]+)/, (name) => (name === from ? to : name)))
          .join(",")}}`,
  );
}

const URL_INPUT = { type: "string", format: "uri", description: "The page to scrape." };

/** `{+url}`, optionally with the page variable pagination adds. */
const ANY_PAGE = /^\{\+url\}(?:\{[?&]\w+\})?$/;

/** Whether the scraper takes any page: its address is the `url` input. */
export const takesAnyPage = (definition: JsonObject): boolean =>
  ANY_PAGE.test(String(getAt(definition, ["source", "url"])));

/** The template with values filled in; good enough for an example address. */
function fillTemplate(url: string, values: unknown): string {
  return url.replaceAll(EXPRESSION, (_, operator: string, list: string) => {
    const filled = list
      .split(",")
      .map((spec) => spec.replace(/\*$|:\d+$/, "").trim())
      .map((name) => ({ name, value: getAt(values, [name]) }))
      .filter(({ value }) => value !== undefined && value !== null)
      .map(({ name, value }) => {
        const plain = plainText(value);
        const text = operator === "+" || operator === "#" ? plain : encodeURIComponent(plain);
        return operator !== "" && ";?&".includes(operator) ? `${name}=${text}` : text;
      });
    if (filled.length === 0) return "";
    return (
      (operator === "+" ? "" : operator) + filled.join(operator === "?" ? "&" : operator || ",")
    );
  });
}

/** The pagination variable, when it is part of the address. */
function pageVariable(definition: JsonObject): string | undefined {
  const variable = getAt(definition, ["source", "pagination", "variable"]);
  const url = getAt(definition, ["source", "url"]);
  return typeof variable === "string" && templateVariables(url).some((v) => v.name === variable)
    ? variable
    : undefined;
}

/** Makes the page address the `url` input, with the current address as the example. */
export function anyPageEdits(definition: JsonObject): Edit[] {
  const url = getAt(definition, ["source", "url"]);
  const page = pageVariable(definition);
  const template = typeof url === "string" ? url : "";
  const literal = fillTemplate(
    page === undefined ? template : removeVariable(template, page),
    definition.exampleInputs,
  );
  const suffix = page === undefined ? "" : `{${literal.includes("?") ? "&" : "?"}${page}}`;
  return [
    setSource(["source"], "url", `{+url}${suffix}`),
    ...(getAt(definition, ["inputs", "properties", "url"]) === undefined
      ? addInput(definition, "url", URL_INPUT, literal === "" ? undefined : literal)
      : literal === ""
        ? []
        : editInputExample(definition, "url", literal)),
  ];
}

/** Goes back to one address: the example page, when there is one. */
export function onePageEdits(definition: JsonObject): Edit[] {
  const example = getAt(definition, ["exampleInputs", "url"]);
  const input = getAt(definition, ["inputs", "properties", "url"]);
  // The input goes too, unless it has settings of its own or something else may read it.
  const plain =
    isObject(input) &&
    Object.keys(input).every((key) => ["type", "format", "description"].includes(key));
  const { inputs: _i, exampleInputs: _e, source, ...rest } = definition;
  const { url: _u, ...options } = isObject(source) ? source : {};
  const readElsewhere =
    definition.request !== undefined ||
    options.request !== undefined ||
    options.variables !== undefined ||
    /\$inputs|"from":"inputs"|\{[^{}"]*\burl\b[^{}"]*\}/.test(JSON.stringify([rest, options]));
  const address = typeof example === "string" ? example : "";
  const page = pageVariable(definition);
  return [
    setSource(["source"], "url", page === undefined ? address : addQueryVariable(address, page)),
    ...(plain && !readElsewhere ? removeInput(definition, "url") : []),
  ];
}

/**
 * Turns part of the URL (a selection in its text box) into an input: the text
 * becomes the example, and the input is named after its query parameter.
 * `undefined` when the selection cannot be one.
 */
export function inputFromUrlPart(
  definition: JsonObject,
  start: number,
  end: number,
): { name: string; edits: Edit[] } | undefined {
  const url = getAt(definition, ["source", "url"]);
  if (typeof url !== "string") return undefined;
  const selected = url.slice(start, end);
  const inside = url.slice(0, start).lastIndexOf("{") > url.slice(0, start).lastIndexOf("}");
  if (/[{}]/.test(selected) || inside) return undefined;
  const parameter = /[?&]([A-Za-z_]\w*)=[^&=]*$/.exec(url.slice(0, start))?.[1];
  const taken = [
    ...Object.keys((getAt(definition, ["inputs", "properties"]) as JsonObject | undefined) ?? {}),
    ...templateVariables(url).map((v) => v.name),
  ];
  const name = uniqueName(parameter ?? "value", taken);
  let example = parameter ? selected.replaceAll("+", " ") : selected;
  try {
    example = decodeURIComponent(example);
  } catch {
    // Not percent-encoded: use it as it is.
  }
  // `{name}` escapes reserved characters; `{+name}` keeps them, for paths.
  const expression = /[/:?#]/.test(selected) ? `{+${name}}` : `{${name}}`;
  return {
    name,
    edits: [
      setSource(["source"], "url", url.slice(0, start) + expression + url.slice(end)),
      ...addInput(definition, name, { type: "string" }, example === "" ? undefined : example),
    ],
  };
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export const INPUT_TYPES = [
  { type: "text", label: "Text" },
  { type: "url", label: "URL" },
  { type: "integer", label: "Whole number" },
  { type: "number", label: "Number" },
  { type: "boolean", label: "Yes / no" },
] as const;
export type InputType = (typeof INPUT_TYPES)[number]["type"];

export interface InputRow {
  name: string;
  property: unknown;
  /** `null` when the schema is one the builder has no control for. */
  type: InputType | null;
  required: boolean;
  example: unknown;
  /** Schema keywords without a control, such as `pattern` or `enum`. */
  other: string[];
}

const INPUT_NAME = /^[A-Za-z0-9_]+$/;

function inputType(property: unknown): InputType | null {
  if (!isObject(property)) return null;
  switch (property.type) {
    case "string":
      return property.format === "uri" ? "url" : "text";
    case "integer":
    case "number":
    case "boolean":
      return property.type;
    default:
      return null;
  }
}

export function readInputs(definition: JsonObject): InputRow[] {
  const properties = getAt(definition, ["inputs", "properties"]);
  const required = getAt(definition, ["inputs", "required"]);
  if (!isObject(properties)) return [];
  return Object.entries(properties).map(([name, property]) => ({
    name,
    property,
    type: inputType(property),
    required: Array.isArray(required) && required.includes(name),
    example: getAt(definition, ["exampleInputs", name]),
    other: isObject(property)
      ? Object.keys(property).filter(
          (key) =>
            !["type", "description", "default"].includes(key) &&
            !(key === "format" && property.format === "uri"),
        )
      : [],
  }));
}

/** Parts of the inputs schema (or stray examples) that the rows do not show. */
export function otherInputKeys(definition: JsonObject): { schema: string[]; examples: string[] } {
  const { inputs, exampleInputs } = definition;
  const properties = getAt(definition, ["inputs", "properties"]);
  const schema = isObject(inputs)
    ? Object.keys(inputs).filter(
        (key) =>
          !(key === "type" && inputs.type === "object") &&
          !(key === "properties" && isObject(properties)) &&
          !(key === "required" && Array.isArray(inputs.required)),
      )
    : inputs === undefined
      ? []
      : ["inputs"];
  const examples = isObject(exampleInputs)
    ? Object.keys(exampleInputs).filter(
        (key) => !isObject(properties) || !Object.hasOwn(properties, key),
      )
    : exampleInputs === undefined
      ? []
      : ["exampleInputs"];
  return { schema, examples };
}

/** Why a name cannot be used, or `undefined`. */
export function inputNameProblem(name: string, others: readonly string[]): string | undefined {
  if (name === "") return "An input needs a name.";
  if (others.includes(name)) return `There is already an input called “${name}”.`;
  if (!INPUT_NAME.test(name)) return "Use letters, digits and _ only, so URLs can refer to it.";
  return undefined;
}

export function addInput(
  definition: JsonObject,
  name: string,
  property: JsonObject = { type: "string" },
  example?: unknown,
): Edit[] {
  const { inputs } = definition;
  const required = getAt(definition, ["inputs", "required"]);
  return [
    ...(isObject(inputs)
      ? [
          { op: "set", path: ["inputs", "properties", name], value: property } as const,
          ...(Array.isArray(required) && required.includes(name)
            ? []
            : [
                {
                  op: "set",
                  path: ["inputs", "required"],
                  value: [...(Array.isArray(required) ? required : []), name],
                } as const,
              ]),
        ]
      : [setTop("inputs", { type: "object", properties: { [name]: property }, required: [name] })]),
    ...(example === undefined
      ? []
      : isObject(definition.exampleInputs)
        ? [setInputExample(name, example)]
        : [setTop("exampleInputs", { [name]: example })]),
  ];
}

export function setInputExample(name: string, value: unknown): Edit {
  return { op: "set", path: ["exampleInputs", name], value };
}

/** Sets or (with `undefined`) clears an example, creating `exampleInputs` at its usual place. */
export function editInputExample(definition: JsonObject, name: string, value: unknown): Edit[] {
  const { exampleInputs } = definition;
  if (value === undefined) {
    if (!isObject(exampleInputs) || !Object.hasOwn(exampleInputs, name)) return [];
    return [{ op: "remove", path: ["exampleInputs", name] }];
  }
  return isObject(exampleInputs)
    ? [setInputExample(name, value)]
    : [setTop("exampleInputs", { [name]: value })];
}

export function removeInput(definition: JsonObject, name: string): Edit[] {
  const required = getAt(definition, ["inputs", "required"]);
  const position = Array.isArray(required) ? required.indexOf(name) : -1;
  return [
    { op: "remove", path: ["inputs", "properties", name] },
    ...(position === -1
      ? []
      : [
          {
            op: "remove",
            path:
              (required as unknown[]).length === 1
                ? ["inputs", "required"]
                : ["inputs", "required", position],
          } as const,
        ]),
    ...editInputExample(definition, name, undefined),
  ];
}

/** Renames an input everywhere it is declared, and in the URL where that keeps the address. */
export function renameInput(definition: JsonObject, from: string, to: string): Edit[] {
  const required = getAt(definition, ["inputs", "required"]);
  const position = Array.isArray(required) ? required.indexOf(from) : -1;
  const examples = definition.exampleInputs;
  const url = getAt(definition, ["source", "url"]);
  const renamed =
    typeof url === "string" && !templateVariables(url).some((v) => v.name === to)
      ? renameInTemplate(url, from, to)
      : url;
  return [
    { op: "rename", path: ["inputs", "properties", from], to },
    ...(position === -1
      ? []
      : [{ op: "set", path: ["inputs", "required", position], value: to } as const]),
    ...(isObject(examples) && Object.hasOwn(examples, from) && !Object.hasOwn(examples, to)
      ? [{ op: "rename", path: ["exampleInputs", from], to } as const]
      : []),
    ...(renamed === url ? [] : [setSource(["source"], "url", renamed)]),
  ];
}

export function setInputRequired(definition: JsonObject, name: string, on: boolean): Edit[] {
  const required = getAt(definition, ["inputs", "required"]);
  const names = Array.isArray(required) ? (required as unknown[]) : [];
  if (names.includes(name) === on) return [];
  if (on) return [{ op: "set", path: ["inputs", "required"], value: [...names, name] }];
  return names.length === 1
    ? [{ op: "remove", path: ["inputs", "required"] }]
    : [{ op: "remove", path: ["inputs", "required", names.indexOf(name)] }];
}

const PROPERTY_ORDER = ["type", "format", "description", "default"];

export function setInputType(definition: JsonObject, name: string, type: InputType): Edit[] {
  const path = ["inputs", "properties", name];
  const property = getAt(definition, path);
  if (!isObject(property)) return [];
  const example = getAt(definition, ["exampleInputs", name]);
  const edits: Edit[] = [
    {
      op: "set",
      path: [...path, "type"],
      value: type === "text" || type === "url" ? "string" : type,
    },
  ];
  if (type === "url") edits.push(put(PROPERTY_ORDER, path, "format", "uri"));
  else if (property.format === "uri") edits.push({ op: "remove", path: [...path, "format"] });
  if (example !== undefined) {
    const converted = readInputValue(type, plainText(example));
    if (converted !== example) edits.push(...editInputExample(definition, name, converted));
  }
  return edits;
}

export function setInputProperty(
  definition: JsonObject,
  name: string,
  key: "description" | "default",
  value: unknown,
): Edit[] {
  const path = ["inputs", "properties", name];
  const property = getAt(definition, path);
  if (!isObject(property)) return [];
  if (value === undefined || (key === "description" && value === "")) {
    return drop(path, property, key);
  }
  return [put(PROPERTY_ORDER, path, key, value)];
}

/** A typed value for an input, from a text box. Blank means none; what does not fit stays text. */
export function readInputValue(type: InputType | null, text: string): unknown {
  if (text === "") return undefined;
  switch (type) {
    case "text":
    case "url":
      return text;
    case "integer":
    case "number":
      return text.trim() === "" || Number.isNaN(Number(text)) ? text : Number(text);
    case "boolean":
      return text === "true" ? true : text === "false" ? false : text;
    default:
      return parseLiteral(text);
  }
}

// ---------------------------------------------------------------------------
// Extractors
// ---------------------------------------------------------------------------

/** Keys that decide how a value is found; an extractor has at most one. */
const KIND_KEYS = [
  "css",
  "xpath",
  "jsonata",
  "path",
  "const",
  "first",
  "merge",
  "if",
  "pipe",
  "follow",
  "$ref",
];

const EXTRACTOR_ORDER = [
  "description",
  "let",
  "from",
  ...KIND_KEYS,
  "value",
  "attr",
  "all",
  "fields",
  "extract",
  "filter",
  "transform",
  "default",
  "missing",
];

/** How a value is found. `context` is the current item itself, without a selector. */
export type Method =
  | "css"
  | "xpath"
  | "path"
  | "jsonata"
  | "const"
  | "first"
  | "follow"
  | "context";

export const METHOD_LABELS: Record<Method, string> = {
  css: "CSS selector",
  xpath: "XPath",
  path: "JSON path",
  jsonata: "JSONata",
  const: "Fixed value",
  first: "First match",
  follow: "Another page (link)",
  context: "Everything here",
};

/** The methods to offer for a kind of document. */
export function methodsFor(context: ContextKind): Method[] {
  if (context === "markup") return ["css", "xpath", "first", "follow", "const", "context"];
  if (context === "text") return ["jsonata", "first", "const", "context"];
  return ["path", "jsonata", "first", "follow", "const", "context"];
}

const isTextOrList = (value: unknown) =>
  typeof value === "string" ||
  (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string"));

/** How this extractor finds its value; `null` when only code can show it. */
export function methodOf(extractor: unknown): Method | null {
  if (!isObject(extractor)) return null;
  const kinds = KIND_KEYS.filter((key) => Object.hasOwn(extractor, key));
  if (kinds.length === 0) return "context";
  if (kinds.length > 1) return null;
  switch (kinds[0]) {
    case "css":
    case "xpath":
      return isTextOrList(extractor[kinds[0]]) ? kinds[0] : null;
    case "path":
    case "jsonata":
      return typeof extractor[kinds[0]] === "string" ? kinds[0] : null;
    case "const":
      return "const";
    case "first":
      return Array.isArray(extractor.first) ? "first" : null;
    case "follow":
      return isObject(extractor.follow) &&
        (typeof extractor.follow.url === "string" || isObject(extractor.follow.url))
        ? "follow"
        : null;
    default:
      return null;
  }
}

/** A one-line description of an extractor, for rows whose controls are folded away. */
export function describeExtractor(extractor: unknown): string {
  if (!isObject(extractor)) return JSON.stringify(extractor) ?? "";
  const method = methodOf(extractor);
  const count = isObject(extractor.fields) ? Object.keys(extractor.fields).length : 0;
  const inside =
    extractor.fields === undefined ? "" : ` · ${count} ${count === 1 ? "field" : "fields"}`;
  switch (method) {
    case "css":
    case "xpath":
    case "path":
    case "jsonata": {
      const value = extractor[method];
      return `${Array.isArray(value) ? value.join(" or ") : String(value)}${inside}`;
    }
    case "const":
      return `Always ${formatLiteral(extractor.const) || "empty"}`;
    case "first": {
      const list = extractor.first as unknown[];
      return `First match of ${list.length}: ${list.map(describeExtractor).join(", then ")}${inside}`;
    }
    case "follow": {
      const url = getAt(extractor, ["follow", "url"]);
      return `Page at ${typeof url === "string" ? url : describeExtractor(url)}${inside}`;
    }
    case "context":
      return count > 0 || extractor.fields !== undefined
        ? `Group${inside}`
        : "Everything at this level";
    default: {
      const kind = KIND_KEYS.find((key) => Object.hasOwn(extractor, key)) ?? "code";
      const names: Record<string, string> = {
        merge: "Merged from several",
        if: "Depends on a condition",
        pipe: "Several steps in a row",
        $ref: `Shared part ${String(extractor.$ref)}`,
      };
      return `${names[kind] ?? `Custom ${kind}`}${inside}`;
    }
  }
}

// ---- Where it reads from --------------------------------------------------

export const REFERENCES: { value: string; label: string; markupOnly?: boolean }[] = [
  { value: "metadata", label: "Page metadata", markupOnly: true },
  { value: "openGraph", label: "Open Graph tags", markupOnly: true },
  { value: "jsonLd", label: "JSON-LD", markupOnly: true },
  { value: "microdata", label: "Microdata", markupOnly: true },
  { value: "nextData", label: "Next.js data", markupOnly: true },
  { value: "jsonScripts", label: "JSON in script tags", markupOnly: true },
  { value: "embedded", label: "All embedded data", markupOnly: true },
  { value: "openGraphObjects", label: "Open Graph objects", markupOnly: true },
  { value: "microformats", label: "Microformats", markupOnly: true },
  { value: "rdfa", label: "RDFa", markupOnly: true },
  { value: "rsc", label: "React Server Components", markupOnly: true },
  { value: "article", label: "Readable article", markupOnly: true },
  { value: "document", label: "The whole document" },
  { value: "response", label: "The response (URL, status, headers)" },
  { value: "inputs", label: "The scraper's inputs" },
];

/** `from` as a menu value: `""` for the current item, `null` when only code can show it. */
export function referenceOf(from: unknown): string | null {
  if (from === undefined) return "";
  if (typeof from === "string") return REFERENCES.some((r) => r.value === from) ? from : null;
  if (!isObject(from) || Object.keys(from).length !== 1) return null;
  if (typeof from.source === "string") return `source:${from.source}`;
  if (typeof from.var === "string") return `var:${from.var}`;
  return null;
}

/** Points an extractor somewhere else, and changes a method that cannot read it. */
export function setReference(
  path: Path,
  extractor: JsonObject,
  reference: string,
  context: ContextKind,
  definition: JsonObject,
): Edit[] {
  const [kind = "", name] = reference.split(/:(.*)/s);
  const from = reference === "" ? undefined : name === undefined ? kind : { [kind]: name };
  const edits =
    from === undefined ? drop(path, extractor, "from") : [put(EXTRACTOR_ORDER, path, "from", from)];
  if (kind === "var") return edits; // Holds anything.
  const target = readsFrom({ from }, context, definition);
  const method = methodOf(extractor);
  if (target === "data" && (method === "css" || method === "xpath")) {
    edits.push(...setMethod(path, extractor, "path", target));
  }
  if (target === "markup" && (method === "path" || method === "jsonata")) {
    edits.push(...setMethod(path, extractor, "css", target));
  }
  return edits;
}

/** What an extractor's selector is applied to. */
export function readsFrom(
  extractor: JsonObject,
  context: ContextKind,
  definition: JsonObject,
): ContextKind {
  const { from } = extractor;
  if (from === undefined) return context;
  if (from === "document") return sourceContext(getAt(definition, ["source", "type"]));
  if (isObject(from) && typeof from.source === "string") {
    return sourceContext(getAt(definition, ["sources", from.source, "type"]));
  }
  return "data";
}

/** What an extractor's fields read: the matched element, or the value it found. */
export function fieldsContext(
  extractor: JsonObject,
  context: ContextKind,
  definition: JsonObject,
): ContextKind {
  switch (methodOf(extractor)) {
    case "css":
    case "xpath":
      return "markup";
    case "path":
    case "jsonata":
    case "const":
      return "data";
    case "follow":
      return sourceContext(getAt(extractor, ["follow", "type"]));
    case "first":
      return fieldsContext((extractor.first as JsonObject[])[0] ?? {}, context, definition);
    default:
      return readsFrom(extractor, context, definition);
  }
}

// ---- Keys without a control -----------------------------------------------

/** Keys of an extractor that have no control, to list as advanced. */
export function otherExtractorKeys(extractor: JsonObject): string[] {
  const method = methodOf(extractor);
  return Object.keys(extractor).filter((key) => {
    const value = extractor[key];
    switch (key) {
      case "from":
        return referenceOf(value) === null;
      case "value":
        return method !== "css" || !TAKES.some((take) => take.value === `value:${String(value)}`);
      case "attr":
        return method !== "css" || typeof value !== "string" || "value" in extractor;
      case "all":
        return typeof value !== "boolean";
      case "fields":
        return !isObject(value) || "extract" in extractor;
      case "filter":
        return typeof value !== "string";
      case "transform":
        return typeof value !== "string" && !isObject(value) && !Array.isArray(value);
      case "missing":
        return "default" in extractor || !["null", "omit", "error"].includes(value as string);
      case "default":
        return false;
      default:
        return key !== method;
    }
  });
}

// ---- What it returns ------------------------------------------------------

/** One value, a list of values, an object with fields, or a list of such objects. */
export type Returns = "value" | "list" | "object" | "objects";

export const RETURNS_LABELS: Record<Returns, string> = {
  value: "One value",
  list: "A list of values",
  object: "An object with fields",
  objects: "A list of objects",
};

export function returnsOf(extractor: JsonObject): Returns {
  const list = extractor.all === true;
  if (extractor.fields !== undefined) return list ? "objects" : "object";
  return list ? "list" : "value";
}

export function setReturns(
  path: Path,
  extractor: JsonObject,
  to: Returns,
  context: ContextKind,
  definition: JsonObject,
): Edit[] {
  const list = to === "list" || to === "objects";
  const structured = to === "object" || to === "objects";
  const method = methodOf(extractor);
  const edits: Edit[] = [];
  // Fields read the matched element, so there is nothing to take from it.
  if (structured && method === "css") edits.push(...drop(path, extractor, "attr", "value"));
  if (structured && method === "first") {
    for (const [i, alternative] of (extractor.first as unknown[]).entries()) {
      if (methodOf(alternative) !== "css") continue;
      const at = [...path, "first", i];
      edits.push(...drop(at, alternative as JsonObject, "attr"));
      edits.push(put(EXTRACTOR_ORDER, at, "value", "element"));
    }
  }
  if (list) edits.push(put(EXTRACTOR_ORDER, path, "all", true));
  else edits.push(...drop(path, extractor, "all", "filter"));
  if (structured && !isObject(extractor.fields)) {
    edits.push(...drop(path, extractor, "extract"));
    edits.push(put(EXTRACTOR_ORDER, path, "fields", {}));
  }
  if (!structured) {
    edits.push(...drop(path, extractor, "fields"));
    if (extractor.value === "element") edits.push(...drop(path, extractor, "value"));
    if (method === "first") {
      for (const [i, alternative] of (extractor.first as unknown[]).entries()) {
        if (getAt(alternative, ["value"]) === "element") {
          edits.push({ op: "remove", path: [...path, "first", i, "value"] });
        }
      }
    }
  }
  // "Everything here" cannot be repeated in a page, and is not a single value.
  const markup = readsFrom(extractor, context, definition) === "markup";
  if (method === "context" && to !== "object" && markup) {
    edits.push(put(EXTRACTOR_ORDER, path, "css", ""));
  }
  return edits;
}

// ---- What to take from an element -----------------------------------------

export const TAKES: { value: string; label: string }[] = [
  { value: "value:text", label: "Text" },
  { value: "attr:href", label: "Link (href)" },
  { value: "attr:src", label: "Image (src)" },
  { value: "attr", label: "Attribute…" },
  { value: "value:html", label: "Inner HTML" },
  { value: "value:outerHtml", label: "Outer HTML" },
  { value: "value:ownText", label: "Own text only" },
  { value: "value:rawText", label: "Text as written" },
  { value: "value:table", label: "Table rows" },
  { value: "value:count", label: "Number of matches" },
  { value: "value:exists", label: "Whether it exists" },
  { value: "value:attrs", label: "All attributes" },
  { value: "value:tag", label: "Tag name" },
  { value: "value:element", label: "The element" },
];

export function takeOf(extractor: JsonObject): string {
  if (typeof extractor.attr === "string") {
    return extractor.attr === "href" || extractor.attr === "src"
      ? `attr:${extractor.attr}`
      : "attr";
  }
  return `value:${typeof extractor.value === "string" ? extractor.value : "text"}`;
}

export function setTake(path: Path, extractor: JsonObject, take: string): Edit[] {
  const [kind, name] = take.split(":");
  if (kind === "attr") {
    return [...drop(path, extractor, "value"), put(EXTRACTOR_ORDER, path, "attr", name ?? "")];
  }
  return [
    ...drop(path, extractor, "attr"),
    ...(name === "text"
      ? drop(path, extractor, "value")
      : [put(EXTRACTOR_ORDER, path, "value", name)]),
  ];
}

// ---- Changing how it is found ---------------------------------------------

function blankValue(method: Method): unknown {
  switch (method) {
    case "path":
      return "/";
    case "first":
      return [];
    case "follow":
      return { type: "html", url: { css: "a", attr: "href" } };
    default:
      return "";
  }
}

/** Keys that belong to one way of finding a value. */
const METHOD_KEYS = ["value", "attr", "resolveUrls", "namespaces", "then", "else"];

/** Keys that move into the first alternative when a fallback is added. */
const SELECTION_KEYS = ["from", ...KIND_KEYS, ...METHOD_KEYS];

const pick = (object: JsonObject, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(object).filter(([key]) => keys.includes(key)));

export function newExtractor(context: ContextKind): JsonObject {
  if (context === "markup") return { css: "" };
  return context === "text" ? { jsonata: "$" } : { path: "/" };
}

export function setMethod(
  path: Path,
  extractor: JsonObject,
  to: Method,
  context: ContextKind = "markup",
): Edit[] {
  const kinds = KIND_KEYS.filter((key) => Object.hasOwn(extractor, key));
  if (methodOf(extractor) === to) return [];
  if (to === "first") return addFallback(path, extractor, context);
  if (to === "context") return drop(path, extractor, ...kinds, ...METHOD_KEYS);
  const edits = drop(path, extractor, ...METHOD_KEYS);
  const alternative = Array.isArray(extractor.first)
    ? (extractor.first as unknown[]).find((item) => methodOf(item) === to)
    : undefined;
  const value = isObject(alternative) ? alternative[to] : blankValue(to);
  const [first, ...rest] = kinds;
  if (first) {
    edits.push(
      ...rest.map((key): Edit => ({ op: "remove", path: [...path, key] })),
      { op: "rename", path: [...path, first], to },
      { op: "set", path: [...path, to], value },
    );
  } else edits.push(put(EXTRACTOR_ORDER, path, to, value));
  // A page behind a link is read field by field.
  if (to === "follow" && extractor.fields === undefined && extractor.extract === undefined) {
    edits.push(put(EXTRACTOR_ORDER, path, "fields", {}));
  }
  return edits;
}

/** Adds an alternative to try when nothing matches, turning a plain extractor into a list. */
export function addFallback(path: Path, extractor: JsonObject, context: ContextKind): Edit[] {
  const blank = newExtractor(context);
  if (Array.isArray(extractor.first)) {
    return [{ op: "set", path: [...path, "first", extractor.first.length], value: blank }];
  }
  const selection = pick(extractor, SELECTION_KEYS);
  // The list as a whole is what gets repeated, so each alternative must match all.
  if (extractor.all === true) selection.all = true;
  return [
    ...drop(path, extractor, ...Object.keys(selection).filter((key) => key !== "all")),
    put(EXTRACTOR_ORDER, path, "first", [selection, blank]),
  ];
}

/** Removes an alternative; a single one left goes back to being the extractor itself. */
export function removeFallback(path: Path, extractor: JsonObject, index: number): Edit[] {
  const list = extractor.first as unknown[];
  const left = list.toSpliced(index, 1);
  const only = left[0];
  const mergeable =
    left.length === 1 &&
    isObject(only) &&
    Object.keys(only).every(
      (key) => !Object.hasOwn(extractor, key) || (key === "all" && only.all === extractor.all),
    ) &&
    // Post-processing would run in another order.
    Object.keys(only).every((key) => SELECTION_KEYS.includes(key) || key === "all");
  if (!mergeable) return [{ op: "remove", path: [...path, "first", index] }];
  return [
    { op: "remove", path: [...path, "first"] },
    ...Object.entries(only)
      .filter(([key]) => !(key === "value" && only.value === "element"))
      .map(([key, value]) => put(EXTRACTOR_ORDER, path, key, value)),
  ];
}

export const setExtractorKey = (path: Path, key: string, value: unknown): Edit =>
  put(EXTRACTOR_ORDER, path, key, value);

/** Sets a text setting, or removes it when the box is cleared. */
export function setOptionalText(
  path: Path,
  extractor: JsonObject,
  key: string,
  value: string,
): Edit[] {
  return value === "" ? drop(path, extractor, key) : [setExtractorKey(path, key, value)];
}

// ---- When nothing matches -------------------------------------------------

export type Missing = "null" | "default" | "omit" | "error";

export const missingOf = (extractor: JsonObject): Missing =>
  extractor.default !== undefined ? "default" : ((extractor.missing as Missing) ?? "null");

export function setMissing(path: Path, extractor: JsonObject, to: Missing): Edit[] {
  if (to === "default") {
    return [
      ...drop(path, extractor, "missing"),
      setExtractorKey(path, "default", extractor.default ?? ""),
    ];
  }
  return [
    ...drop(path, extractor, "default"),
    ...(to === "null" ? drop(path, extractor, "missing") : [setExtractorKey(path, "missing", to)]),
  ];
}

// ---- Clean-up steps -------------------------------------------------------

export interface StepField {
  /** Path inside the step, such as `["replace"]` or `["date", "unit"]`. */
  path: string[];
  label: string;
  placeholder?: string;
  /** Blank removes the key. */
  optional?: boolean;
  options?: { value: string; label: string }[];
  /** Kept as a number when it is one. */
  numeric?: boolean;
}

interface StepKind {
  label: string;
  /** What adding the step inserts. */
  value: unknown;
  /** Controls of steps with settings. */
  fields?: StepField[];
  group: "Text" | "Convert" | "List" | "More";
}

/** Clean-up steps with controls. The key is the step's name. */
export const STEPS: Record<string, StepKind> = {
  trim: { label: "Trim spaces", value: "trim", group: "Text" },
  collapseWhitespace: { label: "Collapse spaces", value: "collapseWhitespace", group: "Text" },
  stripTags: { label: "Remove HTML tags", value: "stripTags", group: "Text" },
  lowercase: { label: "Lower case", value: "lowercase", group: "Text" },
  uppercase: { label: "Upper case", value: "uppercase", group: "Text" },
  regex: {
    label: "Keep what matches",
    value: { regex: "" },
    group: "Text",
    fields: [
      { path: ["regex"], label: "Regular expression", placeholder: "(\\d+) reviews" },
      { path: ["group"], label: "Group", placeholder: "1", optional: true, numeric: true },
      { path: ["flags"], label: "Flags", placeholder: "i", optional: true },
    ],
  },
  replace: {
    label: "Find and replace",
    value: { replace: "", with: "" },
    group: "Text",
    fields: [
      { path: ["replace"], label: "Find (regular expression)", placeholder: "^By " },
      { path: ["with"], label: "Replace with", placeholder: "nothing", optional: true },
      { path: ["flags"], label: "Flags", placeholder: "gi", optional: true },
    ],
  },
  split: {
    label: "Split into a list",
    value: { split: "," },
    group: "Text",
    fields: [{ path: ["split"], label: "Split at", placeholder: "," }],
  },
  number: { label: "Number", value: "number", group: "Convert" },
  integer: { label: "Whole number", value: "integer", group: "Convert" },
  boolean: { label: "True / false", value: "boolean", group: "Convert" },
  date: { label: "Date", value: "date", group: "Convert" },
  url: { label: "Full URL", value: "url", group: "Convert" },
  string: { label: "Text", value: "string", group: "Convert" },
  json: { label: "Parse JSON", value: "json", group: "Convert" },
  first: { label: "First item", value: "first", group: "List" },
  last: { label: "Last item", value: "last", group: "List" },
  unique: { label: "Remove duplicates", value: "unique", group: "List" },
  compact: { label: "Remove empty items", value: "compact", group: "List" },
  flatten: { label: "Flatten nested lists", value: "flatten", group: "List" },
  reverse: { label: "Reverse", value: "reverse", group: "List" },
  length: { label: "Count / length", value: "length", group: "List" },
  join: {
    label: "Join into text",
    value: { join: ", " },
    group: "List",
    fields: [{ path: ["join"], label: "Join with", placeholder: ", " }],
  },
  jsonata: {
    label: "JSONata expression",
    value: { jsonata: "$" },
    group: "More",
    fields: [{ path: ["jsonata"], label: "Expression", placeholder: "$ * 100" }],
  },
};

/** Everything the "Add a step" menu offers: the steps, and variants with settings. */
export const STEP_MENU: { label: string; value: unknown; group: StepKind["group"] }[] = [
  ...Object.values(STEPS),
  { label: "Number with a decimal comma", value: { number: { decimal: "," } }, group: "Convert" },
  { label: "Date from a timestamp", value: { date: { unit: "s" } }, group: "Convert" },
];

/** The settings `number` and `date` can have. */
const DETAILED_STEPS: Record<string, StepField[]> = {
  number: [
    {
      path: ["number", "decimal"],
      label: "Decimal mark",
      options: [
        { value: ".", label: "Point (1,234.5)" },
        { value: ",", label: "Comma (1.234,5)" },
      ],
    },
  ],
  date: [
    {
      path: ["date", "unit"],
      label: "Timestamp in",
      optional: true,
      options: [
        { value: "s", label: "Seconds" },
        { value: "ms", label: "Milliseconds" },
      ],
    },
    {
      path: ["date", "picture"],
      label: "Date format",
      placeholder: "[D01]/[M01]/[Y0001]",
      optional: true,
    },
  ],
};

export interface Step {
  path: Path;
  value: unknown;
  /** Key into `STEPS`, or `null` for a step only code can show. */
  kind: string | null;
  fields: StepField[];
}

function readStep(value: unknown, path: Path): Step {
  const code: Step = { path, value, kind: null, fields: [] };
  if (typeof value === "string") {
    const known = STEPS[value];
    return known && known.value === value ? { ...code, kind: value } : code;
  }
  if (!isObject(value)) return code;
  const kind = Object.keys(value).find((key) => key in STEPS);
  if (!kind) return code;
  const fields = STEPS[kind]!.fields ?? DETAILED_STEPS[kind];
  if (!fields) return code;
  // Every setting must have a control: the step's keys, and those one level down.
  const leaves = Object.entries(value).flatMap(([key, inner]) =>
    isObject(inner) ? Object.keys(inner).map((k) => `${key}.${k}`) : [key],
  );
  const shown = fields.map((field) => field.path.join("."));
  const plain = fields.every((field) =>
    ["string", "number", "undefined"].includes(typeof getAt(value, field.path)),
  );
  return leaves.every((leaf) => shown.includes(leaf)) && plain ? { ...code, kind, fields } : code;
}

export function readSteps(extractor: JsonObject, path: Path): Step[] {
  const { transform } = extractor;
  const at = [...path, "transform"];
  if (Array.isArray(transform)) return transform.map((step, i) => readStep(step, [...at, i]));
  return transform === undefined ? [] : [readStep(transform, at)];
}

export function addStep(path: Path, extractor: JsonObject, value: unknown): Edit[] {
  const { transform } = extractor;
  if (transform === undefined) return [setExtractorKey(path, "transform", value)];
  return [
    Array.isArray(transform)
      ? { op: "set", path: [...path, "transform", transform.length], value }
      : { op: "set", path: [...path, "transform"], value: [transform, value] },
  ];
}

export function removeStep(path: Path, extractor: JsonObject, index: number): Edit[] {
  const { transform } = extractor;
  return [
    Array.isArray(transform) && transform.length > 1
      ? { op: "remove", path: [...path, "transform", index] }
      : { op: "remove", path: [...path, "transform"] },
  ];
}

// ---- Fields ---------------------------------------------------------------

/** Why a field name cannot be used, or `undefined`. */
export function fieldNameProblem(name: string, others: readonly string[]): string | undefined {
  if (name === "") return "A field needs a name.";
  if (others.includes(name)) return `There is already a field called “${name}”.`;
  return undefined;
}

export function addField(
  path: Path,
  extractor: JsonObject,
  context: ContextKind,
): { name: string; edits: Edit[] } {
  const fields = isObject(extractor.fields) ? extractor.fields : {};
  const name = uniqueName("field", Object.keys(fields));
  const edits = isObject(extractor.fields)
    ? [{ op: "set", path: [...path, "fields", name], value: newExtractor(context) } as const]
    : [setExtractorKey(path, "fields", { [name]: newExtractor(context) })];
  return { name, edits };
}

export function duplicateField(
  path: Path,
  fields: JsonObject,
  name: string,
): { name: string; edits: Edit[] } {
  const names = Object.keys(fields);
  const copy = uniqueName(name, names);
  const next = names[names.indexOf(name) + 1];
  return {
    name: copy,
    edits: [
      {
        op: "set",
        path: [...path, "fields", copy],
        value: structuredClone(fields[name]),
        ...(next === undefined ? {} : { before: [next] }),
      },
    ],
  };
}

/**
 * Keeps an id with each name across edits, so a list row stays the same
 * component (with its focus and open state) while its field is renamed or moved.
 */
export function reconcileIds(
  previous: readonly { name: string; id: number }[],
  names: readonly string[],
  nextId: () => number,
): { name: string; id: number }[] {
  const known = new Map(previous.map((row) => [row.name, row.id]));
  const gone = previous.filter((row) => !names.includes(row.name));
  const fresh = names.filter((name) => !known.has(name));
  const renamed = gone.length === 1 && fresh.length === 1 && previous.length === names.length;
  return names.map((name) => ({
    name,
    id: known.get(name) ?? (renamed ? gone[0]!.id : nextId()),
  }));
}

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

export type PaginationType = "none" | "next" | "increment" | "cursor";

export const PAGINATION_LABELS: Record<PaginationType, string> = {
  none: "One page only",
  next: "Follow a “next page” link",
  increment: "Count up a page number",
  cursor: "Use a cursor from each response",
};

const PAGINATION_PATH = ["source", "pagination"];
const PAGINATION_ORDER = [
  "type",
  "next",
  "variable",
  "start",
  "step",
  "cursor",
  "maxPages",
  "stopWhen",
  "stopWhenEmpty",
  "combine",
];

/** The kind of pagination; `null` when only code can show it. */
export function paginationOf(definition: JsonObject): PaginationType | null {
  const pagination = getAt(definition, PAGINATION_PATH);
  if (pagination === undefined) return "none";
  if (!isObject(pagination)) return null;
  const { type } = pagination;
  return type === "next" || type === "increment" || type === "cursor" ? type : null;
}

export function otherPaginationKeys(pagination: JsonObject): string[] {
  const modelled: Record<string, string[]> = {
    next: ["next"],
    increment: ["variable", "start", "step"],
    cursor: ["variable", "cursor"],
  };
  const own = modelled[String(pagination.type)] ?? [];
  return Object.keys(pagination).filter((key) => !["type", "maxPages", ...own].includes(key));
}

/** Adds a query parameter variable to a URL template: `{?page}`, or `{&page}` after a query. */
export function addQueryVariable(url: string, name: string): string {
  if (templateVariables(url).some((variable) => variable.name === name)) return url;
  // `?page=2` is already there: the variable replaces it.
  const literal = new RegExp(`([?&])${name}=[^&#{}]*`).exec(url);
  if (literal) {
    const before = url.slice(0, literal.index);
    const after = url.slice(literal.index + literal[0].length);
    return `${before}{${literal[1]}${name}}${after}`;
  }
  const hash = url.search(/(?<!\{)#|$/);
  const base = url.slice(0, hash);
  return `${base}{${base.includes("?") ? "&" : "?"}${name}}${url.slice(hash)}`;
}

/** Takes a variable out of a URL template, keeping the rest of the query well formed. */
export function removeVariable(url: string, name: string): string {
  let query = false;
  const next = url.replaceAll(EXPRESSION, (whole, operator: string, list: string) => {
    const specs = list.split(",");
    const left = specs.filter((spec) => spec.replace(/\*$|:\d+$/, "").trim() !== name);
    if (left.length === specs.length) return whole;
    if (left.length > 0) return `{${operator}${left.join(",")}}`;
    if (operator === "?") query = true;
    return "";
  });
  return query && !next.includes("?") ? next.replace("&", "?").replace("{&", "{?") : next;
}

/** The query parameter that looks like a page number, with its value. */
function pageParameter(url: string): { name: string; value: number } | undefined {
  const match = /[?&](page|p|pg|paged|pageNumber|offset|start|skip)=(\d+)/i.exec(url);
  return match ? { name: match[1]!, value: Number(match[2]) } : undefined;
}

export function setPaginationType(definition: JsonObject, to: PaginationType): Edit[] {
  const { source } = definition;
  const current = getAt(source, ["pagination"]);
  if (to === "none" && current === undefined) return [];
  if (!isObject(source)) return [];
  const { url } = source;
  let address = typeof url === "string" ? url : "";
  // The old page variable leaves the address with it, unless something else fills it.
  const old = getAt(current, ["variable"]);
  const unpaged = { ...definition, source: { ...source, pagination: null } };
  if (typeof old === "string" && variableOrigin(unpaged, old) === null) {
    address = removeVariable(address, old);
  }

  const edits: Edit[] = [];
  if (to === "none") edits.push({ op: "remove", path: PAGINATION_PATH });
  else {
    const markup = sourceContext(source.type) === "markup";
    const unclaimed = templateVariables(address).find(
      (variable) => variableOrigin(unpaged, variable.name) === null,
    )?.name;
    const parameter = pageParameter(address);
    const own: Record<Exclude<PaginationType, "none">, JsonObject> = {
      next: { next: markup ? { css: "a[rel=next]", attr: "href" } : { path: "/next" } },
      increment: {
        variable: unclaimed ?? parameter?.name ?? "page",
        ...(parameter?.value === 0 ? { start: 0 } : {}),
      },
      cursor: {
        variable: unclaimed ?? "cursor",
        cursor: markup ? { css: "", attr: "data-cursor" } : { path: "/next_cursor" },
      },
    };
    const specific = ["type", "next", "variable", "start", "step", "cursor"];
    const kept = isObject(current)
      ? Object.fromEntries(Object.entries(current).filter(([key]) => !specific.includes(key)))
      : { maxPages: 5 };
    edits.push(setSource(["source"], "pagination", { type: to, ...own[to], ...kept }));
    // GraphQL sends the variable in its query variables rather than the address.
    if (to !== "next" && address !== "" && source.type !== "graphql") {
      address = addQueryVariable(address, String(own[to].variable));
    }
  }
  if (typeof url === "string" && address !== url) {
    edits.push(setSource(["source"], "url", address));
  }
  return edits;
}

/** Sets a number, or removes it when the box is cleared. */
export function setPaginationNumber(
  definition: JsonObject,
  key: "start" | "step" | "maxPages",
  text: string,
): Edit[] {
  const pagination = getAt(definition, PAGINATION_PATH);
  if (!isObject(pagination)) return [];
  if (text.trim() === "") return drop(PAGINATION_PATH, pagination, key);
  const value = Number(text);
  return [put(PAGINATION_ORDER, PAGINATION_PATH, key, Number.isNaN(value) ? text : value)];
}

/** Renames the pagination variable, and the URL parameter it fills. */
export function setPaginationVariable(definition: JsonObject, to: string): Edit[] {
  const edits = [put(PAGINATION_ORDER, PAGINATION_PATH, "variable", to)];
  const from = getAt(definition, [...PAGINATION_PATH, "variable"]);
  const url = getAt(definition, ["source", "url"]);
  if (typeof from !== "string" || typeof url !== "string") return edits;
  if (getAt(definition, ["inputs", "properties", from]) !== undefined) return edits;
  if (templateVariables(url).some((variable) => variable.name === to)) return edits;
  const renamed = renameInTemplate(url, from, to, { parameters: true });
  return renamed === url ? edits : [...edits, setSource(["source"], "url", renamed)];
}

// ---------------------------------------------------------------------------
// Validation issues
// ---------------------------------------------------------------------------

export interface BuilderIssue {
  pointer: string;
  message: string;
}

export const toPointer = (path: Path): string =>
  path.map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/** Issues at a path, or anywhere under it with `deep`. */
export function issuesAt<T extends BuilderIssue>(
  issues: readonly T[],
  path: Path,
  { deep = false } = {},
): T[] {
  const pointer = toPointer(path);
  return issues.filter(
    (issue) => issue.pointer === pointer || (deep && issue.pointer.startsWith(`${pointer}/`)),
  );
}

// ---------------------------------------------------------------------------
// Results of the last run
// ---------------------------------------------------------------------------

/** Where a field's values are in the output: keys, and `null` for "each item". */
export type ResultPath = readonly (string | null)[];

/** Follows core's report paths: `items[].price`, with other names as `["a b"]`. */
export function reportPath(path: ResultPath): string {
  return path
    .map((key) =>
      key === null ? "[]" : /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`,
    )
    .join("")
    .replace(/^\./, "");
}

export interface FieldResult {
  found: number;
  total: number;
  defaulted: number;
  /** The first value found, when the output still has it at that place. */
  sample?: unknown;
}

function firstValue(data: unknown, path: ResultPath): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return data;
  if (key !== null) return isObject(data) ? firstValue(getAt(data, [key]), rest) : undefined;
  if (!Array.isArray(data)) return undefined;
  for (const item of data) {
    const value = firstValue(item, rest);
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

/** What a run found for a field; `undefined` when it was not evaluated. */
export function fieldResult(
  report: { data: unknown; fields: readonly FieldReport[] },
  path: ResultPath,
): FieldResult | undefined {
  const name = reportPath(path);
  const field = report.fields.find((f) => f.path === name);
  if (!field) return undefined;
  return {
    found: field.found,
    total: field.total,
    defaulted: field.defaulted,
    sample: firstValue(report.data, path),
  };
}

/**
 * Whether two versions of a definition extract the part at `path` the same
 * way: the same source, the same extractor, the same ones around it, and the
 * same shared parts they may refer to.
 */
export function sameExtraction(a: JsonObject, b: JsonObject, path: Path): boolean {
  const shared = ["source", "sources", "fragments"];
  if (!shared.every((key) => deepEqual(a[key], b[key]))) return false;
  if (!deepEqual(getAt(a, path), getAt(b, path))) return false;
  return path.every((key, depth) => {
    const around = path.slice(0, depth);
    if (depth === 0 || around.at(-1) === "fields") return true; // Siblings do not matter.
    const [outerA, outerB] = [getAt(a, around), getAt(b, around)];
    if (!isObject(outerA) || !isObject(outerB)) return true;
    return deepEqual({ ...outerA, [key]: null }, { ...outerB, [key]: null });
  });
}

/** A short preview of a value found. */
export function previewValue(value: unknown, max = 90): string {
  if (Array.isArray(value)) {
    const items = `${value.length} ${value.length === 1 ? "item" : "items"}`;
    const plain = value.every((item) => typeof item !== "object");
    return plain && value.length > 0 ? `${items}: ${previewValue(value.join(", "), max)}` : items;
  }
  if (isObject(value)) return `{ ${Object.keys(value).slice(0, 5).join(", ")} }`;
  const text = String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
