/**
 * Small edits to JSON or YAML text, by path. The text around an edit is kept:
 * JSON is spliced in place, and YAML goes through its document model, which
 * keeps comments. Every result is parsed again and compared with what the edit
 * should have done, so an edit either does exactly that or returns `undefined`.
 */
import {
  type Document,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  type ParsedNode,
  Scalar,
  visit,
  type Node,
  type Pair,
  type YAMLMap,
} from "yaml";
import type { DefinitionFormat } from "../../server/types.ts";

export type Path = readonly (string | number)[];
export type JsonObject = Record<string, unknown>;

export type Edit =
  /** Replaces or adds a value, creating missing parents. An index equal to the length appends. */
  | {
      op: "set";
      path: Path;
      value: unknown;
      /** Where a new key goes: before the first of these that exists, else last. */
      before?: readonly string[];
    }
  | { op: "remove"; path: Path }
  /** Renames a key in place. Fails when the name is taken. */
  | { op: "rename"; path: Path; to: string }
  /** Moves a key or item to an index among its siblings. */
  | { op: "move"; path: Path; to: number };

/** Core's options (`@scrapeloom/core/yaml`), so the browser reads the data a run would see. */
const YAML_OPTIONS = {
  schema: "core",
  version: "1.2",
  resolveKnownTags: false,
  merge: true,
  stringKeys: true,
  logLevel: "error",
} as const;

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The value at a path; own properties only, so a field may be called `constructor`. */
export function getAt(value: unknown, path: Path): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as JsonObject)[key];
  }
  return current;
}

/** Equality of JSON values. The order of keys does not matter. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  );
}

/** Parses text the way a run would (without validating it). Throws when it is malformed. */
export function parseText(text: string, format: DefinitionFormat): unknown {
  if (format === "json") return JSON.parse(text);
  const doc = parseDocument(text, YAML_OPTIONS);
  if (doc.errors.length > 0) throw doc.errors[0]!;
  const value: unknown = doc.toJS({ maxAliasCount: 100 });
  JSON.stringify(value); // Throws for a recursive alias, which JSON cannot hold.
  return value;
}

// ---------------------------------------------------------------------------
// On values
// ---------------------------------------------------------------------------

class EditError extends Error {}

function withoutUndefined(value: unknown): unknown {
  return value === undefined ? null : value;
}

function newKeyIndex(keys: readonly string[], before: readonly string[] | undefined): number {
  const index = before ? keys.findIndex((key) => before.includes(key)) : -1;
  return index === -1 ? keys.length : index;
}

function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}

/** `value` nested in objects (or one-item arrays) for each remaining key. */
function nest(path: Path, value: unknown): unknown {
  return path.reduceRight<unknown>((inner, key) => {
    if (typeof key === "string") return { [key]: inner };
    if (key !== 0) throw new EditError("No such item");
    return [inner];
  }, withoutUndefined(value));
}

function editValue(value: unknown, path: Path, edit: Edit): unknown {
  const [key, ...rest] = path;
  if (key === undefined) {
    if (edit.op !== "set") throw new EditError("Cannot do that to the whole document");
    return withoutUndefined(edit.value);
  }
  if ((value === null || value === undefined) && edit.op === "set") return nest(path, edit.value);
  if (Array.isArray(value)) {
    const index = Number(key);
    if (edit.op === "set" && index === value.length) return [...value, nest(rest, edit.value)];
    if (!(index in value)) throw new EditError("No such item");
    if (rest.length > 0) return value.with(index, editValue(value[index], rest, edit));
    if (edit.op === "set") return value.with(index, withoutUndefined(edit.value));
    if (edit.op === "remove") return value.toSpliced(index, 1);
    if (edit.op === "move") return moved(value, index, edit.to);
    throw new EditError("Items have no name");
  }
  if (!isObject(value)) throw new EditError("Not an object");
  const name = String(key);
  const entries = Object.entries(value);
  const index = entries.findIndex(([k]) => k === name);
  if (index === -1) {
    if (edit.op !== "set") throw new EditError("No such key");
    const at = newKeyIndex(Object.keys(value), rest.length === 0 ? edit.before : undefined);
    return Object.fromEntries(entries.toSpliced(at, 0, [name, nest(rest, edit.value)]));
  }
  if (rest.length > 0) {
    return Object.fromEntries(
      entries.with(index, [name, editValue(entries[index]![1], rest, edit)]),
    );
  }
  switch (edit.op) {
    case "set":
      return Object.fromEntries(entries.with(index, [name, withoutUndefined(edit.value)]));
    case "remove":
      return Object.fromEntries(entries.toSpliced(index, 1));
    case "rename":
      if (edit.to !== name && Object.hasOwn(value, edit.to)) throw new EditError("Name taken");
      return Object.fromEntries(entries.with(index, [edit.to, entries[index]![1]]));
    case "move":
      return Object.fromEntries(moved(entries, index, edit.to));
  }
}

