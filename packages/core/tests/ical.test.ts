import { describe, expect, test } from "vite-plus/test";
import {
  parseComponents,
  parseContentLine,
  parseICalendar,
  splitText,
  unescapeText,
  unfoldBytes,
  unfoldLines,
} from "../src/formats/ical.ts";
import { inspect, run, type ScraperDefinition, validateDefinition } from "../src/index.ts";
import { failure, fixtureFetch, html, text } from "./helpers.ts";

const def = (definition: Omit<ScraperDefinition, "name" | "example">): ScraperDefinition =>
  ({ name: "test", example: null, ...definition }) as ScraperDefinition;

const calendar = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR", ""].join("\r\n");

const event = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];

describe("iCalendar lexing (RFC 5545)", () => {
  test("unfolds CRLF, LF, and CR folds with a space or a tab", () => {
    expect(unfoldLines("A:one\r\n  two\r\nB:x\n\ty\rC:z\r\n\r\n")).toEqual([
      "A:one two",
      "B:xy",
      "C:z",
    ]);
    expect(unfoldLines("﻿A:1")).toEqual(["A:1"]);
  });

  test("unfolds at the byte level, repairing folds inside UTF-8 sequences", () => {
    const bytes = new TextEncoder().encode("SUMMARY:Café");
    // Fold between the two bytes of "é" (0xC3 0xA9).
    const folded = new Uint8Array([...bytes.subarray(0, -1), 0x0d, 0x0a, 0x20, bytes.at(-1)!]);
    expect(new TextDecoder().decode(unfoldBytes(folded))).toBe("SUMMARY:Café");
    expect(new TextDecoder().decode(unfoldBytes(new TextEncoder().encode("A:1\nB:2\r\n\tc")))).toBe(
      "A:1\nB:2c",
    );
  });

  test("content lines: case-insensitive names, quoted and multi-valued parameters, RFC 6868", () => {
    expect(
      parseContentLine(
        'attendee;cn="Doe; Jane: PhD";Member="mailto:a@x","mailto:b@x";x-note=say ^\'hi^\'^nbye ^^:mailto:jane@x.example',
      ),
    ).toEqual({
      name: "ATTENDEE",
      params: {
        CN: ["Doe; Jane: PhD"],
        MEMBER: ["mailto:a@x", "mailto:b@x"],
        "X-NOTE": ['say "hi"\nbye ^'],
      },
      value: "mailto:jane@x.example",
    });
    expect(parseContentLine("URL:https://x.example/a?b=c:d")).toEqual({
      name: "URL",
      params: {},
      value: "https://x.example/a?b=c:d",
    });
    expect(parseContentLine("no colon here")).toBeUndefined();
    expect(parseContentLine('X;P="unterminated:v')).toBeUndefined();
  });

  test("text escapes and multi-valued text", () => {
    expect(unescapeText("a\\, b\\; c\\\\d\\ne\\Nf")).toBe("a, b; c\\d\ne\nf");
    expect(splitText("one,two\\, three,four\\\\,five")).toEqual([
      "one",
      "two, three",
      "four\\",
      "five",
    ]);
  });

  test("component nesting is tolerant of missing and stray END lines", () => {
    const [root] = parseComponents(
      "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:1\nBEGIN:VALARM\nACTION:DISPLAY\nEND:VEVENT\nEND:VTODO\nBEGIN:VEVENT\nUID:2\n",
    );
    expect(root!.components.map((component) => component.name)).toEqual(["VEVENT", "VEVENT"]);
    expect(root!.components[0]!.components[0]!.name).toBe("VALARM");
  });
});

