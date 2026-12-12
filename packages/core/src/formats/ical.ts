/**
 * iCalendar (RFC 5545) parsing and normalization.
 *
 * - Content lines are unfolded (CRLF, LF, or CR followed by a space or tab);
 *   folds that split a UTF-8 sequence are repaired by {@link unfoldBytes}.
 * - Property and parameter names are case-insensitive; quoted parameter
 *   values, multi-valued parameters, and RFC 6868 `^` escapes are supported.
 * - TEXT values are unescaped (`\\`, `\;`, `\,`, `\n`/`\N`), and multi-valued
 *   text (`CATEGORIES`) is split on unescaped commas.
 * - `VEVENT`, `VTODO`, and `VJOURNAL` are normalized; `VTIMEZONE` and
 *   `VALARM` are not (a `TZID` is passed through and, when it is an IANA
 *   name, resolved with `Intl`). Recurrence rules are returned as raw strings,
 *   never expanded.
 *
 * Dates: `DATE` values become `YYYY-MM-DD` (and `allDay: true`); UTC
 * date-times and date-times with a resolvable `TZID` become ISO 8601 UTC
 * strings (`2024-05-01T08:00:00.000Z`); floating times and unknown time zones
 * stay local, without an offset (`2024-05-01T10:00:00`).
 */
import { isValidTime } from "../extract/dates.ts";
import { setOwn } from "./safe.ts";

export interface ICalProperty {
  /** Upper-cased property name. */
  name: string;
  /** Upper-cased parameter names → values (multi-valued parameters keep every value). */
  params: Record<string, string[]>;
  /** The raw value (still escaped). */
  value: string;
}

export interface ICalComponent {
  /** Upper-cased component name (`VCALENDAR`, `VEVENT`, ...). */
  name: string;
  properties: ICalProperty[];
  components: ICalComponent[];
}

export interface ICalPerson {
  /** `CN` parameter. */
  name: string | null;
  /** The address of a `mailto:` value. */
  email: string | null;
}

export interface ICalAttendee extends ICalPerson {
  /** `ROLE` (`REQ-PARTICIPANT`, `OPT-PARTICIPANT`, `CHAIR`, ...). */
  role: string | null;
  /** `PARTSTAT` (`ACCEPTED`, `DECLINED`, `NEEDS-ACTION`, ...). */
  status: string | null;
  /** `RSVP`. */
  rsvp: boolean | null;
}

/** Properties shared by events, to-dos, and journal entries. */
export interface ICalItem {
  uid: string | null;
  summary: string | null;
  description: string | null;
  location: string | null;
  url: string | null;
  /** `DTSTART`. */
  start: string | null;
  /** `DTSTART` is a `DATE` (no time of day). */
  allDay: boolean;
  /** The `TZID` of `DTSTART`, as given. */
  timezone: string | null;
  status: string | null;
  organizer: ICalPerson | null;
  attendees: ICalAttendee[];
  categories: string[];
  /** The raw `RRULE` value (not expanded). */
  rrule: string | null;
  rdates: string[];
  exdates: string[];
  recurrenceId: string | null;
  geo: { latitude: number; longitude: number } | null;
  /** `CLASS` (`PUBLIC`, `PRIVATE`, `CONFIDENTIAL`). */
  class: string | null;
  created: string | null;
  lastModified: string | null;
  sequence: number | null;
}

export interface ICalEvent extends ICalItem {
  /**
   * `DTEND` (exclusive), else `DTSTART` + `DURATION`, else the end implied by
   * RFC 5545: the next day for all-day events, `start` otherwise.
   */
  end: string | null;
  /** The raw `DURATION` value. */
  duration: string | null;
  /** `TRANSP` (`OPAQUE`, `TRANSPARENT`). */
  transparency: string | null;
}

export interface ICalTodo extends ICalItem {
  due: string | null;
  completed: string | null;
  percentComplete: number | null;
  priority: number | null;
}

export type ICalJournal = ICalItem;

