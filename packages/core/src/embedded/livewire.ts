/**
 * Laravel Livewire component state, read from the attributes Livewire
 * renders on each component's root element. Never evaluates scripts.
 *
 * - Livewire 3: `wire:snapshot` holds `{ data, memo, checksum }`. `memo` has
 *   `id`, `name`, `path`, `method`, `children`, `errors`, `locale`, ...
 *   Non-scalar properties in `data` are "synthesized" tuples
 *   `[value, { s: "<synth>", ...meta }]` (`arr`, `clctn`, `std`, `cbn`, `enm`,
 *   `mdl`, `elcln`, `form`, `wrbl`, `str`, `fil`, ...), nested recursively.
 *   `wire:effects` holds effects (listeners, url bindings, scripts).
 * - Livewire 2: `wire:initial-data` holds
 *   `{ fingerprint: { id, name, ... }, effects, serverMemo: { data, dataMeta, checksum, ... } }`,
 *   with plain JSON `data`.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { Element } from "domhandler";
import { setOwn } from "../formats/safe.ts";
import type { DiscoveryResult } from "./discover.ts";
import { parseJsonValue } from "./json-repair.ts";

/** One discovered Livewire component (the `livewire` candidate value). */
export interface LivewireComponent {
  /** Component name, e.g. `counter` or `posts.index`. */
  name: string | null;
  /** Component id (`wire:id`). */
  id: string | null;
  /** Livewire major version the markup was rendered by. */
  version: 2 | 3;
  /** Id of the enclosing Livewire component, for nested components. */
  parent: string | null;
  /** Public properties as plain JSON (Livewire 3 synthesizer tuples decoded). */
  data: unknown;
  /** The raw parsed `wire:snapshot` (v3) or `wire:initial-data` (v2) object. */
  snapshot: unknown;
  /** Parsed `wire:effects` (v3) or `effects` (v2), when present. */
  effects: unknown;
}

const SNAPSHOT = "wire:snapshot";
const INITIAL_DATA = "wire:initial-data";
const COMPONENT_SELECTOR = "[wire\\:snapshot], [wire\\:initial-data]";

/** Synthesizers whose dehydrated value is `null`, identifying a record by its meta instead. */
const REFERENCE_SYNTHS = new Set(["mdl", "elcln"]);

const MAX_DEPTH = 256;

export function collectLivewire(
  $: CheerioAPI,
  inScope: (element: Element) => boolean,
  result: DiscoveryResult,
): void {
  $(COMPONENT_SELECTOR).each((_, element) => {
    if (!inScope(element)) return;
    const snapshot = element.attribs[SNAPSHOT];
    const v3 = snapshot !== undefined;
    const raw = v3 ? snapshot : element.attribs[INITIAL_DATA]!;
    const wireId = element.attribs["wire:id"];
    let parsed: unknown;
    try {
      parsed = parseJsonValue(raw);
    } catch (error) {
      result.skipped.push({
        kind: "livewire",
        name: wireId ?? (v3 ? SNAPSHOT : INITIAL_DATA),
        reason: `${v3 ? SNAPSHOT : INITIAL_DATA}: ${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }
    const component = v3
      ? fromSnapshot(parsed, element, wireId)
      : fromInitialData(parsed, element, wireId);
    if (typeof component === "string") {
      result.skipped.push({
        kind: "livewire",
        name: wireId ?? (v3 ? SNAPSHOT : INITIAL_DATA),
        reason: component,
      });
      return;
    }
    result.candidates.push({
      kind: "livewire",
      ...(component.name ? { name: component.name } : {}),
      value: component,
    });
  });
}

function fromSnapshot(
  parsed: unknown,
  element: Element,
  wireId: string | undefined,
): LivewireComponent | string {
  if (!isRecord(parsed) || !isRecord(parsed.memo) || !("data" in parsed)) {
    return `${SNAPSHOT} is not a Livewire snapshot (expected an object with "data" and "memo")`;
  }
  const memo = parsed.memo;
  let effects: unknown = null;
  const rawEffects = element.attribs["wire:effects"];
  if (rawEffects?.trim()) {
    try {
      effects = parseJsonValue(rawEffects);
    } catch {
      // Effects are auxiliary; a malformed value is ignored.
    }
  }
  return {
    name: stringOrNull(memo.name),
    id: stringOrNull(memo.id) ?? wireId ?? null,
    version: 3,
    parent: parentComponentId(element),
    data: emptyListToObject(decodeLivewireData(parsed.data)),
    snapshot: parsed,
    effects: emptyListToObject(effects),
  };
}

function fromInitialData(
  parsed: unknown,
  element: Element,
  wireId: string | undefined,
): LivewireComponent | string {
  if (!isRecord(parsed) || !isRecord(parsed.fingerprint) || !isRecord(parsed.serverMemo)) {
    return `${INITIAL_DATA} is not Livewire 2 initial data (expected "fingerprint" and "serverMemo")`;
  }
  return {
    name: stringOrNull(parsed.fingerprint.name),
    id: stringOrNull(parsed.fingerprint.id) ?? wireId ?? null,
    version: 2,
    parent: parentComponentId(element),
    data: emptyListToObject(parsed.serverMemo.data ?? null),
    snapshot: parsed,
    effects: emptyListToObject(parsed.effects ?? null),
  };
}

/**
 * Decodes Livewire 3 dehydrated property data to plain JSON: every
 * `[value, { s: "<synth>", ... }]` tuple becomes its (recursively decoded)
 * value. Models (`mdl`) and Eloquent collections (`elcln`), which Livewire
 * dehydrates to `null` plus identifying meta, become that meta without `s`
 * (e.g. `{ class: "App\\Models\\Post", key: 3 }`). Plain values pass through.
 */
export function decodeLivewireData(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    const synth = synthMeta(value);
    if (synth) {
      const [inner, meta] = value as [unknown, Record<string, unknown>];
      if (inner === null && REFERENCE_SYNTHS.has(meta.s as string)) {
        const reference: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(meta)) {
          if (key !== "s") setOwn(reference, key, item);
        }
        return reference;
      }
      return decodeLivewireData(inner, depth + 1);
    }
    return value.map((item) => decodeLivewireData(item, depth + 1));
  }
  if (isRecord(value)) {
    const decoded: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      setOwn(decoded, key, decodeLivewireData(item, depth + 1));
    }
    return decoded;
  }
  return value;
}

/** `[value, { s: "..." }]` → the meta object; anything else → undefined. */
function synthMeta(value: unknown[]): Record<string, unknown> | undefined {
  if (value.length !== 2) return undefined;
  const meta = value[1];
  return isRecord(meta) && typeof meta.s === "string" ? meta : undefined;
}

function parentComponentId(element: Element): string | null {
  for (let node = element.parent; node; node = node.parent) {
    if (node.type !== "tag" && node.type !== "script" && node.type !== "style") continue;
    const attribs = (node as Element).attribs;
    if (attribs[SNAPSHOT] === undefined && attribs[INITIAL_DATA] === undefined) continue;
    const id = attribs["wire:id"];
    if (id) return id;
    try {
      const parsed = parseJsonValue(attribs[SNAPSHOT] ?? attribs[INITIAL_DATA]!) as {
        memo?: { id?: unknown };
        fingerprint?: { id?: unknown };
      };
      return stringOrNull(parsed?.memo?.id ?? parsed?.fingerprint?.id);
    } catch {
      return null;
    }
  }
  return null;
}

/** PHP encodes an empty associative array as `[]`; property bags are objects. */
function emptyListToObject(value: unknown): unknown {
  return Array.isArray(value) && value.length === 0 ? {} : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}
