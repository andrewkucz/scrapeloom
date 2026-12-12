import { describe, expect, test } from "vite-plus/test";
import {
  EventStreamParser,
  createEventStreamWatcher,
  parseEventStream,
  resolveStreamFormat,
} from "../src/formats/sse.ts";
import {
  inspect,
  run,
  runWithReport,
  type ScraperDefinition,
  validateDefinition,
} from "../src/index.ts";
import { recordFetch, replayFetch } from "../src/testing/index.ts";
import { failure, fixtureFetch, json, text } from "./helpers.ts";

const def = (definition: Omit<ScraperDefinition, "name" | "example">): ScraperDefinition =>
  ({ name: "test", example: null, ...definition }) as ScraperDefinition;

const events = (body: string, options: Parameters<typeof parseEventStream>[1] | object = {}) =>
  parseEventStream(body, { format: "event-stream", ...options }).events;

describe("event stream parsing (WHATWG)", () => {
  test("fields, multi-line data, comments, and event types", () => {
    const body = [
      ": a comment, ignored",
      "event: update",
      "data: first line",
      "data:second line",
      "data:  two spaces keep one",
      "",
      "data",
      "",
      "unknown: field is ignored",
      'data: {"n":1}',
      "",
      "",
    ].join("\n");
    expect(events(body)).toEqual([
      { event: "update", data: "first line\nsecond line\n two spaces keep one" },
      { event: "message", data: "" },
      { event: "message", data: { n: 1 } },
    ]);
  });

  test("blocks without data dispatch nothing and reset the event type", () => {
    expect(events("event: ping\n\nevent: x\nid: 1\n\ndata: a\n\n")).toEqual([
      { id: "1", event: "message", data: "a" },
    ]);
  });

  test("the last event ID persists, resets when empty, and ignores NUL", () => {
    expect(events("id: 7\ndata: a\n\ndata: b\n\nid: 8\u0000\ndata: c\n\nid\ndata: d\n\n")).toEqual([
      { id: "7", event: "message", data: "a" },
      { id: "7", event: "message", data: "b" },
      { id: "7", event: "message", data: "c" },
      { event: "message", data: "d" },
    ]);
  });

  test("retry is read from ASCII digits only and belongs to its block", () => {
    expect(
      events("retry: 3000\ndata: a\n\nretry: 1.5\ndata: b\n\nretry: 10\n\ndata: c\n\n"),
    ).toEqual([
      { event: "message", data: "a", retry: 3000 },
      { event: "message", data: "b" },
      { event: "message", data: "c" },
    ]);
  });

  test("CRLF, LF, and CR line endings, and a leading BOM", () => {
    const expected = [
      { event: "a", data: "1\n2" },
      { event: "message", data: "3" },
    ];
    for (const newline of ["\r\n", "\n", "\r"]) {
      const body = ["﻿event: a", "data: 1", "data: 2", "", "data: 3", "", ""].join(newline);
      expect(events(body)).toEqual(expected);
    }
  });

  test("lines and CRLF pairs split across chunks", () => {
    const parser = new EventStreamParser();
    const dispatched = [
      ...parser.push("da"),
      ...parser.push("ta: hel"),
      ...parser.push("lo\r"),
      ...parser.push("\n\r"),
      ...parser.push("\ndata: x\r"),
      ...parser.push("\r"),
    ];
    expect(dispatched.map((event) => event.data)).toEqual(["hello", "x"]);
    expect(parser.end()).toBeUndefined();
  });

  test("a missing trailing blank line keeps the last event of a complete body only", () => {
    const body = "data: a\n\ndata: b";
    expect(parseEventStream(body, { format: "event-stream" })).toEqual({
      events: [
        { event: "message", data: "a" },
        { event: "message", data: "b" },
      ],
      unterminated: true,
    });
    expect(parseEventStream(body, { format: "event-stream" }, false)).toEqual({
      events: [{ event: "message", data: "a" }],
    });
  });

  test("data modes", () => {
    const body = 'data: {"a":1}\n\ndata: [1,2]\n\ndata: 42\n\ndata: {broken\n\n';
    expect(events(body).map((event) => event.data)).toEqual([{ a: 1 }, [1, 2], "42", "{broken"]);
    expect(events(body, { data: "text" }).map((event) => event.data)).toEqual([
      '{"a":1}',
      "[1,2]",
      "42",
      "{broken",
    ]);
    expect(() => events(body, { data: "json" })).toThrow(/Event 3 data is not JSON/);
    expect(events('data: "s"\n\ndata: 42\n\n', { data: "json" }).map((e) => e.data)).toEqual([
      "s",
      42,
    ]);
  });

  test("done sentinel, until, and maxEvents", () => {
    const body = "data: 1\n\nevent: stop\ndata: 2\n\ndata: [DONE]\n\ndata: 3\n\n";
    expect(parseEventStream(body, { format: "event-stream" })).toEqual({
      events: [
        { event: "message", data: "1" },
        { event: "stop", data: "2" },
      ],
      stopped: 'received the "[DONE]" sentinel',
    });
    expect(parseEventStream(body, { format: "event-stream", done: false }).events).toHaveLength(4);
    expect(parseEventStream(body, { format: "event-stream", until: ["x", "stop"] })).toEqual({
      events: [
        { event: "message", data: "1" },
        { event: "stop", data: "2" },
      ],
      stopped: 'received a "stop" event',
    });
    expect(parseEventStream(body, { format: "event-stream", maxEvents: 1 })).toEqual({
      events: [{ event: "message", data: "1" }],
      stopped: "reached maxEvents (1)",
    });
  });

  test("NDJSON streams", () => {
    expect(resolveStreamFormat("auto", "application/x-ndjson")).toBe("ndjson");
    expect(resolveStreamFormat(undefined, "application/jsonl")).toBe("ndjson");
    expect(resolveStreamFormat("auto", "text/event-stream")).toBe("event-stream");
    expect(resolveStreamFormat("ndjson", "text/plain")).toBe("ndjson");
    const body = '{"a":1}\r\n\n\u001e{"a":2}\n42\nnot json\n"last"';
    expect(parseEventStream(body, { format: "ndjson" })).toEqual({
      events: [
        { event: "message", data: { a: 1 } },
        { event: "message", data: { a: 2 } },
        { event: "message", data: 42 },
        { event: "message", data: "not json" },
        { event: "message", data: "last" },
      ],
    });
    expect(() => parseEventStream(body, { format: "ndjson", data: "json" })).toThrow(/Event 3/);
  });

  test("the watcher stops at the stop conditions, across chunk and UTF-8 boundaries", () => {
    const bytes = new TextEncoder().encode("data: é1\n\ndata: é2\n\ndata: é3\n\n");
    const watcher = createEventStreamWatcher({ maxEvents: 2 }, "text/event-stream");
    const stops = [...bytes].map((byte) => watcher.push(new Uint8Array([byte])));
    expect(stops.indexOf(true)).toBe("data: é1\n\ndata: é2\n\n".length + 1);
    const done = createEventStreamWatcher({}, "text/event-stream");
    expect(done.push(new TextEncoder().encode("data: a\n\n"))).toBe(false);
    expect(done.push(new TextEncoder().encode("data: [DONE]\n\n"))).toBe(true);
  });
});

