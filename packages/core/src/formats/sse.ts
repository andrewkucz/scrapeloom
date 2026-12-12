/**
 * Server-sent events: `text/event-stream` parsing per the WHATWG HTML
 * standard ("Server-sent events", event stream interpretation), plus
 * newline-delimited JSON streams, which many streaming APIs use instead.
 *
 * - The stream is UTF-8; one leading BOM is ignored.
 * - Lines end with CRLF, LF, or CR (also when split across chunks).
 * - `:` lines are comments; `field: value` loses one leading space.
 * - `event`, `data` (joined with LF), `id` (ignored if it contains NUL, and
 *   kept across events as the last event ID), and `retry` (ASCII digits only)
 *   are read; other fields are ignored.
 * - A blank line dispatches the event when the data buffer is not empty.
 *
 * One deliberate deviation: when a *complete* body ends without the final
 * blank line, the pending event is still dispatched (browsers drop it). When
 * reading was cut short (timeout, size cap, connection error), it is dropped.
 */
import type { JsonValue } from "../types/json.ts";

/** A dispatched event, normalized. */
export interface ServerSentEvent {
  /** The last event ID (`MessageEvent.lastEventId`), when not empty. */
  id?: string;
  /** The event type; `message` when the stream gave none. */
  event: string;
  /** The data (lines joined with `\n`), JSON-parsed per the `data` option. */
  data: JsonValue;
  /** The reconnection time in milliseconds, when this event's block set one. */
  retry?: number;
}

export interface EventStreamOptions {
  /** `auto` (default): NDJSON media types → `ndjson`, anything else → `event-stream`. */
  format?: "auto" | "event-stream" | "ndjson";
  /**
   * `auto` (default) parses data that is a JSON object or array (any JSON value
   * in NDJSON) and keeps the rest as text; `json` parses every event; `text` none.
   */
  data?: "auto" | "json" | "text";
  /** Stop after this many events. */
  maxEvents?: number;
  /** Stop after the first event of this type (or of any of these types), including it. */
  until?: string | string[];
  /** A data value that ends the stream and is not returned. Default `"[DONE]"`; `false` disables. */
  done?: string | false;
}

interface RawEvent {
  id: string;
  event: string;
  data: string;
  retry?: number;
}

/** Splits text into lines on CRLF, LF, or CR, across chunk boundaries. */
class LineSplitter {
  #partial = "";
  #skipLineFeed = false;
  #started = false;

  /** Returns the complete lines in `chunk` (the rest is kept for the next call). */
  push(chunk: string): string[] {
    let text = chunk;
    if (!this.#started && text !== "") {
      this.#started = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    if (this.#skipLineFeed && text !== "") {
      this.#skipLineFeed = false;
      if (text.charCodeAt(0) === 10) text = text.slice(1);
    }
    const lines: string[] = [];
    const buffer = this.#partial + text;
    let start = 0;
    for (let index = this.#partial.length; index < buffer.length; index++) {
      const code = buffer.charCodeAt(index);
      if (code !== 10 && code !== 13) continue;
      lines.push(buffer.slice(start, index));
      if (code === 13) {
        if (index + 1 === buffer.length) this.#skipLineFeed = true;
        else if (buffer.charCodeAt(index + 1) === 10) index++;
      }
      start = index + 1;
    }
    this.#partial = buffer.slice(start);
    return lines;
  }

  /** The unterminated last line, if any. */
  rest(): string | undefined {
    return this.#partial === "" ? undefined : this.#partial;
  }
}

/** Incremental `text/event-stream` parser (WHATWG HTML event stream interpretation). */
export class EventStreamParser {
  readonly #lines = new LineSplitter();
  #data = "";
  #event = "";
  #lastEventId = "";
  #retry: number | undefined;

  /** Feeds decoded text; returns the events dispatched by it. */
  push(text: string): RawEvent[] {
    const events: RawEvent[] = [];
    for (const line of this.#lines.push(text)) this.#line(line, events);
    return events;
  }

  /**
   * Ends the stream. Returns the pending event of an unterminated last block
   * (the caller decides whether to keep it), processing an unterminated last line.
   */
  end(): RawEvent | undefined {
    const events: RawEvent[] = [];
    const rest = this.#lines.rest();
    if (rest !== undefined) this.#line(rest, events);
    this.#line("", events);
    return events[0];
  }

  #line(line: string, events: RawEvent[]): void {
    if (line === "") {
      if (this.#data !== "") {
        events.push({
          id: this.#lastEventId,
          event: this.#event || "message",
          data: this.#data.slice(0, -1),
          ...(this.#retry === undefined ? {} : { retry: this.#retry }),
        });
      }
      this.#data = "";
      this.#event = "";
      this.#retry = undefined;
      return;
    }
    if (line.charCodeAt(0) === 58 /* : */) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.charCodeAt(0) === 32) value = value.slice(1);
    switch (field) {
      case "event":
        this.#event = value;
        break;
      case "data":
        this.#data += `${value}\n`;
        break;
      case "id":
        if (!value.includes("\0")) this.#lastEventId = value;
        break;
      case "retry":
        if (/^\d+$/.test(value)) this.#retry = Number(value);
        break;
      default:
      // Unknown fields are ignored.
    }
  }
}

/** Incremental NDJSON parser: each non-blank line is one `message` event. */
class NdjsonParser {
  readonly #lines = new LineSplitter();

  push(text: string): RawEvent[] {
    return this.#lines.push(text).flatMap((line) => lineEvent(line));
  }

  end(): RawEvent | undefined {
    const rest = this.#lines.rest();
    return rest === undefined ? undefined : lineEvent(rest)[0];
  }
}

