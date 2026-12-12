/**
 * Timezone-independent date parsing shared by the `date` transform,
 * `$parseDate`, and `new Date(...)` literals in page scripts.
 *
 * - Numbers (and digit-only strings) are epoch timestamps: seconds when below
 *   10^11 unless `unit` says otherwise, else milliseconds.
 * - ISO 8601 date-times without an offset are interpreted as **UTC** (not the
 *   host's local time), so results never depend on where the code runs.
 * - Other strings go through `Date.parse`; when they carry no zone, they are
 *   parsed as UTC as well.
 * - Results outside the ECMAScript time range are rejected.
 */
export declare function epochToMillis(value: number, unit?: "s" | "ms"): number;
/** Parses a date string to epoch milliseconds (UTC when no zone is given). */
export declare function parseDateText(text: string): number | undefined;
/** Converts a number (epoch) or date string to an ISO 8601 UTC string. */
export declare function toIsoDate(value: unknown, unit?: "s" | "ms"): string | undefined;
/** `new Date(y, m, d, h, mi, s, ms)` semantics, but in UTC. */
export declare function utcFromParts(parts: number[]): string | undefined;
export declare function isValidTime(millis: number): boolean;
