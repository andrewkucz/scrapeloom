/**
 * Writing page-controlled keys into objects: `obj["__proto__"] = value` would
 * replace the object's prototype, so such keys are defined as ordinary own
 * data properties instead. Every decoder of untrusted data uses this.
 */
export declare function setOwn(target: Record<string, unknown>, key: string, value: unknown): void;
/** Keys that must never be traversed or written through when evaluating page code. */
export declare const UNSAFE_KEYS: ReadonlySet<string>;
/** Reads an own property only (never `constructor`, `toString`, ... from the prototype). */
export declare function getOwn(target: Record<string, unknown>, key: string): unknown;