/** What the edits do to a value. Throws when one does not apply. */
export function editedValue(value: unknown, edits: readonly Edit[]): unknown {
  return edits.reduce((current, edit) => editValue(current, edit.path, edit), value);
}

/** The smallest edits that turn one value into another, so untouched parts keep their layout. */
export function diffEdits(path: Path, before: unknown, after: unknown): Edit[] {
  if (!isObject(before) || !isObject(after)) {
    return deepEqual(before, after) ? [] : [{ op: "set", path, value: after }];
  }
  if (!sameKeyOrder(before, after)) return [{ op: "set", path, value: after }];
  const keys = Object.keys(after);
  return [
    ...Object.keys(before)
      .filter((key) => !Object.hasOwn(after, key))
      .map((key): Edit => ({ op: "remove", path: [...path, key] })),
    // Last to first, so the key a new one goes before is already there.
    ...keys
      .map((key, i): Edit[] =>
        Object.hasOwn(before, key)
          ? diffEdits([...path, key], before[key], after[key])
          : [{ op: "set", path: [...path, key], value: after[key], before: keys.slice(i + 1) }],
      )
      .reverse()
      .flat(),
  ];
}

/** Whether the keys two objects share come in the same order. */
function sameKeyOrder(a: unknown, b: unknown): boolean {
  if (!isObject(a) || !isObject(b)) return true;
  const shared = Object.keys(a).filter((key) => Object.hasOwn(b, key));
  const other = Object.keys(b).filter((key) => Object.hasOwn(a, key));
  return shared.every((key, i) => key === other[i]);
}

// ---------------------------------------------------------------------------
// On text
// ---------------------------------------------------------------------------

/**
 * Applies edits to the text. `undefined` when the text does not parse or an
 * edit cannot be made without touching something else.
 */
export function applyEdits(
  text: string,
  format: DefinitionFormat,
  edits: readonly Edit[],
): string | undefined {
  if (edits.length === 0) return text;
  try {
    const expected = editedValue(parseText(text, format), edits);
    const attempts =
      format === "json"
        ? [() => edits.reduce(editJson, text)]
        : // Shared parts (anchors, merge keys) are only written out when keeping them
          // would change another place too.
          [() => editYaml(text, edits, false), () => editYaml(text, edits, true)];
    for (const attempt of attempts) {
      try {
        const next = attempt();
        if (deepEqual(parseText(next, format), expected)) return next;
      } catch {
        // Try the next way.
      }
    }
  } catch {
    // Not parseable, or the edit does not apply.
  }
  return undefined;
}

// ---- JSON -----------------------------------------------------------------

interface JsonNode {
  start: number;
  end: number;
  /** An object's members or an array's items; absent for scalars. */
  children?: JsonChild[];
  array?: boolean;
}

/** An array item, or a member with its key. */
interface JsonChild {
  start: number;
  end: number;
  key?: string;
  keyEnd?: number;
  value: JsonNode;
}

/** Offsets of every value. The text must be valid JSON. */
function scanJson(text: string): JsonNode {
  let i = 0;
  const space = () => {
    while (/\s/.test(text[i] ?? "")) i++;
  };
  const string = () => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return text.slice(start, i);
  };
  const value = (): JsonNode => {
    space();
    const start = i;
    const open = text[i];
    if (open === "{" || open === "[") {
      const children: JsonChild[] = [];
      i++;
      for (space(); text[i] !== "}" && text[i] !== "]"; space()) {
        if (text[i] === ",") {
          i++;
          continue;
        }
        const childStart = i;
        if (open === "{") {
          const key = JSON.parse(string()) as string;
          const keyEnd = i;
          space();
          i++; // The colon.
          const inner = value();
          children.push({ start: childStart, end: inner.end, key, keyEnd, value: inner });
        } else {
          const inner = value();
          children.push({ start: childStart, end: inner.end, value: inner });
        }
      }
      i++;
      return { start, end: i, children, array: open === "[" };
    }
    if (open === '"') string();
    else while (i < text.length && !/[\s,\]}]/.test(text[i]!)) i++;
    return { start, end: i };
  };
  return value();
}

const splice = (text: string, start: number, end: number, insert: string) =>
  text.slice(0, start) + insert + text.slice(end);