export interface ICalCalendar {
  prodId: string | null;
  version: string | null;
  /** `METHOD` (`PUBLISH`, `REQUEST`, ...). */
  method: string | null;
  /** `NAME` (RFC 7986) or `X-WR-CALNAME`. */
  name: string | null;
  /** `DESCRIPTION` (RFC 7986) or `X-WR-CALDESC`. */
  description: string | null;
  /** `X-WR-TIMEZONE`, else the `TZID` of the only `VTIMEZONE`. */
  timezone: string | null;
  /** `URL` or `SOURCE` (RFC 7986). */
  url: string | null;
}

export interface ICalendar {
  calendar: ICalCalendar;
  events: ICalEvent[];
  todos: ICalTodo[];
  journals: ICalJournal[];
}

// ---------------------------------------------------------------------------
// Lexing

/**
 * Removes folds (CRLF/LF followed by a space or tab) at the byte level, so a
 * fold inside a multi-byte UTF-8 sequence decodes correctly.
 */
export function unfoldBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index]!;
    if (byte === 0x0d || byte === 0x0a) {
      const next = byte === 0x0d && bytes[index + 1] === 0x0a ? index + 2 : index + 1;
      const after = bytes[next];
      if (after === 0x20 || after === 0x09) {
        index = next;
        continue;
      }
    }
    out[length++] = byte;
  }
  return out.subarray(0, length);
}

/** Splits iCalendar text into unfolded content lines (blank lines are dropped). */
export function unfoldLines(text: string): string[] {
  return text
    .replace(/^﻿/, "")
    .replace(/\r\n?|\n/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n")
    .filter((line) => line.trim() !== "");
}

/** Parses one content line: `NAME *(;PARAM=value[,value]) : value`. */
export function parseContentLine(line: string): ICalProperty | undefined {
  const nameEnd = line.search(/[;:]/);
  if (nameEnd <= 0) return undefined;
  const name = line.slice(0, nameEnd).trim().toUpperCase();
  const params: Record<string, string[]> = {};
  let index = nameEnd;
  while (line[index] === ";") {
    const equals = line.indexOf("=", index + 1);
    if (equals === -1) return undefined;
    const paramName = line
      .slice(index + 1, equals)
      .trim()
      .toUpperCase();
    const values: string[] = [];
    index = equals;
    do {
      index++;
      if (line[index] === '"') {
        const close = line.indexOf('"', index + 1);
        if (close === -1) return undefined;
        values.push(decodeParamValue(line.slice(index + 1, close)));
        index = close + 1;
      } else {
        let end = index;
        while (end < line.length && !",;:".includes(line[end]!)) end++;
        values.push(decodeParamValue(line.slice(index, end)));
        index = end;
      }
    } while (line[index] === ",");
    setOwn(params, paramName, values);
  }
  if (line[index] !== ":") return undefined;
  return { name, params, value: line.slice(index + 1) };
}

/** RFC 6868: `^n` → newline, `^^` → `^`, `^'` → `"`. */
function decodeParamValue(value: string): string {
  return value.replace(/\^([n^'])/g, (_, char: string) =>
    char === "n" ? "\n" : char === "'" ? '"' : "^",
  );
}

/**
 * Parses content lines into a component tree. Unbalanced `END` lines close
 * the nearest matching component; components left open at the end are closed.
 */
export function parseComponents(text: string): ICalComponent[] {
  const roots: ICalComponent[] = [];
  const stack: ICalComponent[] = [];
  for (const line of unfoldLines(text)) {
    const property = parseContentLine(line);
    if (!property) continue;
    if (property.name === "BEGIN") {
      const component: ICalComponent = {
        name: property.value.trim().toUpperCase(),
        properties: [],
        components: [],
      };
      (stack.at(-1)?.components ?? roots).push(component);
      stack.push(component);
    } else if (property.name === "END") {
      const name = property.value.trim().toUpperCase();
      const open = stack.findLastIndex((component) => component.name === name);
      if (open !== -1) stack.length = open;
    } else {
      stack.at(-1)?.properties.push(property);
    }
  }
  return roots;
}

// ---------------------------------------------------------------------------
// Values

/** Unescapes a TEXT value (`\\`, `\;`, `\,`, `\n`, `\N`; other escapes keep the character). */
export function unescapeText(value: string): string {
  return value.replace(/\\(.)/g, (_, char: string) => (char === "n" || char === "N" ? "\n" : char));
}

/** Splits a multi-valued TEXT value on unescaped commas, then unescapes each value. */
export function splitText(value: string, separator = ","): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === "\\") index++;
    else if (value[index] === separator) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(value.slice(start));
  return parts.map(unescapeText);
}

interface ICalTime {
  year: number;
  month: number;
  day: number;
  /** Absent for `DATE` values. */
  time?: { hours: number; minutes: number; seconds: number };
  utc: boolean;
  tzid?: string;
}

const DATE_TIME = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i;

function parseTime(value: string, params: Record<string, string[]>): ICalTime | undefined {
  const match = DATE_TIME.exec(value.trim());
  if (!match) return undefined;
  const [, year, month, day, hours, minutes, seconds, zulu] = match;
  if (
    Number(month) < 1 ||
    Number(month) > 12 ||
    Number(day) < 1 ||
    Number(day) > 31 ||
    Number(hours ?? 0) > 23 ||
    Number(minutes ?? 0) > 59 ||
    Number(seconds ?? 0) > 60
  )
    return undefined;
  const tzid = params.TZID?.[0];
  const isDate = hours === undefined || params.VALUE?.[0]?.toUpperCase() === "DATE";
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    ...(isDate
      ? {}
      : {
          time: { hours: Number(hours), minutes: Number(minutes), seconds: Number(seconds ?? 0) },
        }),
    utc: !isDate && zulu !== undefined,
    ...(tzid && !isDate && zulu === undefined ? { tzid } : {}),
  };
}

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/** Wall-clock milliseconds of a time, as if it were UTC. */
function wallMillis(time: ICalTime): number {
  const t = time.time ?? { hours: 0, minutes: 0, seconds: 0 };
  const date = new Date(0);
  date.setUTCFullYear(time.year, time.month - 1, time.day);
  date.setUTCHours(t.hours, t.minutes, t.seconds, 0);
  return date.getTime();
}

