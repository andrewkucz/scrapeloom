/**
 * RFC 6901 JSON Pointer evaluation. Returns `undefined` for unresolvable
 * pointers. Accepts the URI fragment form (`#/a/b`) as well.
 */
export declare function getByPointer(value: unknown, pointer: string): unknown;
/** Splits a JSON Pointer into unescaped reference tokens. Throws on malformed pointers. */
export declare function parsePointer(pointer: string): string[];