function editJson(text: string, edit: Edit): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? "  ";
  const indentAt = (offset: number) =>
    /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset))![0];
  const colon = /":\S/.test(text) && !/": /.test(text) ? ":" : ": ";
  const hasNewline = (node: JsonNode) => text.slice(node.start, node.end).includes("\n");
  const render = (value: unknown, indent: string, inline: boolean) =>
    inline
      ? JSON.stringify(value)
      : JSON.stringify(value, null, unit).replaceAll("\n", newline + indent);

  let node = scanJson(text);
  let parent: JsonNode | undefined;
  let index = -1;
  for (const [depth, key] of edit.path.entries()) {
    parent = node;
    const children = node.children;
    const rest = edit.path.slice(depth + 1);
    if (!children) {
      if (edit.op !== "set" || text.slice(node.start, node.end) !== "null") {
        throw new EditError("Not an object");
      }
      const value = render(nest([key, ...rest], edit.value), indentAt(node.start), false);
      return splice(text, node.start, node.end, value);
    }
    // JSON.parse keeps the last of duplicate keys.
    index = node.array ? Number(key) : children.findLastIndex((child) => child.key === String(key));
    const child = children[index];
    if (child) {
      node = child.value;
      continue;
    }
    if (edit.op !== "set") throw new EditError("No such key");

    const value = nest(rest, edit.value);
    const entry = (indent: string, inline: boolean) =>
      (node.array ? "" : `${JSON.stringify(String(key))}${colon}`) + render(value, indent, inline);
    if (children.length === 0) {
      if (!text.trim().includes("\n") && node.start > 0) {
        return splice(text, node.start + 1, node.end - 1, entry("", true));
      }
      const outer = indentAt(node.start);
      const inner = outer + unit;
      const body = `${newline}${inner}${entry(inner, false)}${newline}${outer}`;
      return splice(text, node.start + 1, node.end - 1, body);
    }
    const inline = !hasNewline(node);
    const indent = indentAt(children[0]!.start);
    const gap = inline ? " " : newline + indent;
    const at = node.array
      ? children.length
      : newKeyIndex(
          children.map((c) => c.key!),
          rest.length === 0 ? edit.before : undefined,
        );
    const next = children[at];
    return next
      ? splice(text, next.start, next.start, `${entry(indent, inline)},${gap}`)
      : splice(text, children.at(-1)!.end, children.at(-1)!.end, `,${gap}${entry(indent, inline)}`);
  }

  if (edit.op === "set") {
    const inline = parent ? !hasNewline(parent) : !text.includes("\n");
    return splice(
      text,
      node.start,
      node.end,
      render(withoutUndefined(edit.value), indentAt(node.start), inline),
    );
  }
  const children = parent!.children!;
  const child = children[index]!;
  if (edit.op === "rename") {
    return splice(text, child.start, child.keyEnd!, JSON.stringify(edit.to));
  }
  if (edit.op === "remove") {
    if (children.length === 1) return splice(text, parent!.start + 1, parent!.end - 1, "");
    return index + 1 < children.length
      ? splice(text, child.start, children[index + 1]!.start, "")
      : splice(text, children[index - 1]!.end, child.end, "");
  }
  // Move the entries and leave the commas and whitespace between them.
  const order = moved(children, index, edit.to);
  const body = order.map((c, i) => {
    const gap = i === 0 ? "" : text.slice(children[i - 1]!.end, children[i]!.start);
    return gap + text.slice(c.start, c.end);
  });
  return splice(text, children[0]!.start, children.at(-1)!.end, body.join(""));
}

// ---- YAML -----------------------------------------------------------------

type YamlDocument = Document.Parsed<ParsedNode>;
type YamlPair = Pair<Node, Node | null>;

const isMergeKey = (key: unknown) =>
  isScalar(key) &&
  (key.value === "<<" || (typeof key.value === "symbol" && key.value.description === "<<"));

const keyName = (pair: Pair) =>
  isMergeKey(pair.key) ? undefined : String(isScalar(pair.key) ? pair.key.value : pair.key);

function editYaml(text: string, edits: readonly Edit[], expand: boolean): string {
  const doc = parseDocument(text, YAML_OPTIONS);
  if (doc.errors.length > 0) throw doc.errors[0]!;
  if (expand) expandShared(doc);
  for (const edit of edits) editYamlNode(doc, edit);
  return doc.toString({ lineWidth: 0, ...yamlLayout(text) });
}