function fromWall(millis: number, template: ICalTime): ICalTime {
  const date = new Date(millis);
  return {
    ...template,
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    ...(template.time
      ? {
          time: {
            hours: date.getUTCHours(),
            minutes: date.getUTCMinutes(),
            seconds: date.getUTCSeconds(),
          },
        }
      : {}),
  };
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat | null>();

/** An `Intl` formatter for an IANA time zone name (also inside Mozilla-style `/vendor/.../Area/City` ids). */
function zoneFormatter(tzid: string): Intl.DateTimeFormat | null {
  let formatter = zoneFormatters.get(tzid);
  if (formatter !== undefined) return formatter;
  formatter = null;
  const candidates = [tzid, /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.exec(tzid)?.[1]];
  for (const candidate of candidates) {
    if (!candidate || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(candidate)) continue;
    try {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: candidate,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      });
      break;
    } catch {
      // Not a time zone this runtime knows.
    }
  }
  if (zoneFormatters.size < 100) zoneFormatters.set(tzid, formatter);
  return formatter;
}

/** The zone's UTC offset (ms) at an instant. */
function offsetAt(formatter: Intl.DateTimeFormat, utc: number): number {
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(utc))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  const date = new Date(0);
  date.setUTCFullYear(parts.year!, parts.month! - 1, parts.day!);
  date.setUTCHours(parts.hour! % 24, parts.minute!, parts.second!, 0);
  return date.getTime() - Math.floor(utc / 1000) * 1000;
}

/**
 * Converts a wall-clock time in a zone to UTC. Ambiguous times (a DST
 * fall-back) use the first occurrence; nonexistent times (a spring-forward
 * gap) use the offset before the gap (RFC 5545 §3.3.5).
 */
function zonedToUtc(wall: number, formatter: Intl.DateTimeFormat): number {
  const day = 86_400_000;
  const before = offsetAt(formatter, wall - day);
  const after = offsetAt(formatter, wall + day);
  for (const offset of before === after ? [before] : [before, after]) {
    if (offsetAt(formatter, wall - offset) === offset) return wall - offset;
  }
  return wall - before;
}

/** The instant of a time in epoch ms, when it has one (UTC, or a resolvable `TZID`). */
function instant(time: ICalTime): number | undefined {
  if (!time.time) return undefined;
  if (time.utc) return wallMillis(time);
  const formatter = time.tzid ? zoneFormatter(time.tzid) : null;
  return formatter ? zonedToUtc(wallMillis(time), formatter) : undefined;
}

