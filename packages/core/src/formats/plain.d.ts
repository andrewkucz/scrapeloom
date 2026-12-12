/**
 * Converts rich JavaScript values into plain, JSON-friendly data that
 * JSONata and JSON Pointer can query predictably:
 *
 * - `Date` → ISO 8601 string, `BigInt` → decimal string, `URL`/`RegExp` → string
 * - `Map` → object (or `[key, value]` pairs for non-string keys), `Set` → array
 * - Typed arrays → number arrays, symbols → their description, functions → removed
 * - Shared references stay shared; cycles are broken with `null`.
 */
export declare function toPlainData(value: unknown): unknown;