/** The indentation and flow style the text already uses. */
function yamlLayout(text: string) {
  const indent = /:[ \t]*(?:#.*)?\r?\n( +)(?=[^\s#-])/.exec(text)?.[1]!.length ?? 2;
  return {
    indent: Math.min(Math.max(indent, 2), 8),
    indentSeq: !/^( *)[^\s#-][^\n]*:[ \t]*\r?\n\1- /m.test(text),
    flowCollectionPadding:
      !/[{[][^\s{}[\]][^{}[\]\n]*[^\s{}[\]][}\]]/.test(text) || /\{ /.test(text),
  };
}

/** Replaces aliases and `<<` merges with copies of what they refer to. */
function expandShared(doc: YamlDocument): void {
  visit(doc, {
    Alias(_, alias) {
      const copy = alias.resolve(doc)?.clone() as Node | undefined;
      if (!copy) return undefined;
      return copy;
    },
  });
  visit(doc, {
    Node(_, node) {
      if (isScalar(node) || isMap(node) || isSeq(node)) delete node.anchor;
    },
  });
  const expandMerges = (node: unknown): void => {
    if (isSeq(node)) node.items.forEach(expandMerges);
    if (!isMap(node)) return;
    for (const pair of node.items) expandMerges(pair.value);
    const at = node.items.findIndex((pair) => isMergeKey(pair.key));
    if (at === -1) return;
    const merged = node.items[at]!.value;
    const sources = (isSeq(merged) ? merged.items : [merged]).filter((s) => isMap(s)) as YAMLMap[];
    const names = new Set(node.items.map(keyName));
    const added: Pair[] = [];
    for (const pair of sources.flatMap((source) => source.items)) {
      if (names.has(keyName(pair))) continue;
      names.add(keyName(pair));
      added.push(pair.clone());
    }
    node.items.splice(at, 1, ...added);
  };
  expandMerges(doc.contents);
}

function editYamlNode(doc: YamlDocument, edit: Edit): void {
  const create = (value: unknown) => doc.createNode(value) as unknown as Node;
  if (edit.path.length === 0) {
    if (edit.op !== "set") throw new EditError("Cannot do that to the whole document");
    doc.contents = create(edit.value) as typeof doc.contents;
    return;
  }
  /** A new node in place of an old one, with the old one's comments and quotes. */
  const replacement = (old: unknown, value: unknown): Node => {
    const node = create(withoutUndefined(value));
    if (!isScalar(old) && !isMap(old) && !isSeq(old)) return node;
    node.commentBefore = old.commentBefore;
    node.spaceBefore = old.spaceBefore;
    if (isScalar(node)) {
      node.comment = old.comment;
      const style = isScalar(old) ? old.type : undefined;
      const quoted = style === Scalar.QUOTE_DOUBLE || style === Scalar.QUOTE_SINGLE;
      if (quoted && typeof node.value === "string") node.type = style;
    } else if ((isMap(node) || isSeq(node)) && !isScalar(old)) node.flow = old.flow;
    if (isScalar(node) || isMap(node) || isSeq(node)) node.anchor = old.anchor;
    return node;
  };

  let node: unknown = doc.contents;
  let put: (next: Node) => void = (next) => {
    doc.contents = next as typeof doc.contents;
  };
  for (const [depth, key] of edit.path.entries()) {
    const rest = edit.path.slice(depth + 1);
    if (isAlias(node)) throw new EditError("Shared by an anchor");
    if (node === null || node === undefined || (isScalar(node) && node.value === null)) {
      if (edit.op !== "set") throw new EditError("Not an object");
      put(replacement(node, nest([key, ...rest], edit.value)));
      return;
    }
    if (isSeq(node)) {
      const { items } = node;
      const index = Number(key);
      if (index === items.length && edit.op === "set") {
        items.push(create(nest(rest, edit.value)));
        return;
      }
      if (!(index in items)) throw new EditError("No such item");
      if (rest.length === 0) {
        if (edit.op === "remove") items.splice(index, 1);
        else if (edit.op === "move") node.items = moved(items, index, edit.to);
        else if (edit.op === "set") items[index] = replacement(items[index], edit.value);
        else throw new EditError("Items have no name");
        return;
      }
      put = (next) => {
        items[index] = next;
      };
      node = items[index];
      continue;
    }
    if (!isMap(node)) throw new EditError("Not an object");
    const map = node;
    const pairs = map.items as YamlPair[];
    const index = pairs.findIndex((pair) => keyName(pair) === String(key));
    const pair = pairs[index];
    if (!pair) {
      if (edit.op !== "set") throw new EditError("No such key");
      const at = newKeyIndex(
        pairs.map((p) => keyName(p) ?? ""),
        rest.length === 0 ? edit.before : undefined,
      );
      pairs.splice(at, 0, doc.createPair(String(key), nest(rest, edit.value)) as YamlPair);
      return;
    }
    if (rest.length === 0) {
      if (edit.op === "remove") pairs.splice(index, 1);
      else if (edit.op === "move") map.items = moved(pairs, index, edit.to);
      else if (edit.op === "set") pair.value = replacement(pair.value, edit.value);
      else if (isScalar(pair.key)) pair.key.value = edit.to;
      else throw new EditError("Not a plain key");
      return;
    }
    put = (next) => {
      pair.value = next;
    };
    node = pair.value;
  }
}
