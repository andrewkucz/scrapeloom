import {
  embeddedCandidates,
  jsonLdNodes,
  jsonScripts,
  microformats,
  pageMetadata,
  rdfaItems,
  readableArticle,
  rscPayload,
  type SourceDocument,
} from "../engine/document.ts";
import {
  loadDocument,
  sourceVariables,
  webcalToHttps,
  withSourcePages,
} from "../engine/sources.ts";
import { addDiagnostic } from "../engine/state.ts";
import { setOwn } from "../formats/safe.ts";
import { discoverEmbedded } from "../embedded/discover.ts";
import { ScraperDefinitionError, ScraperExtractionError } from "../errors/index.ts";
import { expandUriTemplate } from "../templates/uri-template.ts";
import type {
  DataReference,
  EmbeddedKind,
  Extractor,
  FollowExtractor,
  SourceDefinition,
} from "../types/definition.ts";
import { HtmlNode, isMissing, isTruthy, materialize, OMIT } from "./context.ts";
import { selectCss } from "./css.ts";
import { getByPointer } from "./json-pointer.ts";
import { evaluateJsonata } from "./jsonata.ts";
import { recordField } from "../engine/report.ts";
import { childPath, type FieldProbe, MAX_REF_DEPTH, type Scope } from "./scope.ts";
import { selectCandidates, selectRsc } from "./select.ts";
import { applyTransforms } from "./transforms.ts";
import { selectXPath } from "./xpath.ts";
import { isHttpUrl, linkTarget, resolveUrl } from "./urls.ts";

/** Loose view of an extractor for kind dispatch. */
type AnyExtractor = Extractor & Record<string, unknown>;

/**
 * Evaluates an extractor against a context value.
 *
 * Order of operations: `from` → `let` → kind selection → `all` →
 * `fields`/`extract` → `filter` → `transform` → `default`/`missing`.
 */
export async function evaluate(
  extractor: Extractor,
  context: unknown,
  scope: Scope,
): Promise<unknown> {
  const from = extractor.from;
  if (from !== undefined && typeof from === "object" && "source" in from) {
    return evaluateFromNamedSource(extractor, from.source, scope);
  }
  const value = from === undefined ? context : await resolveFrom(from, context, scope);
  return evaluateWithLet(extractor, value, scope);
}

async function evaluateWithLet(
  extractor: Extractor,
  context: unknown,
  scope: Scope,
): Promise<unknown> {
  let current = scope;
  if (extractor.let) {
    const bindings: Record<string, unknown> = { ...scope.bindings };
    for (const [name, binding] of Object.entries(extractor.let)) {
      const value = await evaluate(binding, context, {
        ...current,
        bindings,
        path: `${scope.path}{let ${name}}`,
      });
      bindings[name] = value === OMIT ? undefined : value;
    }
    current = { ...scope, bindings };
  }
  return evaluateBody(extractor as AnyExtractor, context, current);
}

