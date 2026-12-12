import type { CheerioAPI } from "cheerio/slim";
import type { Element } from "domhandler";
import { decodeAstroProps } from "../formats/astro.ts";
import { decodeDevalue } from "../formats/devalue.ts";
import { toPlainData } from "../formats/plain.ts";
import { parseTextXScriptTurboStreamBody } from "../formats/turbo-stream.ts";
import type { EmbeddedKind } from "../types/definition.ts";
import { setOwn } from "../formats/safe.ts";
import { findCallArguments, findScriptAssignments } from "./js-literal.ts";
import { collectLivewire } from "./livewire.ts";
import { parseJsonValue } from "./json-repair.ts";

/** A structured-data payload found in a page. */
export interface EmbeddedCandidate {
  kind: EmbeddedKind;
  /** Element id, variable name, component name, or `data-url`, when available. */
  name?: string;
  value: unknown;
}

/** A payload that looked like data but could not be decoded. */
export interface SkippedCandidate {
  kind: EmbeddedKind;
  name?: string;
  reason: string;
}

export interface DiscoveryResult {
  candidates: EmbeddedCandidate[];
  skipped: SkippedCandidate[];
}

export interface DiscoveryOptions {
  /** Kinds to discover; all when omitted. */
  kinds?: readonly EmbeddedKind[];
  /** Restrict inspected elements to those matching this CSS selector. */
  selector?: string;
  /** Attribute to read JSON from (`attribute` kind). */
  attribute?: string;
  /** Assignment targets to read (`assignment` kind). */
  variables?: readonly string[];
}

export const ALL_EMBEDDED_KINDS: readonly EmbeddedKind[] = [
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
];

const JSON_SCRIPT_TYPE = /^(?:application\/(?:[\w.+-]+\+)?json|text\/json)$/;
const JS_SCRIPT_TYPE =
  /^(?:|module|text\/javascript|application\/javascript|application\/ecmascript|text\/ecmascript|application\/x-javascript)$/;

/** Assignment targets with a dedicated kind. */
const NAMED_ASSIGNMENTS: Record<string, EmbeddedKind> = {
  __remixContext: "remix",
  __reactRouterContext: "react-router",
  __APOLLO_STATE__: "apollo",
  __NUXT__: "nuxt",
  __NEXT_DATA__: "next-data",
};

/** Heuristic for automatic discovery of state assignments. */
const STATE_NAME =
  /^(?:__[A-Za-z0-9_$]+|[A-Za-z0-9_$]*(?:INITIAL|PRELOADED|SERVER|APP|PAGE|BOOTSTRAP)_?(?:STATE|DATA|PROPS|CONFIG)[A-Za-z0-9_$]*)$/i;

/** Assignment targets never considered state. */
const IGNORED_NAMES = new Set([
  "__next_f",
  "__webpack_require__",
  "__webpack_public_path__",
  "__NEXT_P",
]);

const REACT_ROUTER_ENQUEUE = "window.__reactRouterContext.streamController.enqueue";

/**
 * Discovers embedded structured data in a parsed HTML document, in document
 * order. Never evaluates scripts.
 */