describe("iCalendar normalization", () => {
  test("calendar properties and a complete event", () => {
    const parsed = parseICalendar(
      calendar(
        "PRODID:-//Example Corp//Calendar 1.0//EN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:Team\\, events",
        "X-WR-CALDESC:Everything we do",
        "X-WR-TIMEZONE:Europe/Berlin",
        ...event(
          "UID:evt-1@example.com",
          "DTSTAMP:20240501T120000Z",
          "DTSTART:20240510T080000Z",
          "DTEND:20240510T093000Z",
          "SUMMARY:Planning\\; Q3",
          "DESCRIPTION:Line one\\nLine two with a comma\\, here",
          "LOCATION:Room 1",
          "URL:https://example.com/e/1",
          "STATUS:confirmed",
          "CLASS:PUBLIC",
          "TRANSP:OPAQUE",
          "ORGANIZER;CN=Ann Lee:MAILTO:ann@example.com",
          "ATTENDEE;CN=Bo;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:bo@example.com",
          "ATTENDEE:urn:uuid:1234",
          "CATEGORIES:Work,Planning\\, quarterly",
          "CATEGORIES:Team",
          "GEO:52.52;13.405",
          "CREATED:20240401T100000Z",
          "LAST-MODIFIED:20240402T100000Z",
          "SEQUENCE:2",
          "BEGIN:VALARM",
          "ACTION:DISPLAY",
          "TRIGGER:-PT15M",
          "END:VALARM",
        ),
      ),
    );
    expect(parsed.calendar).toEqual({
      prodId: "-//Example Corp//Calendar 1.0//EN",
      version: "2.0",
      method: "PUBLISH",
      name: "Team, events",
      description: "Everything we do",
      timezone: "Europe/Berlin",
      url: null,
    });
    expect(parsed.events).toEqual([
      {
        uid: "evt-1@example.com",
        summary: "Planning; Q3",
        description: "Line one\nLine two with a comma, here",
        location: "Room 1",
        url: "https://example.com/e/1",
        start: "2024-05-10T08:00:00.000Z",
        end: "2024-05-10T09:30:00.000Z",
        duration: null,
        allDay: false,
        timezone: null,
        status: "CONFIRMED",
        organizer: { name: "Ann Lee", email: "ann@example.com" },
        attendees: [
          {
            name: "Bo",
            email: "bo@example.com",
            role: "REQ-PARTICIPANT",
            status: "ACCEPTED",
            rsvp: true,
          },
          { name: null, email: null, role: null, status: null, rsvp: null },
        ],
        categories: ["Work", "Planning, quarterly", "Team"],
        rrule: null,
        rdates: [],
        exdates: [],
        recurrenceId: null,
        geo: { latitude: 52.52, longitude: 13.405 },
        class: "PUBLIC",
        created: "2024-04-01T10:00:00.000Z",
        lastModified: "2024-04-02T10:00:00.000Z",
        sequence: 2,
        transparency: "OPAQUE",
      },
    ]);
    expect(parsed.todos).toEqual([]);
    expect(parsed.journals).toEqual([]);
  });

  test("TZIDs: IANA names resolve to UTC (DST-aware); unknown zones and floating times stay local", () => {
    const { events, calendar: info } = parseICalendar(
      calendar(
        "BEGIN:VTIMEZONE",
        "TZID:America/New_York",
        "END:VTIMEZONE",
        ...event("UID:winter", "DTSTART;TZID=America/New_York:20240115T100000", "DURATION:PT1H30M"),
        ...event("UID:summer", "DTSTART;TZID=America/New_York:20240715T100000"),
        ...event(
          "UID:mozilla",
          "DTSTART;TZID=/mozilla.org/20050126_1/Europe/Berlin:20240115T100000",
        ),
        ...event(
          "UID:windows",
          'DTSTART;TZID="Eastern Standard Time":20240115T100000',
          'DTEND;TZID="Eastern Standard Time":20240115T110000',
        ),
        ...event("UID:floating", "DTSTART:20240115T100000", "DURATION:P1DT2H"),
      ),
    );
    expect(info.timezone).toBe("America/New_York");
    const pick = (uid: string) => {
      const found = events.find((item) => item.uid === uid)!;
      return { start: found.start, end: found.end, timezone: found.timezone };
    };
    expect(pick("winter")).toEqual({
      start: "2024-01-15T15:00:00.000Z",
      end: "2024-01-15T16:30:00.000Z",
      timezone: "America/New_York",
    });
    expect(pick("summer")).toEqual({
      start: "2024-07-15T14:00:00.000Z",
      end: "2024-07-15T14:00:00.000Z",
      timezone: "America/New_York",
    });
    expect(pick("mozilla").start).toBe("2024-01-15T09:00:00.000Z");
    expect(pick("windows")).toEqual({
      start: "2024-01-15T10:00:00",
      end: "2024-01-15T11:00:00",
      timezone: "Eastern Standard Time",
    });
    expect(pick("floating")).toEqual({
      start: "2024-01-15T10:00:00",
      end: "2024-01-16T12:00:00",
      timezone: null,
    });
  });

  test("DST gaps use the offset before the gap; repeated hours use the first occurrence", () => {
    const { events } = parseICalendar(
      calendar(
        ...event("UID:gap-ny", "DTSTART;TZID=America/New_York:20240310T023000"),
        ...event("UID:overlap-ny", "DTSTART;TZID=America/New_York:20241103T013000"),
        ...event("UID:gap-berlin", "DTSTART;TZID=Europe/Berlin:20240331T023000"),
        ...event("UID:overlap-berlin", "DTSTART;TZID=Europe/Berlin:20241027T023000"),
        ...event(
          "UID:nominal-day",
          "DTSTART;TZID=America/New_York:20240309T120000",
          "DURATION:P1D",
        ),
      ),
    );
    expect(Object.fromEntries(events.map((item) => [item.uid, item.start]))).toEqual({
      "gap-ny": "2024-03-10T07:30:00.000Z",
      "overlap-ny": "2024-11-03T05:30:00.000Z",
      "gap-berlin": "2024-03-31T01:30:00.000Z",
      "overlap-berlin": "2024-10-27T00:30:00.000Z",
      "nominal-day": "2024-03-09T17:00:00.000Z",
    });
    // P1D is a calendar day: noon to noon across the DST change (23 hours).
    expect(events.find((item) => item.uid === "nominal-day")!.end).toBe("2024-03-10T16:00:00.000Z");
  });

  test("all-day events, recurrence properties, to-dos, and journal entries", () => {
    const parsed = parseICalendar(
      calendar(
        ...event("UID:day", "DTSTART;VALUE=DATE:20240229"),
        ...event("UID:days", "DTSTART;VALUE=DATE:20241230", "DURATION:P1W"),
        ...event(
          "UID:weekly",
          "DTSTART;TZID=Europe/Berlin:20240506T090000",
          "DTEND;TZID=Europe/Berlin:20240506T093000",
          "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10",
          "EXDATE;TZID=Europe/Berlin:20240513T090000,20240520T090000",
          "EXDATE;VALUE=DATE:20240527",
          "RDATE;VALUE=PERIOD:19970101T180000Z/19970102T070000Z",
        ),
        ...event(
          "UID:weekly",
          "RECURRENCE-ID;TZID=Europe/Berlin:20240603T090000",
          "DTSTART;TZID=Europe/Berlin:20240603T100000",
          "STATUS:CANCELLED",
        ),
        "BEGIN:VTODO",
        "UID:todo-1",
        "SUMMARY:Ship it",
        "DUE;VALUE=DATE:20240601",
        "COMPLETED:20240530T101500Z",
        "PERCENT-COMPLETE:100",
        "PRIORITY:1",
        "STATUS:COMPLETED",
        "END:VTODO",
        "BEGIN:VJOURNAL",
        "UID:journal-1",
        "DTSTART;VALUE=DATE:20240501",
        "SUMMARY:Notes",
        "END:VJOURNAL",
      ),
    );
    const [day, days, weekly, exception] = parsed.events;
    expect(day).toMatchObject({ start: "2024-02-29", end: "2024-03-01", allDay: true });
    expect(days).toMatchObject({ start: "2024-12-30", end: "2025-01-06", duration: "P1W" });
    expect(weekly).toMatchObject({
      start: "2024-05-06T07:00:00.000Z",
      end: "2024-05-06T07:30:00.000Z",
      timezone: "Europe/Berlin",
      rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=10",
      exdates: ["2024-05-13T07:00:00.000Z", "2024-05-20T07:00:00.000Z", "2024-05-27"],
      rdates: ["19970101T180000Z/19970102T070000Z"],
      recurrenceId: null,
    });
    expect(exception).toMatchObject({
      recurrenceId: "2024-06-03T07:00:00.000Z",
      start: "2024-06-03T08:00:00.000Z",
      status: "CANCELLED",
    });
    expect(parsed.todos).toEqual([
      expect.objectContaining({
        uid: "todo-1",
        start: null,
        due: "2024-06-01",
        completed: "2024-05-30T10:15:00.000Z",
        allDay: false,
        percentComplete: 100,
        priority: 1,
        status: "COMPLETED",
      }),
    ]);
    expect(parsed.journals).toEqual([
      expect.objectContaining({ uid: "journal-1", start: "2024-05-01", allDay: true }),
    ]);
    expect(Object.keys(parsed.journals[0]!)).not.toContain("end");
  });

  test("invalid values become null; bare components and multiple calendars are accepted", () => {
    const parsed = parseICalendar(
      [
        "BEGIN:VEVENT",
        "UID:a",
        "DTSTART:20241345T250000Z",
        "GEO:north",
        "SEQUENCE:two",
        "END:VEVENT",
      ].join("\n"),
    );
    expect(parsed.calendar.prodId).toBeNull();
    expect(parsed.events[0]).toMatchObject({
      start: null,
      end: null,
      geo: null,
      sequence: null,
    });
    const two = parseICalendar(
      `${calendar("X-WR-CALNAME:First", ...event("UID:1"))}${calendar(...event("UID:2"))}`,
    );
    expect(two.calendar.name).toBe("First");
    expect(two.events.map((item) => item.uid)).toEqual(["1", "2"]);
    expect(() => parseICalendar("<html></html>")).toThrow(/Not an iCalendar document/);
  });
});

