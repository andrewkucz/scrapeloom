/**
 * Recording a task: while the person does something once in the bridge's window, the
 * bridge captures the requests the page makes (with bodies) and the person's clicks and fills.
 * This module holds the capture's shape, its redaction, the detection of capability candidates
 * in it, and the value shapes the AI proposer sees.
 *
 * Redaction runs on the bridge before anything leaves it, and again on the server:
 * - credential and session headers are dropped (their names are kept);
 * - typed secrets and cookie values are scrubbed from URLs and bodies;
 * - JSON and form keys that look like secrets are masked.
 */
import {
  type CapabilityDefinition,
  type CapabilityEffect,
  CAPABILITY_VERSION,
  isGraphqlQuery,
} from "./capability.ts";
import { urlInDomains } from "./domains.ts";
import { isSensitiveHeader, scrubSecrets } from "./redact.ts";

export const MASK = "••••";

export type CapturedExchange = {
  method: string;
  /** With query values (secret-looking ones masked). */
  url: string;
  status: number | null;
  resourceType: string;
  contentType: string | null;
  /** Non-sensitive request headers with values. */
  requestHeaders: Record<string, string>;
  /** Sensitive request headers, by name only. */
  droppedHeaders: string[];
  requestBody: string | null;
  responseBody: string | null;
  /** The body was cut at the capture limit. */
  truncated: boolean;
  at: number;
};

export type CapturedTarget = {
  css: string;
  role: string | null;
  name: string | null;
  label: string | null;
  text: string | null;
};

export type CapturedAction = {
  kind: "click" | "fill" | "select" | "press" | "navigate";
  url: string;
  target: CapturedTarget | null;
  /** Fills and selects; masked for password and code fields. */
  value: string | null;
  key: string | null;
  at: number;
};

export type Capture = {
  exchanges: CapturedExchange[];
  actions: CapturedAction[];
};

export const EMPTY_CAPTURE: Capture = { exchanges: [], actions: [] };

/**
 * Words that mark a secret anywhere in a key, compared with separators removed and lowercased
 * (`newPassword`, `user[password]`, `mot_de_passe`, `api-key`). Over-matching (`author`) only
 * hides an example value; under-matching leaks one, so the list errs wide.
 */
const SECRET_WORDS =
  /pass(word|wd|code|phrase)|passwort|kennwort|contrase|motdepasse|senha|wachtwoord|haslo|secret|token|session|auth|csrf|xsrf|apikey|cookie|otp|signature|credential|onetime|verificationcode|securitycode|smscode|cvv|cvc|cardnumber|ccnumber/;

/** Short words that mark a secret only as a whole part of a key (`pw`, `login[pass]`, `pin`). */
const SECRET_PARTS = new Set([
  "pass",
  "passe",
  "pw",
  "pwd",
  "pin",
  "mfa",
  "2fa",
  "sid",
  "jwt",
  "ssn",
  "iban",
]);

/** The parts of a key: split at brackets, dots, dashes, underscores and camelCase. */
function keyParts(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** True for JSON, form or query keys whose values are (or may be) secrets. */
export function isSecretKey(key: string): boolean {
  let decoded = key;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    // Keep it as it is.
  }
  const compact = decoded.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SECRET_WORDS.test(compact)) return true;
  return keyParts(decoded).some((part) => SECRET_PARTS.has(part));
}

/** Masks values under secret-looking keys, at any depth. */
export function maskSecretValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSecretValues);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        isSecretKey(k) && v !== null && typeof v !== "object" ? MASK : maskSecretValues(v),
      ]),
    );
  }
  return value;
}

function maskQuery(url: string): string {
  try {
    const u = new URL(url);
    for (const k of new Set(u.searchParams.keys())) {
      if (isSecretKey(k)) u.searchParams.set(k, MASK);
    }
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}

/** `a=1&b=2`: a body that reads as form-encoded whatever its content type says. */
const FORM_LIKE = /^[^=&\s]+=[^&\s]*(&[^=&\s]+=[^&\s]*)*$/;

function maskMultipart(body: string, contentType: string): string {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) return body;
  return body
    .split(`--${boundary}`)
    .map((part) => {
      const name = /content-disposition:[^\r\n]*\bname="([^"]*)"/i.exec(part)?.[1];
      if (!name || !isSecretKey(name)) return part;
      const split = part.search(/\r?\n\r?\n/);
      if (split === -1) return part;
      const head = part.slice(0, split).replace(/^\r?\n/, "");
      return `\r\n${head}\r\n\r\n${MASK}\r\n`;
    })
    .join(`--${boundary}`);
}