function formatTime(time: ICalTime): string | null {
  const date = `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;
  if (!time.time) return date;
  const millis = instant(time);
  if (millis !== undefined) {
    return isValidTime(millis) ? new Date(millis).toISOString() : null;
  }
  const { hours, minutes, seconds } = time.time;
  return `${date}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

const DURATION = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;

/** `start` + an RFC 5545 duration: days and weeks are nominal (wall clock), hours to seconds exact. */
function addDuration(start: ICalTime, duration: string): string | null {
  const match = DURATION.exec(duration.trim());
  if (!match || match.slice(2).every((part) => part === undefined)) return null;
  const [, sign, weeks, days, hours, minutes, seconds] = match;
  const factor = sign === "-" ? -1 : 1;
  const nominal = factor * (Number(weeks ?? 0) * 7 + Number(days ?? 0)) * 86_400_000;
  const exact =
    factor * (Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0)) * 1000;
  const shifted = fromWall(wallMillis(start) + nominal, start);
  if (exact === 0) return formatTime(shifted);
  const millis = instant(shifted);
  if (millis === undefined) return formatTime(fromWall(wallMillis(shifted) + exact, shifted));
  return isValidTime(millis + exact) ? new Date(millis + exact).toISOString() : null;
}

// ---------------------------------------------------------------------------
// Normalization

/** Parses an iCalendar document. Throws a `SyntaxError` when it has no calendar components. */
export function parseICalendar(text: string): ICalendar {
  const roots = parseComponents(text);
  let calendars = roots.filter((component) => component.name === "VCALENDAR");
  if (calendars.length === 0) {
    // Bare components without a VCALENDAR wrapper.
    const items = roots.filter((component) => ITEM_COMPONENTS.has(component.name));
    if (items.length === 0) throw new SyntaxError("Not an iCalendar document: no BEGIN:VCALENDAR");
    calendars = [{ name: "VCALENDAR", properties: [], components: items }];
  }
  const result: ICalendar = {
    calendar: normalizeCalendar(calendars[0]!),
    events: [],
    todos: [],
    journals: [],
  };
  for (const calendar of calendars) {
    for (const component of calendar.components) {
      if (component.name === "VEVENT") result.events.push(normalizeEvent(component));
      else if (component.name === "VTODO") result.todos.push(normalizeTodo(component));
      else if (component.name === "VJOURNAL")
        result.journals.push(normalizeItem<ICalJournal>(component));
    }
  }
  return result;
}

const ITEM_COMPONENTS = new Set(["VEVENT", "VTODO", "VJOURNAL"]);

function first(component: ICalComponent, name: string): ICalProperty | undefined {
  return component.properties.find((property) => property.name === name);
}

function all(component: ICalComponent, name: string): ICalProperty[] {
  return component.properties.filter((property) => property.name === name);
}

function text(component: ICalComponent, ...names: string[]): string | null {
  for (const name of names) {
    const property = first(component, name);
    if (property) return unescapeText(property.value);
  }
  return null;
}

function raw(component: ICalComponent, ...names: string[]): string | null {
  for (const name of names) {
    const value = first(component, name)?.value.trim();
    if (value) return value;
  }
  return null;
}

function upper(component: ICalComponent, name: string): string | null {
  return text(component, name)?.trim().toUpperCase() || null;
}

function integer(component: ICalComponent, name: string): number | null {
  const value = raw(component, name);
  return value !== null && /^[+-]?\d+$/.test(value) ? Number(value) : null;
}

function time(component: ICalComponent, name: string): ICalTime | undefined {
  const property = first(component, name);
  return property ? parseTime(property.value, property.params) : undefined;
}

function date(component: ICalComponent, name: string): string | null {
  const value = time(component, name);
  return value ? formatTime(value) : null;
}

/** Every value of a (possibly repeated) date-list property such as `EXDATE` or `RDATE`. */
function dates(component: ICalComponent, name: string): string[] {
  return all(component, name).flatMap((property) =>
    property.value.split(",").flatMap((value) => {
      const parsed = parseTime(value, property.params);
      // PERIOD values (`start/end`) and anything unparsable are kept as given.
      const formatted = parsed ? formatTime(parsed) : value.trim();
      return formatted ? [formatted] : [];
    }),
  );
}