async function evaluateBody(
  extractor: AnyExtractor,
  context: unknown,
  scope: Scope,
): Promise<unknown> {
  let selected: unknown;
  let shaped = false;

  if (extractor.css !== undefined) {
    selected = selectCss(extractor as Extract<Extractor, { css: unknown }>, context, scope);
  } else if (extractor.xpath !== undefined) {
    selected = selectXPath(extractor as Extract<Extractor, { xpath: unknown }>, context, scope);
  } else if (extractor.jsonata !== undefined) {
    selected = await evaluateJsonata(extractor.jsonata as string, context, scope);
  } else if (extractor.path !== undefined) {
    selected = getByPointer(requireJson(context, "path", scope), extractor.path as string);
  } else if (extractor.const !== undefined) {
    selected = structuredClone(extractor.const);
  } else if (extractor.first !== undefined) {
    selected = await evaluateFirst(extractor.first as Extractor[], context, scope);
  } else if (extractor.merge !== undefined) {
    selected = await evaluateMerge(extractor.merge as Extractor[], context, scope);
  } else if (extractor.if !== undefined) {
    const condition = await evaluate(extractor.if as Extractor, context, {
      ...scope,
      path: `${scope.path}{if}`,
    });
    const branch = (isTruthy(condition) ? extractor.then : extractor.else) as Extractor | undefined;
    selected = branch === undefined ? undefined : await evaluate(branch, context, scope);
  } else if (extractor.pipe !== undefined) {
    selected = context;
    for (const [index, stage] of (extractor.pipe as Extractor[]).entries()) {
      selected = await evaluate(stage, selected, {
        ...scope,
        path: `${scope.path}{pipe ${index}}`,
      });
      if (isMissing(selected)) break;
    }
  } else if (extractor.follow !== undefined) {
    selected = await evaluateFollow(extractor as unknown as FollowExtractor, context, scope);
    shaped = true;
  } else if (extractor.$ref !== undefined) {
    const refDepth = (scope.refDepth ?? 0) + 1;
    if (refDepth > MAX_REF_DEPTH) {
      throw new ScraperExtractionError(
        `$ref "${String(extractor.$ref)}" nested more than ${MAX_REF_DEPTH} levels at ${scope.path}; the fragment probably references itself without consuming data`,
        "LIMIT_EXCEEDED",
        { scraper: scope.state.scraper, path: scope.path, extractor: "$ref" },
      );
    }
    selected = await evaluate(resolveRef(extractor.$ref as string, scope), context, {
      ...scope,
      refDepth,
    });
  } else {
    selected = context;
  }

  if (!shaped) {
    if (extractor.all) selected = toArray(selected);
    if (extractor.fields !== undefined || extractor.extract !== undefined) {
      if (extractor.all) {
        const items: unknown[] = [];
        for (const [index, item] of (selected as unknown[]).entries()) {
          const result = await shape(extractor, item, {
            ...scope,
            path: childPath(scope.path, index),
          });
          if (result !== OMIT) items.push(result);
        }
        selected = items;
      } else {
        selected = isMissing(selected) ? undefined : await shape(extractor, selected, scope);
      }
    }
  }

  if (extractor.filter !== undefined && Array.isArray(selected)) {
    const kept: unknown[] = [];
    for (const item of selected) {
      if (isTruthy(await evaluateJsonata(extractor.filter as string, materialize(item), scope)))
        kept.push(item);
    }
    selected = kept;
  }

  selected = await applyTransforms(selected, extractor.transform, scope);
  return finalize(extractor, selected, scope);
}

/** Applies `fields` or `extract` to one value. */
async function shape(extractor: Extractor, value: unknown, scope: Scope): Promise<unknown> {
  if (extractor.fields !== undefined) return buildObject(extractor.fields, value, scope);
  if (extractor.extract !== undefined) return evaluate(extractor.extract, value, scope);
  return value;
}

async function buildObject(
  fields: Record<string, Extractor>,
  context: unknown,
  scope: Scope,
): Promise<Record<string, unknown>> {
  const object: Record<string, unknown> = {};
  const collector = scope.state.collector;
  for (const [key, field] of Object.entries(fields)) {
    const path = childPath(scope.path, key);
    const probe: FieldProbe | undefined = collector ? { path } : undefined;
    const value = await evaluate(field, context, { ...scope, path, ...(probe ? { probe } : {}) });
    if (collector && probe) {
      recordField(collector, path, extractorKind(field), value, probe, {
        url: scope.doc.safeUrl,
        page: scope.page,
      });
    }
    if (value !== OMIT) setOwn(object, key, materialize(value));
  }
  return object;
}

export function finalize(extractor: Extractor, value: unknown, scope: Scope): unknown {
  if (!isMissing(value)) return value;
  // An inner extractor (via $ref, pipe, if, ...) asked to be omitted, and this
  // wrapper has no missing-value policy of its own: keep the omission.
  if (value === OMIT && extractor.default === undefined && extractor.missing === undefined)
    return OMIT;

  if (extractor.default !== undefined) {
    if (scope.probe?.path === scope.path) scope.probe.defaulted = true;
    addDiagnostic(scope.state, {
      level: "info",
      code: "DEFAULT_USED",
      message: `No value found at ${scope.path}; used the default`,
      path: scope.path,
      url: scope.doc.safeUrl,
    });
    return structuredClone(extractor.default);
  }

  switch (extractor.missing ?? "null") {
    case "error":
      throw new ScraperExtractionError(
        `Required value is missing at ${scope.path}`,
        "MISSING_VALUE",
        {
          scraper: scope.state.scraper,
          path: scope.path,
          url: scope.doc.safeUrl,
          extractor: extractorKind(extractor),
        },
      );
    case "omit":
      return OMIT;
    default:
      addDiagnostic(scope.state, {
        level: "info",
        code: "MISSING_VALUE",
        message: `No value found at ${scope.path}`,
        path: scope.path,
        url: scope.doc.safeUrl,
      });
      return extractor.all ? [] : null;
  }
}

async function evaluateFirst(
  alternatives: Extractor[],
  context: unknown,
  scope: Scope,
): Promise<unknown> {
  for (const [index, alternative] of alternatives.entries()) {
    const value = await evaluate(alternative, context, {
      ...scope,
      path: `${scope.path}{first ${index}}`,
    });
    if (!isMissing(value)) {
      if (index > 0) {
        if (scope.probe?.path === scope.path) scope.probe.fallback = index;
        addDiagnostic(scope.state, {
          level: "info",
          code: "FALLBACK_USED",
          message: `Used fallback #${index} at ${scope.path}`,
          path: scope.path,
          url: scope.doc.safeUrl,
        });
      }
      return value;
    }
  }
  return undefined;
}

