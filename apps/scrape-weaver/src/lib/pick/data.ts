/** Picking values out of parsed data (JSON, feeds, tables, …) by JSON Pointer. */
import { getAt, isObject, type JsonObject } from "../textEdits.ts";
import { fieldName, type PickOption } from "./scope.ts";

/** Where a value is: keys and indexes from the root of the data. */
export type DataPath = readonly (string | number)[];

export const dataPointer = (path: DataPath): string =>
  path.map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

export const samePath = (a: DataPath, b: DataPath) =>
  a.length === b.length && a.every((key, i) => key === b[i]);

export const startsWith = (path: DataPath, start: DataPath) =>
  path.length >= start.length && start.every((key, i) => key === path[i]);

const isBranch = (value: unknown): value is JsonObject | unknown[] =>
  value !== null && typeof value === "object";

/** Follows a pointer, keeping indexes as numbers. `undefined` when nothing is there. */
export function resolvePointer(
  data: unknown,
  from: DataPath,
  pointer: string,
): DataPath | undefined {
  if (pointer !== "" && !pointer.startsWith("/")) return undefined;
  const path = [...from];
  let value = getAt(data, path);
  for (const token of pointer.split("/").slice(1)) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(value)) {
      if (!/^\d+$/.test(key) || !(Number(key) in value)) return undefined;
      path.push(Number(key));
      value = value[Number(key)];
    } else if (isObject(value) && Object.hasOwn(value, key)) {
      path.push(key);
      value = value[key];
    } else return undefined;
  }
  return path;
}

/** What a `path` extractor finds from a place: the value, or with `all` each item of the list there. */
export function selectData(data: unknown, from: DataPath, extractor: JsonObject): DataPath[] {
  const found =
    typeof extractor.path === "string" ? resolvePointer(data, from, extractor.path) : undefined;
  if (!found) return [];
  const value = getAt(data, found as (string | number)[]);
  return extractor.all === true && Array.isArray(value)
    ? value.map((_, i) => [...found, i])
    : [found];
}

export function previewData(value: unknown): string {
  if (Array.isArray(value)) return `[ ${value.length} ${value.length === 1 ? "item" : "items"} ]`;
  if (isObject(value)) {
    const keys = Object.keys(value);
    return `{ ${keys.slice(0, 5).join(", ")}${keys.length > 5 ? ", …" : ""} }`;
  }
  return typeof value === "string" ? value : String(value);
}

/** A name from the last key that is not a position. */
export function dataName(path: DataPath): string {
  const key = path.findLast((part) => typeof part === "string");
  return typeof key === "string" ? fieldName(key) || "value" : "value";
}

const MAX_FIELDS = 12;

/** A field for each plain value of a list's first items. */
function itemFields(items: readonly unknown[]): Record<string, JsonObject> {
  const sample = items.slice(0, 5).filter(isObject);
  const fields: Record<string, JsonObject> = {};
  for (const key of new Set(sample.flatMap((item) => Object.keys(item)))) {
    const values = sample.map((item) => item[key]).filter((v) => v !== null && v !== undefined);
    const lists = values.length > 0 && values.every((value) => Array.isArray(value));
    // Nested objects are left to be picked one value at a time.
    if (values.some((value) => (lists ? (value as unknown[]).some(isBranch) : isBranch(value)))) {
      continue;
    }
    const name = fieldName(key) || key;
    if (name === "" || Object.hasOwn(fields, name)) continue;
    fields[name] = { path: dataPointer([key]), ...(lists ? { all: true } : {}) };
    if (Object.keys(fields).length === MAX_FIELDS) break;
  }
  return fields;
}

/** The ways to collect a value, in the parts the fields are read from. */
export function dataOptions(
  data: unknown,
  containers: readonly DataPath[],
  picked: DataPath,
): PickOption[] {
  const own = containers.find((container) => startsWith(picked, container));
  if (!own) return [];
  const at = (path: DataPath) => getAt(data, path as (string | number)[]);
  const show = (paths: readonly DataPath[]) =>
    paths.slice(0, 5).map((path) => previewData(at(path)));
  const inside = picked.slice(own.length);
  const pointer = dataPointer(inside);
  const found = containers.filter((c) => resolvePointer(data, c, pointer) !== undefined);

  const options: PickOption[] = [
    {
      id: "one",
      kind: "one",
      extractor: { path: pointer },
      found: found.length,
      total: containers.length,
      samples: containers.length === 1 ? show([picked]) : show(found.map((c) => [...c, ...inside])),
    },
  ];

  const value = at(picked);
  if (Array.isArray(value) && value.length > 0) {
    const fields = itemFields(value);
    if (Object.keys(fields).length > 0) {
      options.push({
        id: `objects ${pointer}`,
        kind: "objects",
        item: { path: pointer, all: true },
        extractor: { path: "" },
        fields,
        found: value.length,
        total: value.length,
        samples: show(value.map((_, i) => [...picked, i])),
      });
    }
  }
  // Each list around it, from the inside out.
  for (let end = picked.length - 1; end >= own.length; end--) {
    if (typeof picked[end] !== "number") continue;
    const list = picked.slice(0, end);
    const items = at(list);
    if (!Array.isArray(items)) continue;
    const rest = picked.slice(end + 1);
    const listPointer = dataPointer(picked.slice(own.length, end));
    if (rest.length === 0 && !isBranch(value)) {
      options.push({
        id: `list ${listPointer}`,
        kind: "list",
        extractor: { path: listPointer, all: true },
        found: items.length,
        total: items.length,
        samples: show(items.map((_, i) => [...list, i])),
      });
      continue;
    }
    const each = items
      .map((_, i): DataPath => [...list, i])
      .filter((item) => resolvePointer(data, item, dataPointer(rest)) !== undefined);
    const fields = rest.length === 0 ? itemFields(items) : undefined;
    if (fields && Object.keys(fields).length === 0) continue;
    options.push({
      id: `objects ${listPointer}`,
      kind: "objects",
      item: { path: listPointer, all: true },
      extractor: { path: dataPointer(rest) },
      ...(fields ? { fields } : {}),
      found: each.length,
      total: items.length,
      samples: show(each.map((item) => [...item, ...rest])),
    });
  }
  return options;
}

export interface DataHit {
  path: DataPath;
  text: string;
}

/** Keys and values that contain the words, inside the containers. */
export function searchData(
  data: unknown,
  containers: readonly DataPath[],
  query: string,
  limit = 50,
): { hits: DataHit[]; total: number } {
  const needle = query.trim().toLowerCase();
  const values: DataHit[] = [];
  const keys: DataHit[] = [];
  let total = 0;
  const visit = (value: unknown, path: DataPath) => {
    const key = path.at(-1);
    const text = previewData(value);
    if (!isBranch(value) && text.toLowerCase().includes(needle)) {
      total++;
      if (values.length < limit) values.push({ path, text });
    } else if (typeof key === "string" && key.toLowerCase().includes(needle)) {
      total++;
      if (keys.length < limit) keys.push({ path, text });
    }
    if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...path, i]));
    else if (isObject(value)) {
      for (const [name, item] of Object.entries(value)) visit(item, [...path, name]);
    }
  };
  if (needle !== "") {
    for (const container of containers)
      visit(getAt(data, container as (string | number)[]), container);
  }
  return { hits: [...values, ...keys].slice(0, limit), total };
}
