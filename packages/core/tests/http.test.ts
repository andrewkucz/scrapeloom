import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import {
  detectBotProtection,
  run,
  runWithReport,
  ScraperFetchError,
  type ScraperDefinition,
} from "../src/index.ts";
import { fixtureFetch, html, json, failure } from "./helpers.ts";

const def = (
  url: string,
  request: NonNullable<ScraperDefinition["source"]["request"]> = {},
): ScraperDefinition => ({
  name: "http",
  source: { type: "json", url, request },
  extract: { jsonata: "ok" },
  example: true,
});

describe("HTTP behaviour", () => {
  test("HTTP errors carry status, method, and a redacted URL", async () => {
    const { fetch } = fixtureFetch({});
    const error = await failure(
      run(def("https://user:pass@api.test/x?api_key=SECRET&q=ok&access_token=T"), { fetch }),
    );
    expect(error).toBeInstanceOf(ScraperFetchError);
    expect(error.code).toBe("HTTP_ERROR");
    expect(error.status).toBe(404);
    expect(error.method).toBe("GET");
    expect(error.url).toBe(
      "https://REDACTED:REDACTED@api.test/x?api_key=REDACTED&q=ok&access_token=REDACTED",
    );
    expect(error.message).not.toContain("SECRET");
    expect(error.message).not.toContain("pass");
  });

  test("acceptStatus treats listed statuses as success", async () => {
    const { fetch } = fixtureFetch({
      "https://api.test/gone": json({ ok: "gone" }, { status: 410 }),
    });
    expect(await run(def("https://api.test/gone", { acceptStatus: [410] }), { fetch })).toBe(
      "gone",
    );
  });

  test("retries retryable statuses with backoff and Retry-After", async () => {
    let attempts = 0;
    const { fetch } = fixtureFetch({
      "https://api.test/flaky": () =>
        ++attempts < 3
          ? json({}, { status: attempts === 1 ? 503 : 429, headers: { "retry-after": "0" } })
          : json({ ok: "finally" }),
    });
    const report = await runWithReport(
      def("https://api.test/flaky", { retry: { retries: 3, backoff: 1 } }),
      { fetch },
    );
    expect(report.data).toBe("finally");
    expect(report.requests[0]).toMatchObject({ attempts: 3, status: 200 });
    expect(report.diagnostics.filter((d) => d.code === "RETRY")).toHaveLength(2);
  });

  test("does not retry non-retryable statuses or without a retry policy", async () => {
    let attempts = 0;
    const { fetch } = fixtureFetch({
      "https://api.test/bad": () => (attempts++, json({}, { status: 400 })),
    });
    await expect(run(def("https://api.test/bad", { retry: 3 }), { fetch })).rejects.toMatchObject({
      status: 400,
      attempts: 1,
    });
    expect(attempts).toBe(1);
  });

  test("retries network errors, then reports NETWORK_ERROR with the cause", async () => {
    let attempts = 0;
    const error = await failure(
      run(def("https://api.test/down", { retry: { retries: 1, backoff: 1 } }), {
        fetch: async () => {
          attempts++;
          throw new TypeError("fetch failed");
        },
      }),
    );
    expect(error.code).toBe("NETWORK_ERROR");
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(attempts).toBe(2);
  });

  test("per-attempt timeout", async () => {
    const error = await failure(
      run(def("https://api.test/slow", { timeout: 20 }), {
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      }),
    );
    expect(error).toBeInstanceOf(ScraperFetchError);
    expect(error.code).toBe("TIMEOUT");
  });

  test("rejects non-HTTP(S) URLs", async () => {
    const { fetch } = fixtureFetch({});
    await expect(run(def("file:///etc/passwd"), { fetch })).rejects.toMatchObject({
      code: "UNSUPPORTED_PROTOCOL",
    });
    await expect(run(def("relative/path"), { fetch })).rejects.toMatchObject({
      code: "INVALID_URL",
    });
    // Spaces are not legal URI template literals, so this fails definition validation up front.
    await expect(run(def("not a url"), { fetch })).rejects.toMatchObject({
      code: "INVALID_DEFINITION",
    });
  });

  test("form and text bodies; method defaults to POST with a body", async () => {
    const { fetch, calls } = fixtureFetch({ "https://api.test/*": json({ ok: 1 }) });
    await run(
      def("https://api.test/form", { body: { type: "form", value: { a: "1", tags: ["x", "y"] } } }),
      { fetch },
    );
    await run(
      def("https://api.test/text", {
        method: "put",
        body: { type: "text", value: "hello", contentType: "text/csv" },
      }),
      { fetch },
    );
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.body).toBe("a=1&tags=x&tags=y");
    expect(calls[1]!.init?.method).toBe("PUT");
    expect(calls[1]!.headers.get("content-type")).toBe("text/csv");
  });

  test("sets a source-appropriate Accept header", async () => {
    const { fetch, calls } = fixtureFetch({
      "https://x.test/json": json({ ok: 1 }),
      "https://x.test/html": html("<p>hi</p>"),
    });
    await run(def("https://x.test/json"), { fetch });
    await run(
      {
        name: "h",
        source: { type: "html", url: "https://x.test/html" },
        extract: { css: "p" },
        example: "",
      },
      { fetch },
    );
    expect(calls[0]!.headers.get("accept")).toContain("application/json");
    expect(calls[1]!.headers.get("accept")).toContain("text/html");
  });

  test("minimum delay between requests", async () => {
    const { fetch } = fixtureFetch({
      "https://api.test/p?page=1": json({ ok: [1] }),
      "https://api.test/p?page=2": json({ ok: [] }),
    });
    const started = Date.now();
    await run(
      {
        name: "delay",
        source: {
          type: "json",
          url: "https://api.test/p{?page}",
          pagination: { type: "increment", variable: "page" },
        },
        extract: { jsonata: "ok", all: true },
        limits: { delay: 40 },
        example: [],
      },
      { fetch },
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
  });
});

describe("bot protection", () => {
  const challenge = readFileSync(
    new URL("./fixtures/cloudflare-blocked.html", import.meta.url),
    "utf8",
  );

  test("detects block pages and fails with BOT_PROTECTION", async () => {
    const { fetch } = fixtureFetch({
      "https://x.test/": html(challenge, {
        status: 403,
        headers: { server: "cloudflare", "cf-ray": "8f1e2d3c4b5a6978-LHR" },
      }),
    });
    const error = await failure(
      run(
        { name: "b", source: { type: "html", url: "https://x.test/" }, extract: {}, example: null },
        { fetch },
      ),
    );
    expect(error).toBeInstanceOf(ScraperFetchError);
    expect(error.code).toBe("BOT_PROTECTION");
    expect(error.provider).toBe("cloudflare");
  });

  test("can be disabled per request", async () => {
    const { fetch } = fixtureFetch({ "https://x.test/": html("<p>captcha-delivery.com</p>") });
    const result = await run(
      {
        name: "b",
        source: { type: "html", url: "https://x.test/", request: { detectBotProtection: false } },
        extract: { css: "p" },
        example: "",
      },
      { fetch },
    );
    expect(result).toBe("captcha-delivery.com");
  });

  test("detectBotProtection is exported", () => {
    expect(
      detectBotProtection({
        status: 200,
        headers: new Headers({ "x-vercel-mitigated": "challenge" }),
        body: "",
      }),
    ).toEqual({
      provider: "vercel",
      reason: "x-vercel-mitigated: challenge header",
    });
  });
});
