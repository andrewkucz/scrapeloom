/**
 * Writing page-controlled keys into objects: `obj["__proto__"] = value` would
 * replace the object's prototype, so such keys are defined as ordinary own
 * data properties instead. Every decoder of untrusted data uses this.
 */
export function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

/** Keys that must never be traversed or written through when evaluating page code. */
export const UNSAFE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** Reads an own property only (never `constructor`, `toString`, ... from the prototype). */
export function getOwn(target: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(target, key) ? target[key] : undefined;
}