async function evaluateMerge(parts: Extractor[], context: unknown, scope: Scope): Promise<unknown> {
  const results: unknown[] = [];
  for (const [index, part] of parts.entries()) {
    const value = materialize(
      await evaluate(part, context, { ...scope, path: `${scope.path}{merge ${index}}` }),
    );
    if (!isMissing(value)) results.push(value);
  }
  if (results.length === 0) return undefined;
  if (results.every(Array.isArray)) return (results as unknown[][]).flat();

  const merged: Record<string, unknown> = {};
  for (const result of results) {
    if (!result || typeof result !== "object" || Array.isArray(result)) continue;
    for (const [key, value] of Object.entries(result)) {
      if (!isMissing(value) || !(key in merged)) merged[key] = value;
    }
  }
  return merged;
}

async function evaluateFollow(
  extractor: FollowExtractor,
  context: unknown,
  scope: Scope,
): Promise<unknown> {
  const state = scope.state;
  if (scope.depth >= state.limits.maxDepth) {
    throw new ScraperExtractionError(
      `Maximum follow depth of ${state.limits.maxDepth} exceeded at ${scope.path} (limits.maxDepth)`,
      "LIMIT_EXCEEDED",
      { scraper: state.scraper, path: scope.path, extractor: "follow" },
    );
  }

  const { url: target, ...rest } = extractor.follow;
  const bindings = Object.fromEntries(
    Object.entries(scope.bindings).map(([k, v]) => [k, materialize(v)]),
  );
  const variables = await sourceVariables(
    rest.variables,
    context,
    { ...state.inputs, ...bindings },
    scope,
  );

  let urls: string[];
  let multiple = false;
  if (typeof target === "string") {
    const expanded = expandUriTemplate(target, variables);
    urls = [resolveUrl(expanded, scope.doc.baseUrl) ?? expanded];
  } else {
    const value = materialize(
      await evaluate(target, context, { ...scope, path: `${scope.path}{url}` }),
    );
    if (isMissing(value)) return extractor.all ? [] : undefined;
    multiple = Array.isArray(value);
    urls = [];
    for (const item of Array.isArray(value) ? value : [value]) {
      const link = linkTarget(item);
      let url = link === undefined ? undefined : resolveUrl(link, scope.doc.baseUrl);
      // Calendar subscription links (`webcal://`) are fetched over HTTPS.
      if (url && rest.type === "ical") url = webcalToHttps(url);
      if (url && isHttpUrl(url)) urls.push(url);
      else {
        addDiagnostic(state, {
          level: "warning",
          code: "UNPARSABLE_VALUE",
          message: `Ignoring follow target that is not an http(s) URL at ${scope.path}: ${JSON.stringify(item)}`,
          path: scope.path,
          url: scope.doc.safeUrl,
        });
      }
    }
  }

  const source = { ...rest, url: typeof target === "string" ? target : "" } as SourceDefinition;
  const results = await mapConcurrent(urls, state.limits.concurrency, async (url, index) => {
    const path = multiple ? childPath(scope.path, index) : scope.path;
    // Template targets keep their template so increment/cursor pagination can re-expand it.
    const followed =
      typeof target === "string"
        ? { ...source, relativeTo: scope.doc.baseUrl }
        : { ...source, resolvedUrl: url, foundOn: scope.doc.url };
    return withSourcePages(followed, variables, { ...scope, path }, async (doc, page) => {
      const docScope: Scope = { ...scope, doc, page, path, depth: scope.depth + 1 };
      const shaped = await shape(extractor, doc.root, docScope);
      return materialize(shaped === OMIT ? undefined : shaped);
    });
  });

  return multiple || extractor.all ? results : results[0];
}