export function discoverEmbedded($: CheerioAPI, options: DiscoveryOptions = {}): DiscoveryResult {
  // `attribute` / `variable` imply their kind when no kinds are given explicitly.
  const implied = options.attribute || options.variables?.length;
  const kinds = new Set<EmbeddedKind>(options.kinds ?? (implied ? [] : ALL_EMBEDDED_KINDS));
  if (options.attribute) kinds.add("attribute");
  if (options.variables?.length) kinds.add("assignment");

  const result: DiscoveryResult = { candidates: [], skipped: [] };
  const inScope = scopeFilter($, options.selector);
  const reactRouterStream: string[] = [];
  let reactRouterIndex = -1;

  $("script").each((_, element) => {
    if (!inScope(element)) return;
    const $el = $(element);
    const type = ($el.attr("type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
    const id = $el.attr("id");
    const content = $el.text();
    if (!content.trim()) return;

    if (id === "__NEXT_DATA__") {
      if (kinds.has("next-data")) pushJson(result, "next-data", id, content);
      return;
    }

    if (id === "__NUXT_DATA__" || $el.attr("data-nuxt-data") !== undefined) {
      if (!kinds.has("nuxt")) return;
      try {
        result.candidates.push({
          kind: "nuxt",
          name: id ?? $el.attr("data-nuxt-data"),
          value: toPlainData(decodeDevalue(parseJsonValue(content))),
        });
      } catch (error) {
        result.skipped.push({ kind: "nuxt", name: id, reason: reason(error) });
      }
      return;
    }

    if (type === "qwik/json") {
      if (kinds.has("qwik")) pushJson(result, "qwik", id ?? "qwik/json", content);
      return;
    }

    // Framework-specific JSON scripts; when their kind is not requested they
    // are still reported as plain `json`.
    if (JSON_SCRIPT_TYPE.test(type)) {
      if (kinds.has("angular") && isAngularState(id, content)) {
        // Only the legacy `<app>-state` format escapes quotes as `&q;`; ng-state is plain JSON.
        pushJson(
          result,
          "angular",
          id,
          id === "ng-state" ? content : unescapeAngularState(content),
        );
        return;
      }
      if (kinds.has("sveltekit") && $el.attr("data-sveltekit-fetched") !== undefined) {
        pushSvelteKitFetched(result, $el.attr("data-url"), content);
        return;
      }
      if (
        kinds.has("shopify") &&
        (/^ProductJson/i.test(id ?? "") || $el.attr("data-product-json") !== undefined)
      ) {
        pushJson(result, "shopify", id ?? "data-product-json", content);
        return;
      }
    }

    if (type === "application/ld+json") {
      if (!kinds.has("json-ld")) return;
      try {
        for (const node of flattenJsonLd(parseJsonValue(content))) {
          result.candidates.push({ kind: "json-ld", ...(id ? { name: id } : {}), value: node });
        }
      } catch (error) {
        result.skipped.push({ kind: "json-ld", name: id, reason: reason(error) });
      }
      return;
    }

    if (JSON_SCRIPT_TYPE.test(type)) {
      const kind: EmbeddedKind = $el.attr("data-page") !== undefined ? "inertia" : "json";
      if (kinds.has(kind)) {
        pushJson(result, kind, id ?? $el.attr("data-url") ?? $el.attr("data-target"), content);
      }
      return;
    }

    if (!JS_SCRIPT_TYPE.test(type) || $el.attr("src") !== undefined) return;

    if (kinds.has("react-router") && content.includes("streamController.enqueue")) {
      for (const args of findCallArguments(content, REACT_ROUTER_ENQUEUE)) {
        if (typeof args[0] === "string") reactRouterStream.push(args[0]);
      }
    }

    if (
      kinds.has("sveltekit") &&
      (content.includes("__sveltekit") || $el.attr("data-sveltekit-hydrate") !== undefined)
    )
      collectSvelteKit(content, result);
    if (kinds.has("gatsby") && content.includes("pagePath")) collectGatsby(content, result);
    if (kinds.has("shopify") && content.includes("ShopifyAnalytics"))
      collectShopify(content, result);

    const before = result.candidates.length;
    collectAssignments(content, kinds, options.variables, result);
    if (reactRouterIndex === -1) {
      reactRouterIndex = result.candidates.findIndex(
        (candidate, index) => index >= before && candidate.kind === "react-router",
      );
    }
  });

  if (reactRouterStream.length > 0)
    mergeReactRouterStream(result, reactRouterStream, reactRouterIndex);

  if (kinds.has("inertia")) {
    $("[data-page]").each((_, element) => {
      if (element.tagName === "script" || !inScope(element)) return;
      pushJson(result, "inertia", $(element).attr("id"), $(element).attr("data-page") ?? "");
    });
  }

  if (kinds.has("livewire")) collectLivewire($, inScope, result);

  if (kinds.has("astro")) {
    $("astro-island[props]").each((_, element) => {
      if (!inScope(element)) return;
      const $el = $(element);
      const name = astroComponentName($el.attr("opts"), $el.attr("component-url"));
      try {
        const props = decodeAstroProps(JSON.parse($el.attr("props") ?? "{}"));
        result.candidates.push({ kind: "astro", ...(name ? { name } : {}), value: props });
      } catch (error) {
        result.skipped.push({ kind: "astro", name, reason: reason(error) });
      }
    });
  }

  if (kinds.has("attribute") && options.attribute) {
    const attribute = options.attribute;
    const selector = options.selector ?? `[${cssEscapeAttribute(attribute)}]`;
    $(selector).each((_, element) => {
      const raw = $(element).attr(attribute);
      if (raw === undefined || !raw.trim()) return;
      pushJson(result, "attribute", $(element).attr("id") ?? attribute, raw);
    });
  }

  return result;
}

/** Discovers assignments in a standalone JavaScript body (e.g. a `.js` response). */
export function discoverEmbeddedInScript(
  script: string,
  options: DiscoveryOptions = {},
): DiscoveryResult {
  // As in discoverEmbedded: `variable` implies the assignment kind when no kinds are given.
  const implied = Boolean(options.variables?.length);
  const kinds = new Set<EmbeddedKind>(options.kinds ?? (implied ? [] : ALL_EMBEDDED_KINDS));
  if (implied) kinds.add("assignment");
  const result: DiscoveryResult = { candidates: [], skipped: [] };
  collectAssignments(script, kinds, options.variables, result);
  return result;
}

function collectAssignments(
  script: string,
  kinds: ReadonlySet<EmbeddedKind>,
  variables: readonly string[] | undefined,
  result: DiscoveryResult,
): void {
  const wanted = variables?.map(canonicalName);
  const auto = kinds.has("assignment") && !wanted?.length;

  // Cheap pre-filter before parsing the script.
  const hints = [
    ...Object.keys(NAMED_ASSIGNMENTS).filter((name) => kinds.has(NAMED_ASSIGNMENTS[name]!)),
    ...(wanted?.map((name) => name.split(".").at(-1)!) ?? []),
  ];
  if (!auto && !hints.some((hint) => script.includes(hint))) return;
  if (auto && !/[=]/.test(script)) return;

  const accept = (name: string): boolean => {
    if (wanted?.length) return wanted.includes(name) || name in NAMED_ASSIGNMENTS;
    if (IGNORED_NAMES.has(name.split(".")[0]!)) return false;
    if (name in NAMED_ASSIGNMENTS) return true;
    return auto && !name.includes(".") && STATE_NAME.test(name);
  };

  for (const assignment of findScriptAssignments(script, accept)) {
    const named = NAMED_ASSIGNMENTS[assignment.name];
    const explicit = wanted?.includes(assignment.name) ?? false;
    const kind: EmbeddedKind = explicit ? "assignment" : (named ?? "assignment");
    if (!kinds.has(kind)) continue;
    const value = toPlainData(assignment.value);
    // Automatic discovery only reports structured values.
    if (!explicit && (value === null || typeof value !== "object")) continue;
    result.candidates.push({ kind, name: assignment.name, value });
  }
}

/**
 * SvelteKit inlines server `load` data in its start script: SvelteKit 2 and
 * late 1.x declare `const data = [...]` (one entry per layout/page node) and
 * pass it to `kit.start(app, element, {...})`; early 1.x module scripts call
 * `start({ hydrate: { node_ids, data } })`. Each node entry is
 * `{ type: "data", data, uses }` or `null`.
 *
 * The candidate is `{ nodes, data }`: `nodes` lists each node's data (or
 * `null`) in layout → page order, and `data` merges them, page data last.
 */
function collectSvelteKit(script: string, result: DiscoveryResult): void {
  let nodes: unknown;
  for (const assignment of findScriptAssignments(script, (name) => name === "data")) {
    if (Array.isArray(assignment.value)) nodes = assignment.value;
  }
  if (nodes === undefined) {
    for (const args of findCallArguments(script, "kit.start")) {
      const options = args[2] as { data?: unknown } | undefined;
      if (Array.isArray(options?.data)) nodes = options.data;
    }
  }
  if (nodes === undefined) {
    // Early SvelteKit 1: `start({ hydrate: { node_ids, data }, ... })` in a module script.
    for (const args of findCallArguments(script, "start")) {
      const options = args[0] as { hydrate?: { data?: unknown } } | undefined;
      if (Array.isArray(options?.hydrate?.data)) nodes = options.hydrate.data;
    }
  }
  if (!Array.isArray(nodes)) return;
  const nodeData = nodes.map((node) =>
    node && typeof node === "object" && "data" in node
      ? toPlainData((node as { data: unknown }).data)
      : null,
  );
  const merged: Record<string, unknown> = {};
  for (const data of nodeData) {
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [key, value] of Object.entries(data)) setOwn(merged, key, value);
    }
  }
  result.candidates.push({
    kind: "sveltekit",
    name: "kit.start",
    value: { nodes: nodeData, data: merged },
  });
}

