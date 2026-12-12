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

/** Largest absolute epoch milliseconds representable by `Date` (ECMA-262 §21.4.1.1). */
const MAX_TIME = 8.64e15;

const ISO_LOCAL = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
const HAS_ZONE = /(?:Z|[+-]\d{2}(?::?\d{2})?|\b(?:UTC|GMT|UT|[ECMP][SD]T)\b)\s*$/i;

export function epochToMillis(value: number, unit?: "s" | "ms"): number {
  const resolved = unit ?? (Math.abs(value) < 1e11 ? "s" : "ms");
  return resolved === "s" ? value * 1000 : value;
}

/** Parses a date string to epoch milliseconds (UTC when no zone is given). */
export function parseDateText(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  let millis: number;
  if (ISO_LOCAL.test(trimmed)) millis = Date.parse(`${trimmed.replace(" ", "T")}Z`);
  else if (!HAS_ZONE.test(trimmed) && !/^\d{4}(?:-\d{2}){0,2}$/.test(trimmed)) {
    const utc = Date.parse(`${trimmed} UTC`);
    millis = Number.isNaN(utc) ? Date.parse(trimmed) : utc;
  } else millis = Date.parse(trimmed);
  return isValidTime(millis) ? millis : undefined;
}

/** Converts a number (epoch) or date string to an ISO 8601 UTC string. */
export function toIsoDate(value: unknown, unit?: "s" | "ms"): string | undefined {
  let millis: number | undefined;
  if (typeof value === "number") millis = epochToMillis(value, unit);
  else if (typeof value === "string") {
    const trimmed = value.trim();
    millis = /^-?\d+(?:\.\d+)?$/.test(trimmed)
      ? epochToMillis(Number(trimmed), unit)
      : parseDateText(trimmed);
  }
  return millis !== undefined && isValidTime(millis) ? new Date(millis).toISOString() : undefined;
}

/** `new Date(y, m, d, h, mi, s, ms)` semantics, but in UTC. */
export function utcFromParts(parts: number[]): string | undefined {
  if (parts.some((part) => !Number.isFinite(part))) return undefined;
  const [year, month = 0, day = 1, hours = 0, minutes = 0, seconds = 0, ms = 0] = parts;
  const millis = Date.UTC(year!, month, day, hours, minutes, seconds, ms);
  return isValidTime(millis) ? new Date(millis).toISOString() : undefined;
}

export function isValidTime(millis: number): boolean {
  return Number.isFinite(millis) && Math.abs(millis) <= MAX_TIME;
}