async function evaluateFromNamedSource(
  extractor: Extractor,
  name: string,
  scope: Scope,
): Promise<unknown> {
  const state = scope.state;
  const source = state.definition.definition.sources?.[name];
  if (!source) {
    throw new ScraperDefinitionError(
      `Unknown source "${name}" referenced at ${scope.path}`,
      [{ pointer: "", message: `Unknown source "${name}"` }],
      { scraper: state.scraper, path: scope.path },
    );
  }
  const { from: _from, ...rest } = extractor;
  const body = rest as Extractor;
  const variables = await sourceVariables(
    source.variables,
    state.inputs,
    { ...state.inputs },
    scope,
  );

  if (!source.pagination) {
    let promise = state.namedSources.get(name) as Promise<SourceDocument> | undefined;
    if (!promise) {
      promise = loadDocument(source, variables, undefined, scope, 1);
      state.namedSources.set(name, promise);
    }
    const doc = await promise;
    return evaluateWithLet(body, doc.root, { ...scope, doc, page: 1 });
  }

  // `default`/`missing` apply to the combined pages, so empty pages still stop pagination.
  const pageBody = withoutMissingPolicy(body);
  const combined = await withSourcePages(source, variables, scope, (doc, page) =>
    evaluateWithLet(pageBody, doc.root, { ...scope, doc, page }).then((value) =>
      materialize(value === OMIT ? undefined : value),
    ),
  );
  return finalize(body, combined, scope);
}

/** The extractor with its `default` and `missing` policy removed (missing → `null` / `[]`). */
export function withoutMissingPolicy(extractor: Extractor): Extractor {
  const { default: _default, missing: _missing, ...rest } = extractor;
  return rest as Extractor;
}

async function resolveFrom(from: DataReference, context: unknown, scope: Scope): Promise<unknown> {
  const doc = scope.doc;
  if (typeof from === "string") {
    switch (from) {
      case "document":
        return doc.root;
      case "response":
        return doc.response;
      case "inputs":
        return scope.state.inputs;
      case "jsonLd":
        return jsonLdNodes(doc, scope);
      case "jsonScripts":
        return jsonScripts(doc, scope);
      case "embedded":
        return embeddedCandidates(doc, scope).candidates.map((candidate) => ({ ...candidate }));
      case "nextData":
        return embeddedCandidates(doc, scope).candidates.find(
          (candidate) => candidate.kind === "next-data",
        )?.value;
      case "rsc":
        return rscPayload(doc, scope);
      case "metadata":
        return pageMetadata(doc, scope);
      case "openGraph":
        return pageMetadata(doc, scope).openGraph;
      case "microdata":
        return pageMetadata(doc, scope).microdata;
      case "openGraphObjects":
        return pageMetadata(doc, scope).openGraphObjects;
      case "microformats":
        return microformats(doc, scope);
      case "rdfa":
        return rdfaItems(doc, scope);
      case "article":
        return readableArticle(doc, scope);
    }
  }

  if ("var" in from) return scope.bindings[from.var];

  if ("embedded" in from) {
    const selector = from.embedded;
    if (!doc.$) return undefined;
    const kinds =
      selector.kind === undefined ? undefined : ([] as EmbeddedKind[]).concat(selector.kind);
    const variables =
      selector.variable === undefined ? undefined : ([] as string[]).concat(selector.variable);
    const callees =
      selector.callee === undefined ? undefined : ([] as string[]).concat(selector.callee);
    const result = discoverEmbedded(doc.$, {
      ...(kinds ? { kinds } : {}),
      ...(selector.selector ? { selector: selector.selector } : {}),
      ...(selector.attribute ? { attribute: selector.attribute } : {}),
      ...(variables ? { variables } : {}),
      ...(callees ? { callees } : {}),
    });
    return selectCandidates(
      result.candidates.map((candidate) => candidate.value),
      selector.match,
      selector.all,
      scope,
    );
  }

  if ("rsc" in from) {
    const payload = rscPayload(doc, scope);
    return payload ? selectRsc(payload, from.rsc, scope) : undefined;
  }

  return context;
}

function resolveRef(ref: string, scope: Scope): Extractor {
  const target = scope.state.definition.resolveRef(ref);
  if (!target) {
    throw new ScraperDefinitionError(
      `Unresolvable $ref "${ref}" at ${scope.path}`,
      [{ pointer: "", message: `Unresolvable $ref "${ref}"` }],
      { scraper: scope.state.scraper, path: scope.path },
    );
  }
  return target;
}

function requireJson(context: unknown, kind: string, scope: Scope): unknown {
  if (context instanceof HtmlNode) {
    throw new ScraperExtractionError(
      `A "${kind}" extractor needs a JSON context at ${scope.path}, but the context is an HTML element`,
      "INVALID_CONTEXT",
      { scraper: scope.state.scraper, path: scope.path, extractor: kind },
    );
  }
  return context;
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return isMissing(value) ? [] : [value];
}

export function extractorKind(extractor: Extractor): string {
  for (const key of [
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
  ]) {
    if ((extractor as Record<string, unknown>)[key] !== undefined) return key;
  }
  return "context";
}

/** Maps with bounded concurrency, preserving order. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  let failed = false;
  const worker = async () => {
    // After any failure, no new items start (the run is rejecting anyway).
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, worker),
  );
  return results;
}