/** `<script type="application/json" data-sveltekit-fetched data-url="...">` holds a serialized fetch response. */
function pushSvelteKitFetched(
  result: DiscoveryResult,
  url: string | undefined,
  content: string,
): void {
  try {
    const response = parseJsonValue(content) as { status?: unknown; body?: unknown };
    let body = response?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        // Not JSON: keep the text.
      }
    }
    result.candidates.push({
      kind: "sveltekit",
      ...(url ? { name: url } : {}),
      value: { url: url ?? null, status: response?.status ?? null, body },
    });
  } catch (error) {
    result.skipped.push({
      kind: "sveltekit",
      ...(url ? { name: url } : {}),
      reason: reason(error),
    });
  }
}

/**
 * Gatsby renders page data to `/page-data/<path>/page-data.json` and sets
 * `window.pagePath` in the page. The candidate points at that file so a
 * `follow` can fetch it: `{ pagePath, pageDataUrl, compilationHash }`.
 */
function collectGatsby(script: string, result: DiscoveryResult): void {
  let pagePath: string | undefined;
  let compilationHash: string | undefined;
  for (const assignment of findScriptAssignments(
    script,
    (name) => name === "pagePath" || name === "___webpackCompilationHash",
  )) {
    if (typeof assignment.value !== "string") continue;
    if (assignment.name === "pagePath") pagePath = assignment.value;
    else compilationHash = assignment.value;
  }
  if (pagePath === undefined) return;
  const trimmed = pagePath.split(/[?#]/, 1)[0]!.replace(/^\/+|\/+$/g, "");
  result.candidates.push({
    kind: "gatsby",
    name: "pagePath",
    value: {
      pagePath,
      pageDataUrl: `/page-data/${trimmed || "index"}/page-data.json`,
      compilationHash: compilationHash ?? null,
    },
  });
}

/**
 * Shopify themes assign storefront analytics data: `var meta = {...}`
 * (copied into `ShopifyAnalytics.meta`) plus `ShopifyAnalytics.meta.currency = "USD"`.
 */
function collectShopify(script: string, result: DiscoveryResult): void {
  let meta: Record<string, unknown> | undefined;
  const extra: Record<string, unknown> = {};
  for (const assignment of findScriptAssignments(
    script,
    (name) => name === "meta" || name.startsWith("ShopifyAnalytics.meta"),
  )) {
    const value = toPlainData(assignment.value);
    if (assignment.name === "meta" || assignment.name === "ShopifyAnalytics.meta") {
      if (value && typeof value === "object" && !Array.isArray(value)) meta = { ...meta, ...value };
    } else {
      const key = assignment.name.slice("ShopifyAnalytics.meta.".length);
      if (key && !key.includes(".")) setOwn(extra, key, value);
    }
  }
  if (meta || Object.keys(extra).length > 0) {
    result.candidates.push({
      kind: "shopify",
      name: "ShopifyAnalytics.meta",
      value: { ...meta, ...extra },
    });
  }
}

/** Angular TransferState: `ng-state` (v16+), or legacy `<appId>-state` with `&q;` escapes. */
function isAngularState(id: string | undefined, content: string): boolean {
  if (id === "ng-state") return true;
  return id !== undefined && id.endsWith("-state") && /&(?:q|a|s|l|g);/.test(content);
}

function unescapeAngularState(content: string): string {
  if (!/&(?:q|a|s|l|g);/.test(content)) return content;
  const map: Record<string, string> = { q: '"', a: "&", s: "'", l: "<", g: ">" };
  return content.replace(/&([qasgl]);/g, (_, code: string) => map[code]!);
}

function mergeReactRouterStream(result: DiscoveryResult, chunks: string[], index: number): void {
  let decoded: unknown;
  try {
    decoded = toPlainData(parseTextXScriptTurboStreamBody(chunks.join("")));
  } catch (error) {
    result.skipped.push({ kind: "react-router", name: "streamController", reason: reason(error) });
    return;
  }
  const existing = index >= 0 ? result.candidates[index] : undefined;
  if (
    existing &&
    existing.value &&
    typeof existing.value === "object" &&
    decoded &&
    typeof decoded === "object"
  ) {
    existing.value = { ...(existing.value as object), ...(decoded as object) };
  } else {
    result.candidates.push({ kind: "react-router", name: "__reactRouterContext", value: decoded });
  }
}

function pushJson(
  result: DiscoveryResult,
  kind: EmbeddedKind,
  name: string | undefined,
  text: string,
): void {
  try {
    const value = parseJsonValue(text);
    result.candidates.push(name ? { kind, name, value } : { kind, value });
  } catch (error) {
    result.skipped.push(
      name ? { kind, name, reason: reason(error) } : { kind, reason: reason(error) },
    );
  }
}

/**
 * Flattens JSON-LD into individual nodes: top-level arrays are split and
 * `@graph` members are lifted, inheriting the enclosing `@context`.
 */
export function flattenJsonLd(value: unknown): unknown[] {
  const nodes: unknown[] = [];
  const visit = (node: unknown, context: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, context);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const ownContext = record["@context"] ?? context;
    if (Array.isArray(record["@graph"])) {
      const { "@graph": graph, ...rest } = record;
      const hasOtherProperties = Object.keys(rest).some((key) => key !== "@context");
      if (hasOtherProperties) nodes.push(rest);
      for (const item of graph as unknown[]) {
        if (
          item &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          ownContext !== undefined &&
          !("@context" in item)
        ) {
          nodes.push({ "@context": ownContext, ...item });
        } else {
          visit(item, ownContext);
        }
      }
      return;
    }
    nodes.push(record);
  };
  visit(value, undefined);
  return nodes;
}

/** Canonicalizes `window.X` / `self.X` / `globalThis.X` / `window["X"]` to `X`. */
export function canonicalName(name: string): string {
  const normalized = name.replace(/\[\s*["']([^"']+)["']\s*\]/g, ".$1").replace(/^\.+/, "");
  const [head, ...rest] = normalized.split(".");
  return ["window", "self", "globalThis", "global"].includes(head!) && rest.length > 0
    ? rest.join(".")
    : normalized;
}

function scopeFilter($: CheerioAPI, selector: string | undefined): (element: Element) => boolean {
  if (!selector) return () => true;
  const allowed = new Set($(selector).toArray());
  return (element) => allowed.has(element);
}

function astroComponentName(opts: string | undefined, url: string | undefined): string | undefined {
  if (opts) {
    try {
      const parsed = JSON.parse(opts) as { name?: unknown };
      if (typeof parsed.name === "string") return parsed.name;
    } catch {
      // ignore
    }
  }
  return url?.split("/").at(-1)?.split(".")[0];
}

function cssEscapeAttribute(name: string): string {
  return name.replace(/([^\w-])/g, "\\$1");
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