function lineEvent(line: string): RawEvent[] {
  // RFC 7464 JSON text sequences prefix each record with RS (U+001E).
  // oxlint-disable-next-line no-control-regex
  const data = line.replace(/^\u001e/, "").trim();
  return data === "" ? [] : [{ id: "", event: "message", data }];
}

const NDJSON_MEDIA_TYPES = /^application\/(?:x-)?(?:ndjson|jsonl|jsonlines|json-seq)$/;

/** The wire format for a response: NDJSON media types are NDJSON in `auto` mode. */
export function resolveStreamFormat(
  format: EventStreamOptions["format"],
  mediaType: string,
): "event-stream" | "ndjson" {
  if (format === "event-stream" || format === "ndjson") return format;
  return NDJSON_MEDIA_TYPES.test(mediaType) ? "ndjson" : "event-stream";
}

/** Applies `done`, `until`, and `maxEvents`, in that order, to dispatched events. */
class EventLimiter {
  readonly #until: ReadonlySet<string>;
  readonly #done: string | false;
  readonly #maxEvents: number;
  count = 0;
  /** Why the stream stopped before its end, once it has. */
  stopped: string | undefined;

  constructor(options: EventStreamOptions) {
    const until = options.until;
    this.#until = new Set(until === undefined ? [] : Array.isArray(until) ? until : [until]);
    this.#done = options.done ?? "[DONE]";
    this.#maxEvents = options.maxEvents ?? Number.POSITIVE_INFINITY;
  }

  /** Whether to keep `event`; afterwards, `stopped` says whether to stop reading. */
  accept(event: RawEvent): boolean {
    if (this.stopped !== undefined) return false;
    if (this.#done !== false && event.data === this.#done) {
      this.stopped = `received the ${JSON.stringify(this.#done)} sentinel`;
      return false;
    }
    if (this.count >= this.#maxEvents) {
      this.stopped = `reached maxEvents (${this.#maxEvents})`;
      return false;
    }
    this.count++;
    if (this.#until.has(event.event)) this.stopped = `received a "${event.event}" event`;
    else if (this.count >= this.#maxEvents) this.stopped = `reached maxEvents (${this.#maxEvents})`;
    return true;
  }
}

function createParser(format: "event-stream" | "ndjson"): EventStreamParser | NdjsonParser {
  return format === "ndjson" ? new NdjsonParser() : new EventStreamParser();
}

/**
 * Watches a streamed body chunk by chunk and reports when the stop
 * conditions (`done`, `until`, `maxEvents`) are met, so reading can stop
 * before the server closes the stream.
 */
export function createEventStreamWatcher(
  options: EventStreamOptions,
  mediaType: string,
): { push(chunk: Uint8Array): boolean } {
  const decoder = new TextDecoder("utf-8");
  const parser = createParser(resolveStreamFormat(options.format, mediaType));
  const limiter = new EventLimiter(options);
  return {
    push(chunk) {
      for (const event of parser.push(decoder.decode(chunk, { stream: true }))) {
        limiter.accept(event);
        if (limiter.stopped !== undefined) return true;
      }
      return false;
    },
  };
}

export interface EventStreamResult {
  events: ServerSentEvent[];
  /** Why reading stopped before the end of the stream (`done`, `until`, `maxEvents`). */
  stopped?: string;
  /** A last event without the terminating blank line was dispatched anyway. */
  unterminated?: boolean;
}

/**
 * Parses a whole event stream (or NDJSON stream) into normalized events.
 * `complete: false` means the body was cut short: a pending last event is dropped.
 */
export function parseEventStream(
  text: string,
  options: EventStreamOptions & { format: "event-stream" | "ndjson" },
  complete = true,
): EventStreamResult {
  const parser = createParser(options.format);
  const limiter = new EventLimiter(options);
  const dataMode = options.data ?? "auto";
  const ndjson = options.format === "ndjson";
  const events: ServerSentEvent[] = [];
  const add = (raw: RawEvent) => {
    if (!limiter.accept(raw)) return;
    events.push({
      ...(raw.id === "" ? {} : { id: raw.id }),
      event: raw.event,
      data: decodeData(raw.data, dataMode, ndjson, events.length),
      ...(raw.retry === undefined ? {} : { retry: raw.retry }),
    });
  };
  for (const raw of parser.push(text)) {
    add(raw);
    if (limiter.stopped !== undefined) break;
  }
  let unterminated = false;
  if (limiter.stopped === undefined && complete) {
    const pending = parser.end();
    if (pending) {
      unterminated = options.format === "event-stream";
      add(pending);
    }
  }
  return {
    events,
    ...(limiter.stopped === undefined ? {} : { stopped: limiter.stopped }),
    ...(unterminated ? { unterminated } : {}),
  };
}

/**
 * `auto` parses event-stream data that looks like a JSON object or array, and
 * any NDJSON line; values that fail to parse stay text. `json` must parse.
 */
function decodeData(
  data: string,
  mode: "auto" | "json" | "text",
  ndjson: boolean,
  index: number,
): JsonValue {
  if (mode === "text") return data;
  if (mode === "auto" && !ndjson && !/^\s*[[{]/.test(data)) return data;
  try {
    return JSON.parse(data) as JsonValue;
  } catch (cause) {
    if (mode === "auto") return data;
    throw new SyntaxError(
      `Event ${index} data is not JSON (${cause instanceof Error ? cause.message : String(cause)}): ${JSON.stringify(data.length > 80 ? `${data.slice(0, 79)}…` : data)}`,
    );
  }
}
