/**
 * What the Studio's page picker works on: loading the page a definition reads,
 * finding the parts its fields are read from, and turning a pick into edits.
 * Nothing here knows about elements or JSON; see `html.ts` and `data.ts`.
 */
import {
  type ContextKind,
  fieldsContext,
  methodOf,
  setExtractorKey,
  setTake,
  sourceContext,
  uniqueName,
} from "../builder.ts";
import { type Edit, getAt, isObject, type JsonObject, type Path } from "../textEdits.ts";

/** What a pick would collect, in one of the ways it could be collected. */
export interface PickOption {
  id: string;
  /** One value, every value like it, or an object for each repeated part around it. */
  kind: "one" | "list" | "objects";
  /** How the value is found (inside the item, for `objects`). */
  extractor: JsonObject;
  /** For `objects`: how the items are found. */
  item?: JsonObject;
  /** For `objects` made from a whole item: a field for each of its values. */
  fields?: Record<string, JsonObject>;
  /** How many values it finds, and how many it could have. */
  found: number;
  total: number;
  samples: string[];
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

/** What the picker can show for a source type; `null` when it can't. */
export function pickKind(definition: JsonObject): "markup" | "data" | null {
  const type = getAt(definition, ["source", "type"]);
  if (type === "html") return "markup";
  return typeof type === "string" && sourceContext(type) === "data" ? "data" : null;
}

/** A definition that reads the same source but returns all of it: the page a run would see. */
export function probeDefinition(definition: JsonObject): JsonObject | null {
  const kind = pickKind(definition);
  const { source } = definition;
  if (!kind || !isObject(source)) return null;
  const { pagination } = source;
  const kept = ["$schema", "inputs", "request", "sources", "fragments"];
  return {
    name: "page-picker",
    ...Object.fromEntries(Object.entries(definition).filter(([key]) => kept.includes(key))),
    source: isObject(pagination)
      ? { ...source, pagination: { ...pagination, maxPages: 1, combine: "pages" } }
      : source,
    extract: {
      fields: {
        page: kind === "markup" ? { css: "html", value: "outerHtml" } : { path: "" },
        url: { from: "response", path: "/url" },
      },
    },
    example: null,
  };
}

/** Reads the result of a probe. */
export function readProbe(data: unknown): { page: unknown; url: string } | null {
  const first = Array.isArray(data) ? data[0] : data;
  if (!isObject(first) || first.page === null || first.page === undefined) return null;
  return { page: first.page, url: typeof first.url === "string" ? first.url : "" };
}

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

/** The extractor whose fields (or whose place) the extractor at `path` is read from; `null` is the page. */
export function scopeOf(path: Path): Path | null | undefined {
  if (path.length === 1 && path[0] === "extract") return null;
  if (path.length === 3 && path[0] === "source" && path[1] === "pagination") return null;
  return path[0] === "extract" && path.at(-2) === "fields" ? path.slice(0, -2) : undefined;
}

/**
 * The extractors from the root down to `path`, when each is a plain selector
 * the picker can follow on the page. `null` when one is not.
 */
export function scopeChain(definition: JsonObject, path: Path | null): JsonObject[] | null {
  const kind = pickKind(definition);
  if (!kind) return null;
  if (path === null) return [];
  const chain: JsonObject[] = [];
  let context: ContextKind = kind;
  for (let end = 1; end <= path.length; end += 2) {
    if (end > 1 && path[end - 2] !== "fields") return null;
    const extractor = getAt(definition, path.slice(0, end));
    if (!isObject(extractor) || extractor.from !== undefined) return null;
    const method = methodOf(extractor);
    if (method !== "context" && method !== (kind === "markup" ? "css" : "path")) return null;
    if (extractor.extract !== undefined || extractor.filter !== undefined) return null;
    chain.push(extractor);
    context = fieldsContext(extractor, context, definition);
    if (context !== kind) return null;
  }
  return path[0] === "extract" ? chain : null;
}

/** Whether fields can be picked into the extractor at `path`. */
export const canPickInto = (definition: JsonObject, path: Path): boolean =>
  scopeChain(definition, path) !== null;

/** Whether the selector of the extractor at `path` can be picked. */
export function canPickFor(definition: JsonObject, path: Path, extractor: JsonObject): boolean {
  const scope = scopeOf(path);
  const method = methodOf(extractor);
  return (
    scope !== undefined &&
    extractor.from === undefined &&
    method === (pickKind(definition) === "markup" ? "css" : "path") &&
    scopeChain(definition, scope) !== null
  );
}

/** Follows a chain of extractors on the page. */
export function containersOf<T>(
  root: T,
  chain: readonly JsonObject[],
  select: (container: T, extractor: JsonObject) => T[],
): T[] {
  return chain.reduce<T[]>(
    (containers, extractor) =>
      methodOf(extractor) === "context"
        ? containers
        : containers.flatMap((container) => {
            const found = select(container, extractor);
            return extractor.all === true ? found : found.slice(0, 1);
          }),
    [root],
  );
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

/** Whether an "object for each" pick would make up the whole result, rather than a field in it. */
export function becomesRoot(definition: JsonObject, scope: Path): boolean {
  const extractor = getAt(definition, scope);
  return (
    scope.length === 1 &&
    isObject(extractor) &&
    methodOf(extractor) === "context" &&
    extractor.all !== true &&
    isObject(extractor.fields) &&
    Object.keys(extractor.fields).length === 0
  );
}

/** Adds a pick to the fields at `scope`. Returns where the next picks belong. */
export function addPick(
  definition: JsonObject,
  scope: Path,
  name: string,
  option: PickOption,
): { edits: Edit[]; scope: Path; added: string[] } {
  const extractor = getAt(definition, scope);
  const taken =
    isObject(extractor) && isObject(extractor.fields) ? Object.keys(extractor.fields) : [];
  const add = (key: string, value: JsonObject): Edit =>
    isObject(extractor) && isObject(extractor.fields)
      ? { op: "set", path: [...scope, "fields", key], value }
      : setExtractorKey(scope, "fields", { [key]: value });

  if (option.kind !== "objects" || !option.item) {
    const key = uniqueName(name, taken);
    return { edits: [add(key, option.extractor)], scope, added: [key] };
  }
  const fields = option.fields ?? { [name]: option.extractor };
  const added = Object.keys(fields);
  if (becomesRoot(definition, scope)) {
    return {
      edits: [
        ...Object.entries(option.item).map(([key, value]) => setExtractorKey(scope, key, value)),
        ...added.map((key): Edit => ({
          op: "set",
          path: [...scope, "fields", key],
          value: fields[key],
        })),
      ],
      scope,
      added,
    };
  }
  const key = uniqueName("items", taken);
  return { edits: [add(key, { ...option.item, fields })], scope: [...scope, "fields", key], added };
}

/** Points an existing extractor at a pick, keeping its other settings. */
export function replacePick(
  path: Path,
  extractor: JsonObject,
  option: PickOption,
  take: string | null,
): Edit[] {
  const from = option.item ?? option.extractor;
  const key = "css" in from ? "css" : "path";
  const structured = extractor.fields !== undefined || extractor.extract !== undefined;
  return [
    setExtractorKey(path, key, from[key]),
    ...(key === "css" && !structured && take ? setTake(path, extractor, take) : []),
  ];
}

/** Which of the options fit an extractor that already says what it returns. */
export function optionsFor(extractor: JsonObject, options: readonly PickOption[]): PickOption[] {
  const structured = extractor.fields !== undefined || extractor.extract !== undefined;
  const wanted = extractor.all === true ? (structured ? "objects" : "list") : "one";
  const fitting = options.filter((option) => option.kind === wanted);
  return fitting.length > 0 || wanted === "one"
    ? fitting
    : options.filter((option) => option.kind === "one");
}

/** A name in the style field names have: `product-title` → `productTitle`. */
export function fieldName(text: string): string {
  const words = text
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean)
    .slice(0, 3);
  const name = words.map((w, i) => (i === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join("");
  return /^[a-z]/.test(name) ? name : "";
}