/** A response whose body never ends: it sends `chunks`, then stays open. */
function openStream(chunks: string[], onCancel?: () => void): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
    },
    cancel() {
      onCancel?.();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

describe("sse sources", () => {
  const url = "https://api.example/stream";

  test("parse a stream and send the event-stream Accept header", async () => {
    const { fetch, calls } = fixtureFetch({
      [url]: text(
        'event: tick\ndata: {"n":1}\n\nevent: tick\ndata: {"n":2}\n\n',
        "text/event-stream",
      ),
    });
    const result = await run(
      def({ source: { type: "sse", url }, extract: { jsonata: "data.n" } }),
      {
        fetch,
      },
    );
    expect(result).toEqual([1, 2]);
    expect(calls[0]!.headers.get("accept")).toMatch(/^text\/event-stream/);
  });

  test("POST a JSON body to an AI-style streaming endpoint", async () => {
    const chunk = (content: string) =>
      `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
    const { fetch, calls } = fixtureFetch({
      "https://llm.example/v1/chat/completions": text(
        `${chunk("Hel")}: keep-alive\n\n${chunk("lo")}data: [DONE]\n\n`,
        "text/event-stream; charset=utf-8",
      ),
    });
    const { data, diagnostics } = await runWithReport(
      def({
        inputs: { type: "object", properties: { prompt: { type: "string" } } },
        source: {
          type: "sse",
          url: "https://llm.example/v1/chat/completions",
          request: {
            headers: { Authorization: { jsonata: "'Bearer ' & $inputs.key" } },
            body: {
              type: "json",
              jsonata:
                "{ 'model': 'small', 'stream': true, 'messages': [{ 'role': 'user', 'content': prompt }] }",
            },
          },
        },
        extract: { jsonata: "$join(data.choices[0].delta.content)" },
      }),
      { fetch, inputs: { prompt: "Hi", key: "secret" } },
    );
    expect(data).toBe("Hello");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer secret");
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      model: "small",
      stream: true,
      messages: [{ role: "user", content: "Hi" }],
    });
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: "STREAM_STOPPED", level: "info" }),
    );
  });

  test("a stream that never ends stops at maxEvents and closes the connection", async () => {
    let cancelled = false;
    const { fetch } = fixtureFetch({
      [url]: () =>
        openStream(["data: 1\n\ndata: 2\n", "\ndata: 3\n\n"], () => {
          cancelled = true;
        }),
    });
    const { data, diagnostics } = await runWithReport(
      def({ source: { type: "sse", url, maxEvents: 2 }, extract: { jsonata: "[data]" } }),
      { fetch },
    );
    expect(data).toEqual(["1", "2"]);
    expect(cancelled).toBe(true);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "STREAM_STOPPED",
        message: expect.stringContaining("after 2 event(s): reached maxEvents (2)"),
      }),
    );
  });

  test("until stops after the named event (included)", async () => {
    const { fetch } = fixtureFetch({
      [url]: () =>
        openStream([
          "event: message_start\ndata: {}\n\n",
          'event: content_block_delta\ndata: {"delta":{"text":"Hi"}}\n\n',
          "event: message_stop\ndata: {}\n\n",
        ]),
    });
    const result = await run(
      def({ source: { type: "sse", url, until: "message_stop" }, extract: { jsonata: "[event]" } }),
      { fetch },
    );
    expect(result).toEqual(["message_start", "content_block_delta", "message_stop"]);
  });

  test("the request timeout ends an open stream with the events received so far", async () => {
    const { fetch } = fixtureFetch({
      [url]: () => openStream(["data: 1\n\ndata: 2\n\ndata: partial"]),
    });
    const { data, diagnostics, requests } = await runWithReport(
      def({
        source: { type: "sse", url, request: { timeout: 100 } },
        extract: { jsonata: "[data]" },
      }),
      { fetch },
    );
    expect(data).toEqual(["1", "2"]);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "STREAM_INCOMPLETE",
        level: "warning",
        message: expect.stringContaining("the request timeout (100ms) elapsed"),
      }),
    );
    expect(requests[0]).toMatchObject({ status: 200 });
  });

  test("cancelling the run still aborts a stream", async () => {
    const controller = new AbortController();
    const { fetch } = fixtureFetch({
      [url]: () => {
        setTimeout(() => controller.abort(new Error("stop")), 20);
        return openStream(["data: 1\n\n"]);
      },
    });
    const error = await failure(
      run(def({ source: { type: "sse", url, request: { timeout: 0 } }, extract: {} }), {
        fetch,
        fetchOptions: { signal: controller.signal },
      }),
    );
    expect(error.code).toBe("ABORTED");
  });

  test("NDJSON streams are detected from the media type", async () => {
    const { fetch } = fixtureFetch({
      [url]: text(
        '{"response":"Hel","done":false}\n{"response":"lo","done":true}\n',
        "application/x-ndjson",
      ),
    });
    const result = await run(
      def({ source: { type: "sse", url }, extract: { jsonata: "$join(data.response)" } }),
      { fetch },
    );
    expect(result).toBe("Hello");
  });

  test("JSON or HTML responses fail in auto mode unless the format is explicit", async () => {
    const { fetch } = fixtureFetch({
      [url]: json({ error: { message: "model not found" } }),
      "https://api.example/plain": text("data: ok\n\n", "application/json"),
    });
    const error = await failure(run(def({ source: { type: "sse", url }, extract: {} }), { fetch }));
    expect(error).toMatchObject({ code: "UNSUPPORTED_CONTENT_TYPE", sourceType: "sse" });
    expect(error.message).toContain("model not found");
    expect(
      await run(
        def({
          source: { type: "sse", url: "https://api.example/plain", format: "event-stream" },
          extract: { path: "/0/data" },
        }),
        { fetch },
      ),
    ).toBe("ok");
  });

  test("HTTP errors are read whole and fail as usual", async () => {
    const { fetch } = fixtureFetch({ [url]: { status: 500, body: "boom" } });
    const error = await failure(run(def({ source: { type: "sse", url }, extract: {} }), { fetch }));
    expect(error.code).toBe("HTTP_ERROR");
  });

  test("json data mode failures are PARSE_FAILED", async () => {
    const { fetch } = fixtureFetch({ [url]: text("data: nope\n\n", "text/event-stream") });
    const error = await failure(
      run(def({ source: { type: "sse", url, data: "json" }, extract: {} }), { fetch }),
    );
    expect(error).toMatchObject({ code: "PARSE_FAILED", sourceType: "sse" });
  });

  test("follow into a stream", async () => {
    const { fetch } = fixtureFetch({
      "https://api.example/jobs/1": json({ events: "/jobs/1/events" }),
      "https://api.example/jobs/1/events": text(
        "event: progress\ndata: 50\n\nevent: progress\ndata: 100\n\n",
        "text/event-stream",
      ),
    });
    const result = await run(
      def({
        source: { type: "json", url: "https://api.example/jobs/1" },
        extract: {
          follow: { type: "sse", url: { path: "/events" }, data: "json" },
          extract: { jsonata: "$max(data)" },
        },
      }),
      { fetch },
    );
    expect(result).toBe(100);
  });

  test("recordFetch records what was read of an open stream, and replays it", async () => {
    const { fetch } = fixtureFetch({ [url]: () => openStream(["data: 1\n\ndata: 2\n\n"]) });
    const recorder = recordFetch(fetch);
    const definition = def({
      source: { type: "sse", url, maxEvents: 2 },
      extract: { jsonata: "[data]" },
    });
    expect(await run(definition, { fetch: recorder.fetch })).toEqual(["1", "2"]);
    const fixtures = recorder.fixtures();
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]!.response.body).toBe("data: 1\n\ndata: 2\n\n");
    expect(await run(definition, { fetch: replayFetch(fixtures) })).toEqual(["1", "2"]);
  });

  test("inspect detects event streams", async () => {
    const report = await inspect({
      content: 'data: {"n":1}\n\n',
      url: "https://api.example/stream",
      contentType: "text/event-stream",
    });
    expect(report.format).toBe("sse");
    expect(report.suggestions[0]!.definition).toMatchObject({
      source: { type: "sse", url: "https://api.example/stream" },
      example: [{ event: "message", data: { n: 1 } }],
    });
  });

  test("validation", () => {
    const issues = validateDefinition(
      def({
        source: {
          type: "sse",
          url,
          format: "sse",
          data: "yaml",
          maxEvents: 0,
          until: [],
          done: 1,
          delimiter: ",",
        } as never,
        extract: {},
      }),
    ).map((issue) => issue.pointer);
    expect(issues).toEqual(
      expect.arrayContaining([
        "/source/format",
        "/source/data",
        "/source/maxEvents",
        "/source/until",
        "/source/done",
        "/source/delimiter",
      ]),
    );
    expect(
      validateDefinition(
        def({
          source: {
            type: "sse",
            url,
            format: "ndjson",
            data: "text",
            maxEvents: 5,
            until: "end",
            done: false,
          },
          extract: {},
        }),
      ),
    ).toEqual([]);
  });
});