/**
 * Masks a body: JSON by key, form-encoded by key (also without a form content type, when the
 * body reads as one), multipart form fields by name, anything else unchanged.
 */
export function maskBody(body: string | null, contentType: string | null): string | null {
  if (body === null) return null;
  const ct = (contentType ?? "").toLowerCase();
  const trimmed = body.trim();
  if (ct.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(maskSecretValues(JSON.parse(body)));
    } catch {
      // Not JSON after all.
    }
  }
  if (ct.includes("multipart/form-data")) return maskMultipart(body, contentType ?? "");
  if (ct.includes("x-www-form-urlencoded") || FORM_LIKE.test(trimmed)) {
    const params = new URLSearchParams(trimmed);
    for (const k of new Set(params.keys())) if (isSecretKey(k)) params.set(k, MASK);
    return params.toString();
  }
  return body;
}

/**
 * Redacts a capture: drops sensitive headers, scrubs `secrets` (typed secrets, cookie values)
 * everywhere, and masks secret-looking keys. Safe to run twice.
 */
export function redactCapture(capture: Capture, secrets: Iterable<string> = []): Capture {
  const list = [...secrets].filter((s) => s.length >= 6);
  const scrub = (s: string | null) => (s === null || !list.length ? s : scrubSecrets(s, list));
  return {
    exchanges: capture.exchanges.map((e) => {
      const requestHeaders: Record<string, string> = {};
      const dropped = new Set(e.droppedHeaders);
      for (const [name, value] of Object.entries(e.requestHeaders)) {
        if (isSensitiveHeader(name)) dropped.add(name.toLowerCase());
        else requestHeaders[name.toLowerCase()] = scrub(value)!;
      }
      return {
        ...e,
        url: scrub(maskQuery(e.url))!,
        requestHeaders,
        droppedHeaders: [...dropped],
        requestBody: scrub(maskBody(e.requestBody, requestHeaders["content-type"] ?? null)),
        responseBody: scrub(maskBody(e.responseBody, e.contentType)),
      };
    }),
    actions: capture.actions.map((a) => ({
      ...a,
      url: scrub(maskQuery(a.url))!,
      value: a.value === null ? null : scrub(a.value),
    })),
  };
}

// ---------- Shapes ----------

export type ShapeOptions = {
  /** Sample values per primitive (0 for shapes only). */
  samples?: number;
  /** Longest sample string. */
  maxSample?: number;
  maxDepth?: number;
  maxKeys?: number;
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * A compact description of a JSON value for the AI proposer: the structure with types, and (when
 * `samples` > 0) a few shortened sample values. Secret-looking keys never show a value.
 */
export function shapeOf(value: unknown, opts: ShapeOptions = {}, depth = 0, key = ""): unknown {
  const samples = opts.samples ?? 0;
  const maxSample = opts.maxSample ?? 24;
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) {
    if (!value.length) return [];
    if (depth >= (opts.maxDepth ?? 6)) return [`array(${value.length})`];
    const first = shapeOf(value[0], opts, depth + 1, key);
    return value.length > 1 ? [first, `…${value.length} items`] : [first];
  }
  if (typeof value === "object") {
    if (depth >= (opts.maxDepth ?? 6)) return "object";
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries.slice(0, opts.maxKeys ?? 40)) {
      out[k] = shapeOf(v, opts, depth + 1, k);
    }
    if (entries.length > (opts.maxKeys ?? 40)) out["…"] = `${entries.length} keys`;
    return out;
  }
  const type = typeof value;
  if (!samples || isSecretKey(key)) return type;
  const text = clip(String(value as string | number | boolean), maxSample);
  return `${type} (e.g. ${JSON.stringify(text)})`;
}

/**
 * A loose JSON Schema for a value seen in a response: types per property, and `required` for the
 * keys every sampled object had. Used for detected drafts, so a later change in shape shows up
 * as drift.
 */
export function inferSchema(value: unknown, depth = 0): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  if (Array.isArray(value)) {
    const objects = value
      .slice(0, 20)
      .filter((v) => v && typeof v === "object" && !Array.isArray(v));
    if (objects.length && objects.length === Math.min(value.length, 20) && depth < 4) {
      return { type: "array", items: inferObject(objects as Record<string, unknown>[], depth + 1) };
    }
    return value.length && depth < 4
      ? { type: "array", items: inferSchema(value[0], depth + 1) }
      : { type: "array" };
  }
  if (typeof value === "object") {
    return depth < 4
      ? inferObject([value as Record<string, unknown>], depth + 1)
      : { type: "object" };
  }
  if (typeof value === "number") return { type: "number" };
  if (typeof value === "boolean") return { type: "boolean" };
  return { type: "string" };
}