function person(property: ICalProperty): ICalPerson {
  const mailto = /^\s*mailto:(.*)$/i.exec(property.value)?.[1]?.trim();
  return {
    name: property.params.CN?.[0] ?? null,
    email: mailto ? mailto : null,
  };
}

function attendee(property: ICalProperty): ICalAttendee {
  const rsvp = property.params.RSVP?.[0]?.toUpperCase();
  return {
    ...person(property),
    role: property.params.ROLE?.[0]?.toUpperCase() ?? null,
    status: property.params.PARTSTAT?.[0]?.toUpperCase() ?? null,
    rsvp: rsvp === "TRUE" ? true : rsvp === "FALSE" ? false : null,
  };
}

/**
 * The properties shared by events, to-dos, and journal entries. `timing`
 * (end, due, ...) is placed after `start`, and `extra` at the end.
 */
function normalizeItem<T extends ICalItem>(
  component: ICalComponent,
  timing: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): T {
  const start = time(component, "DTSTART");
  const organizer = first(component, "ORGANIZER");
  const geo = raw(component, "GEO")
    ?.split(/[;,]/)
    .map((part) => Number(part.trim()));
  const item: ICalItem = {
    uid: text(component, "UID"),
    summary: text(component, "SUMMARY"),
    description: text(component, "DESCRIPTION"),
    location: text(component, "LOCATION"),
    url: raw(component, "URL"),
    start: start ? formatTime(start) : null,
    ...timing,
    allDay: start !== undefined && !start.time,
    timezone: start?.tzid ?? null,
    status: upper(component, "STATUS"),
    organizer: organizer ? person(organizer) : null,
    attendees: all(component, "ATTENDEE").map(attendee),
    categories: all(component, "CATEGORIES")
      .flatMap((property) => splitText(property.value))
      .map((category) => category.trim())
      .filter((category) => category !== ""),
    rrule: raw(component, "RRULE"),
    rdates: dates(component, "RDATE"),
    exdates: dates(component, "EXDATE"),
    recurrenceId: date(component, "RECURRENCE-ID"),
    geo:
      geo?.length === 2 && geo.every((part) => Number.isFinite(part))
        ? { latitude: geo[0]!, longitude: geo[1]! }
        : null,
    class: upper(component, "CLASS"),
    created: date(component, "CREATED"),
    lastModified: date(component, "LAST-MODIFIED"),
    sequence: integer(component, "SEQUENCE"),
  };
  return { ...item, ...extra } as T;
}

function normalizeEvent(component: ICalComponent): ICalEvent {
  const start = time(component, "DTSTART");
  const duration = raw(component, "DURATION");
  let end = date(component, "DTEND");
  if (end === null && start) {
    if (duration) end = addDuration(start, duration);
    // RFC 5545 §3.6.1: an all-day event lasts one day; otherwise it ends when it starts.
    else end = start.time ? formatTime(start) : addDuration(start, "P1D");
  }
  return normalizeItem<ICalEvent>(
    component,
    { end, duration },
    { transparency: upper(component, "TRANSP") },
  );
}

function normalizeTodo(component: ICalComponent): ICalTodo {
  return normalizeItem<ICalTodo>(
    component,
    { due: date(component, "DUE"), completed: date(component, "COMPLETED") },
    {
      percentComplete: integer(component, "PERCENT-COMPLETE"),
      priority: integer(component, "PRIORITY"),
    },
  );
}

function normalizeCalendar(component: ICalComponent): ICalCalendar {
  const zones = component.components
    .filter((child) => child.name === "VTIMEZONE")
    .map((child) => text(child, "TZID"))
    .filter((tzid): tzid is string => tzid !== null);
  return {
    prodId: text(component, "PRODID"),
    version: raw(component, "VERSION"),
    method: upper(component, "METHOD"),
    name: text(component, "NAME", "X-WR-CALNAME"),
    description: text(component, "DESCRIPTION", "X-WR-CALDESC"),
    timezone: text(component, "X-WR-TIMEZONE") ?? (zones.length === 1 ? zones[0]! : null),
    url: raw(component, "URL", "SOURCE"),
  };
}