describe("ical sources", () => {
  const ics = calendar(
    "X-WR-CALNAME:Meetups",
    ...event(
      "UID:m-1",
      "DTSTART;TZID=Europe/Paris:20240612T183000",
      "DTEND;TZID=Europe/Paris:20240612T210000",
      "SUMMARY:TypeScript Paris #42",
      "LOCATION:Station F\\, Paris",
    ),
  );

  test("parses text/calendar into { calendar, events, todos, journals }", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://cal.example/meetups.ics": text(ics, "text/calendar; charset=utf-8"),
    });
    const result = await run(
      def({
        source: { type: "ical", url: "https://cal.example/meetups.ics" },
        extract: {
          fields: {
            name: { path: "/calendar/name" },
            events: {
              path: "/events",
              all: true,
              fields: {
                title: { path: "/summary" },
                start: { path: "/start" },
                where: { path: "/location" },
              },
            },
          },
        },
      }),
      { fetch },
    );
    expect(result).toEqual({
      name: "Meetups",
      events: [
        {
          title: "TypeScript Paris #42",
          start: "2024-06-12T16:30:00.000Z",
          where: "Station F, Paris",
        },
      ],
    });
    expect(calls[0]!.headers.get("accept")).toMatch(/^text\/calendar/);
  });

  test("decodes folded UTF-8 bytes and honours a declared charset", async () => {
    const bytes = new TextEncoder().encode(calendar(...event("UID:1", "SUMMARY:Café crème")));
    const index = bytes.indexOf(0xa9); // the second byte of "é"
    const folded = new Uint8Array([
      ...bytes.subarray(0, index),
      0x0d,
      0x0a,
      0x20,
      ...bytes.subarray(index),
    ]);
    const { fetch } = fixtureFetch({
      "https://cal.example/a.ics": { body: folded, headers: { "content-type": "text/calendar" } },
      "https://cal.example/b.ics": {
        body: new Uint8Array([
          ...new TextEncoder().encode("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Caf"),
          0xe9,
          ...new TextEncoder().encode("\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"),
        ]),
        headers: { "content-type": "text/calendar; charset=iso-8859-1" },
      },
    });
    const summary = (url: string) =>
      run(def({ source: { type: "ical", url }, extract: { path: "/events/0/summary" } }), {
        fetch,
      });
    expect(await summary("https://cal.example/a.ics")).toBe("Café crème");
    expect(await summary("https://cal.example/b.ics")).toBe("Café");
  });

  test("webcal: URLs are fetched over HTTPS, in sources and follow", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://cal.example/meetups.ics": text(ics, "text/calendar"),
      "https://meetups.example/": html(
        '<a class="subscribe" href="webcal://cal.example/meetups.ics">Subscribe</a>',
      ),
    });
    expect(
      await run(
        def({
          source: { type: "ical", url: "webcal://cal.example/meetups.ics" },
          extract: { path: "/calendar/name" },
        }),
        { fetch },
      ),
    ).toBe("Meetups");
    expect(
      await run(
        def({
          source: { type: "html", url: "https://meetups.example/" },
          extract: {
            follow: { type: "ical", url: { css: "a.subscribe", attr: "href" } },
            extract: { jsonata: "events.summary" },
          },
        }),
        { fetch },
      ),
    ).toBe("TypeScript Paris #42");
    expect(calls.map((call) => call.url)).toEqual([
      "https://cal.example/meetups.ics",
      "https://meetups.example/",
      "https://cal.example/meetups.ics",
    ]);
  });

  test("non-calendars fail with PARSE_FAILED", async () => {
    const { fetch } = fixtureFetch({ "https://cal.example/x": html("<p>nope</p>") });
    const error = await failure(
      run(def({ source: { type: "ical", url: "https://cal.example/x" }, extract: {} }), { fetch }),
    );
    expect(error).toMatchObject({ code: "PARSE_FAILED", sourceType: "ical" });
  });

  test("inspect detects calendars and suggests their events", async () => {
    const report = await inspect({ content: ics, url: "https://cal.example/meetups.ics" });
    expect(report.format).toBe("ical");
    expect(report.suggestions[0]!.definition).toMatchObject({
      source: { type: "ical" },
      extract: { path: "/events" },
      example: [expect.objectContaining({ uid: "m-1" })],
    });
  });

  test("validation rejects unknown keys", () => {
    expect(
      validateDefinition(
        def({
          source: { type: "ical", url: "https://x.example/c.ics", maxEvents: 1 } as never,
          extract: {},
        }),
      ).map((issue) => issue.pointer),
    ).toEqual(["/source/maxEvents"]);
  });
});