function inferObject(samples: Record<string, unknown>[], depth: number): Record<string, unknown> {
  const keys = new Set(samples.flatMap((s) => Object.keys(s)));
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const k of [...keys].slice(0, 60)) {
    const values = samples.map((s) => s[k]).filter((v) => v !== undefined);
    const nonNull = values.find((v) => v !== null);
    const types = new Set(
      values.map((v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v)),
    );
    // Mixed or null values: say nothing about the type.
    properties[k] = types.size === 1 && nonNull !== undefined ? inferSchema(nonNull, depth) : {};
    if (values.length === samples.length) required.push(k);
  }
  return { type: "object", properties, ...(required.length ? { required } : {}) };
}

// ---------- Detection ----------

export type CandidateKind = "json" | "graphql" | "form";

export type Candidate = {
  kind: CandidateKind;
  /** e.g. "GET /api/orders" or "GraphQL SearchItems". */
  label: string;
  /** Index into the capture's exchanges. */
  exchange: number;
  effect: CapabilityEffect;
  draft: CapabilityDefinition;
};

const ID_SEGMENT =
  /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{20,})$/i;
const NOISE =
  /analytics|telemetry|collect|track|beacon|metrics|log(s|ging)?$|sentry|datadog|hotjar|segment|pixel|heartbeat|ping$/i;
const KEPT_HEADERS =
  /^(accept|content-type|x-requested-with|x-[a-z-]*version|apollo-require-preflight|x-apollo-operation-name)$/i;

function parseJson(text: string | null): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const slug = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30) || "item";

function verbFor(method: string, isArray: boolean): string {
  if (method === "GET") return isArray ? "list" : "get";
  if (method === "DELETE") return "delete";
  if (method === "POST") return "create";
  return "update";
}

function effectFor(method: string, graphqlQuery: boolean): CapabilityEffect {
  if (method === "GET" || graphqlQuery) return "read";
  return method === "DELETE" ? "destructive" : "write";
}

/** A list-like array in a response: the body itself, or its only array of objects. */
function listIn(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") {
    const arrays = Object.values(body).filter(
      (v) => Array.isArray(v) && v.some((x) => x && typeof x === "object"),
    );
    if (arrays.length === 1) return arrays[0] as unknown[];
  }
  return null;
}

/** True when a value is, or holds, a masked or secret-keyed value. */
function holdsSecret(value: unknown, key = ""): boolean {
  if (key && isSecretKey(key)) return true;
  if (typeof value === "string") return value.includes(MASK);
  if (Array.isArray(value)) return value.some((v) => holdsSecret(v));
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(([k, v]) => holdsSecret(v, k));
  }
  return false;
}

/**
 * An input property for a recorded value, with the value as its default — except for secrets
 * (a secret-looking key, or a masked value anywhere inside), which get the type only.
 */
function propertyFor(value: unknown, key: string): Record<string, unknown> {
  const secret = holdsSecret(value, key);
  if (typeof value === "number")
    return secret ? { type: "number" } : { type: "number", default: value };
  if (typeof value === "boolean")
    return secret ? { type: "boolean" } : { type: "boolean", default: value };
  if (typeof value === "string")
    return secret ? { type: "string" } : { type: "string", default: value };
  if (value === null) return {};
  return secret ? inferSchema(value) : { ...inferSchema(value), default: value };
}

function uniqueKey(base: string, taken: Set<string>): string {
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}${i}`;
  taken.add(key);
  return key;
}

/**
 * Finds what a recorded task could become: same-site JSON endpoints, GraphQL operations and
 * form posts, each with a draft `http` capability built from what was recorded. Recorded values
 * become input defaults, so a draft re-runs the recorded request as it was.
 */
export function detectCandidates(capture: Capture, siteDomains: readonly string[]): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const keys = new Set<string>();
  capture.exchanges.forEach((e, index) => {
    if (e.status === null || e.status < 200 || e.status >= 300) return;
    if (!urlInDomains(e.url, siteDomains)) return;
    let u: URL;
    try {
      u = new URL(e.url);
    } catch {
      return;
    }
    if (NOISE.test(u.pathname)) return;
    const method = e.method.toUpperCase();
    const ct = (e.contentType ?? "").toLowerCase();
    const reqType = (e.requestHeaders["content-type"] ?? "").toLowerCase();
    const isXhr = e.resourceType === "fetch" || e.resourceType === "xhr";
    const reqJson = parseJson(e.requestBody);
    const gql =
      method === "POST" && reqJson && typeof reqJson === "object" && !Array.isArray(reqJson)
        ? (reqJson as { query?: unknown; operationName?: unknown; variables?: unknown })
        : null;
    const isGraphql = !!gql && typeof gql.query === "string";
    const isForm =
      method === "POST" &&
      e.resourceType === "document" &&
      reqType.includes("x-www-form-urlencoded");
    const body = parseJson(e.responseBody);
    const isJson = isXhr && (ct.includes("json") || body !== undefined) && body !== undefined;
    if (!isGraphql && !isForm && !isJson) return;

    // Path segments that look like ids become inputs.
    const pathParams: string[] = [];
    const segments = u.pathname.split("/").map((seg) => {
      if (!seg || !ID_SEGMENT.test(seg)) return seg;
      const name = pathParams.length ? `id${pathParams.length + 1}` : "id";
      pathParams.push(name);
      return `{{input.${name}}}`;
    });
    const pathTemplate = segments.join("/");
    const opName = isGraphql && typeof gql!.operationName === "string" ? gql!.operationName : null;
    const signature = isGraphql
      ? `gql:${u.pathname}:${opName ?? (gql!.query as string).slice(0, 80)}`
      : `${method} ${u.origin}${pathTemplate}`;
    if (seen.has(signature)) return;
    seen.add(signature);

    const properties: Record<string, Record<string, unknown>> = {};
    const required: string[] = [];
    pathSegmentsValues(u.pathname).forEach((v, i) => {
      properties[pathParams[i]!] = { type: "string", default: v };
      required.push(pathParams[i]!);
    });
    const query: Record<string, string> = {};
    for (const [k, v] of u.searchParams) {
      const name = slug(k).replace(/^(\d)/, "q$1");
      properties[name] = propertyFor(v, k);
      query[k] = `{{input.${name}}}`;
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(e.requestHeaders)) {
      if (KEPT_HEADERS.test(name)) headers[name] = value;
    }
    let requestBody: string | undefined;
    let bodyType: "json" | "form" | undefined;
    if (isGraphql) {
      const vars =
        gql!.variables && typeof gql!.variables === "object" && !Array.isArray(gql!.variables)
          ? (gql!.variables as Record<string, unknown>)
          : {};
      for (const [k, v] of Object.entries(vars)) properties[k] = propertyFor(v, k);
      requestBody = `{"query": ${JSON.stringify(gql!.query)}${opName ? `, "operationName": ${JSON.stringify(opName)}` : ""}, "variables": $sift(input, function($v, $k) { $k in ${JSON.stringify(Object.keys(vars))} })}`;
      bodyType = "json";
    } else if (method !== "GET" && e.requestBody) {
      const fields: Record<string, unknown> =
        isForm || reqType.includes("x-www-form-urlencoded")
          ? Object.fromEntries(new URLSearchParams(e.requestBody))
          : reqJson && typeof reqJson === "object" && !Array.isArray(reqJson)
            ? (reqJson as Record<string, unknown>)
            : {};
      const names = Object.keys(fields).filter((k) => !properties[k]);
      for (const k of names) properties[k] = propertyFor(fields[k], k);
      bodyType = isForm || reqType.includes("x-www-form-urlencoded") ? "form" : "json";
      requestBody = `$sift(input, function($v, $k) { $k in ${JSON.stringify(names)} })`;
    }

    const list = listIn(body);
    const effect = effectFor(method, isGraphql && isGraphqlQuery(e.requestBody));
    const resource = slug(
      opName ??
        u.pathname
          .split("/")
          .reverse()
          .find((s) => s && !ID_SEGMENT.test(s) && !/^v\d+$/.test(s) && s !== "api") ??
        u.hostname.split(".")[0]!,
    );
    const key = uniqueKey(
      isGraphql ? `gql.${resource}` : `${resource}.${verbFor(method, !!list)}`,
      keys,
    );
    const label = isGraphql ? `GraphQL ${opName ?? "operation"}` : `${method} ${u.pathname}`;
    const notes = e.droppedHeaders
      .filter((h) => /csrf|xsrf/.test(h))
      .map((h) => `The recorded request sent ${h}; if the site refuses it, add a prelude for it.`);
    const output = isForm ? { status: "status" } : null;
    const draft: CapabilityDefinition = {
      version: CAPABILITY_VERSION,
      key,
      name: isGraphql ? `${opName ?? "GraphQL"} (GraphQL)` : `${method} ${u.pathname}`,
      description: `Detected from a recorded ${label}.`,
      effect,
      input: { type: "object", properties, ...(required.length ? { required } : {}) },
      output: output
        ? { type: "object", properties: { status: { type: "number" } } }
        : inferSchema(body),
      execution: {
        kind: "http",
        request: {
          method: method as "GET",
          url: `${u.origin}${pathTemplate}`,
          ...(Object.keys(query).length ? { query } : {}),
          ...(Object.keys(headers).length ? { headers } : {}),
          ...(requestBody ? { body: requestBody } : {}),
          ...(bodyType ? { bodyType } : {}),
        },
        response: output ? { output: '{ "status": status }' } : {},
      },
      ...(notes.length ? { notes: notes.join(" ") } : {}),
    };
    out.push({
      kind: isGraphql ? "graphql" : isForm ? "form" : "json",
      label,
      exchange: index,
      effect,
      draft,
    });
  });
  // Reads first (what most tasks are after), then the rest; the latest of each kind first.
  return out
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (a.c.effect === "read" ? 0 : 1) - (b.c.effect === "read" ? 0 : 1) || b.i - a.i)
    .map(({ c }) => c)
    .slice(0, 8);
}

function pathSegmentsValues(pathname: string): string[] {
  return pathname.split("/").filter((seg) => seg && ID_SEGMENT.test(seg));
}

/** A JSON request body that really is a GraphQL request (`query` holds an operation). */
function graphqlRequest(
  req: unknown,
): { query: string; operationName?: unknown; variables?: unknown } | null {
  if (!req || typeof req !== "object" || Array.isArray(req)) return null;
  const query = (req as { query?: unknown }).query;
  if (typeof query !== "string") return null;
  const code = query.replace(/^\s*(#[^\n]*\n\s*)*/, "");
  return /^(query|mutation|subscription|fragment)\b|^\{/.test(code)
    ? (req as { query: string })
    : null;
}

/** A GraphQL document with every string literal replaced by `"…"`. */
function hideGraphqlStrings(query: string): string {
  return query.replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"/g, '"…"');
}

/** One recorded exchange as the AI proposer sees it: no header values, bodies as shapes. */
export function exchangeForModel(
  e: CapturedExchange,
  opts: ShapeOptions = { samples: 2 },
): Record<string, unknown> {
  let url = e.url;
  try {
    const u = new URL(e.url);
    const shown = new URL(u.origin + u.pathname);
    for (const [k, v] of u.searchParams) {
      shown.searchParams.append(
        k,
        isSecretKey(k) || !opts.samples ? "…" : clip(v, opts.maxSample ?? 24),
      );
    }
    url = shown.toString();
  } catch {
    // Keep it.
  }
  const req = parseJson(e.requestBody);
  const res = parseJson(e.responseBody);
  const gql = graphqlRequest(req);
  return {
    method: e.method,
    url,
    status: e.status,
    type: e.resourceType,
    contentType: e.contentType,
    headers: Object.keys(e.requestHeaders),
    droppedHeaders: e.droppedHeaders,
    // A GraphQL query is code the site wrote: shown, with its string literals hidden (they may
    // be the owner's data). Everything else in the request is a shape.
    request:
      req !== undefined
        ? gql
          ? {
              query: hideGraphqlStrings(gql.query),
              ...(typeof gql.operationName === "string"
                ? { operationName: gql.operationName }
                : {}),
              variables: shapeOf(gql.variables, opts),
              ...Object.fromEntries(
                Object.entries(gql)
                  .filter(([k]) => !["query", "operationName", "variables"].includes(k))
                  .map(([k, v]) => [k, shapeOf(v, { ...opts, samples: 0 })]),
              ),
            }
          : shapeOf(req, opts)
        : e.requestBody
          ? `${e.requestBody.length} bytes`
          : null,
    response:
      res !== undefined
        ? shapeOf(res, opts)
        : e.responseBody
          ? `${e.contentType ?? "text"} (${e.responseBody.length} bytes)`
          : null,
  };
}
