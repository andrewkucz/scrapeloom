import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import {
  checkScraper,
  checkScrapers,
  type FetchLike,
  type ScraperCheckResult,
  type ScraperDefinition,
} from "../src/index.ts";
import { redactUrlsInText } from "../src/http/redact.ts";
import { type Fixture, replayFetch } from "../src/testing/index.ts";
import { failure, fixtureFetch, html, json } from "./helpers.ts";

const product: ScraperDefinition = {
  name: "product",
  inputs: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  source: { type: "html", url: "https://shop.example/p/{id}" },
  extract: {
    fields: {
      name: { css: "h1" },
      price: { css: ".price", transform: "number" },
      tags: { css: ".tag", all: true },
    },
  },
  example: { name: "Widget", price: 5, tags: ["new"] },
  exampleInputs: { id: "1" },
};

const listing: ScraperDefinition = {
  name: "listing",
  source: { type: "html", url: "https://shop.example/list" },
  extract: {
    css: ".item",
    all: true,
    fields: { name: { css: "h2" }, price: { css: ".price", transform: "number" } },
  },
  example: [{ name: "A", price: 1 }],
};

const page = (body: string) =>
  ({
    request: { method: "GET", url: "https://shop.example/p/1" },
    response: { status: 200, headers: { "content-type": "text/html" }, body },
  }) satisfies Fixture;

const widget = `<h1>Widget</h1><span class="price">$7</span><i class="tag">sale</i>`;

/** The result must survive a JSON round trip unchanged (storable, returnable from an endpoint). */
function expectSerializable(result: ScraperCheckResult) {
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
}

describe("checkScraper", () => {
  test("ok: the output has the example's shape (values may change)", async () => {
    const result = await checkScraper(product, { fetch: replayFetch([page(widget)]) });
    expect(result).toMatchObject({
      scraper: "product",
      status: "ok",
      mode: "shape",
      differences: [],
      warnings: [],
      coverage: { min: 1, overall: 1 },
      requests: [{ method: "GET", url: "https://shop.example/p/1", status: 200 }],
    });
    expect(result.coverage!.fields.map((field) => field.path)).toEqual(["name", "price", "tags"]);
    expect(result.message).toBe('Scraper "product" is ok: the output matches its example (shape)');
    expect(new Date(result.checkedAt).toISOString()).toBe(result.checkedAt);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result).not.toHaveProperty("error");
    expect(result).not.toHaveProperty("data");
    expectSerializable(result);
  });

  test("broken: the output no longer matches the example", async () => {
    const result = await checkScraper(product, {
      fetch: replayFetch([page(`<h1>Widget</h1><i class="tag">sale</i>`)]),
    });
    expect(result.status).toBe("broken");
    expect(result.differences.map((difference) => [difference.path, difference.kind])).toEqual([
      ["/price", "missing"],
    ]);
    expect(result.message).toMatch(/is broken: .*1 difference; first: \/price is missing/);
    expect(result.coverage?.min).toBe(0);
    expectSerializable(result);
  });

  test("broken: an extraction error", async () => {
    const strict: ScraperDefinition = {
      ...product,
      extract: { fields: { name: { css: "h1.title", missing: "error" } } },
      example: { name: "Widget" },
    };
    const result = await checkScraper(strict, { fetch: replayFetch([page(widget)]) });
    expect(result.status).toBe("broken");
    expect(result.error).toMatchObject({ name: "ScraperExtractionError", code: "MISSING_VALUE" });
    expect(result.differences).toEqual([]);
    expect(result).not.toHaveProperty("coverage");
    expectSerializable(result);
  });

  test("broken: the definition's output schema rejects the result", async () => {
    const result = await checkScraper(
      {
        ...product,
        output: {
          type: "object",
          properties: { price: { type: "number", minimum: 10 } },
        },
      },
      { fetch: replayFetch([page(widget)]) },
    );
    expect(result.status).toBe("broken");
    expect(result.error).toMatchObject({ code: "INVALID_OUTPUT" });
    expectSerializable(result);
  });

  test("broken: the page is gone (404)", async () => {
    const { fetch } = fixtureFetch({});
    const result = await checkScraper(product, { fetch });
    expect(result.status).toBe("broken");
    expect(result.error).toMatchObject({ code: "HTTP_ERROR", status: 404 });
  });

  test("mode, ignore, and explicit inputs", async () => {
    const fetch = replayFetch([page(widget)]);
    const exact = await checkScraper(product, { fetch, mode: "exact" });
    expect(exact.status).toBe("broken");
    expect(exact.mode).toBe("exact");
    expect(exact.differences.map((difference) => difference.path)).toEqual(["/price", "/tags/0"]);
    expect(
      (await checkScraper(product, { fetch, mode: "exact", ignore: ["/price", "/tags"] })).status,
    ).toBe("ok");

    const { fetch: live, calls } = fixtureFetch({
      "https://shop.example/p/2": html(widget),
    });
    expect((await checkScraper(product, { fetch: live, inputs: { id: "2" } })).status).toBe("ok");
    expect(
      (await checkScraper(product, { fetch: live, url: "https://shop.example/p/2" })).status,
    ).toBe("ok"); // inputs taken from the URL by matching the source URL template
    expect(calls.map((call) => call.url)).toEqual([
      "https://shop.example/p/2",
      "https://shop.example/p/2",
    ]);
  });

  test("includeData", async () => {
    const result = await checkScraper(product, {
      fetch: replayFetch([page(widget)]),
      includeData: true,
    });
    expect(result.data).toEqual({ name: "Widget", price: 7, tags: ["sale"] });
  });

  describe("degraded", () => {
    const { fetch } = fixtureFetch({
      "https://shop.example/list": html(`
        <div class="item"><h2>A</h2><span class="price">1</span></div>
        <div class="item"><h2>B</h2><span class="price">ten</span></div>
        <div class="item"><h2>C</h2><span class="price">3</span></div>`),
    });

    test("coverage below minCoverage and warning diagnostics", async () => {
      const result = await checkScraper(listing, { fetch, minCoverage: 0.9 });
      expect(result.status).toBe("degraded");
      expect(result.differences).toEqual([
        expect.objectContaining({ path: "[].price", kind: "coverage", actual: 0.667 }),
      ]);
      expect(result.coverage).toMatchObject({ min: 0.667, overall: 0.833 });
      expect(result.warnings!.map((warning) => warning.code)).toEqual(["UNPARSABLE_VALUE"]);
      expect(result.message).toBe(
        'Scraper "listing" is degraded: 1 field below coverage 0.9 ([].price 0.667); 1 warning (UNPARSABLE_VALUE)',
      );
      expectSerializable(result);
    });

    test("warnings alone degrade; ignoreDiagnostics silences them", async () => {
      expect((await checkScraper(listing, { fetch })).status).toBe("degraded");
      const result = await checkScraper(listing, {
        fetch,
        ignoreDiagnostics: ["UNPARSABLE_VALUE"],
      });
      expect(result.status).toBe("ok");
      expect(result.warnings).toEqual([]);
    });
  });

  describe("blocked", () => {
    const challenge = readFileSync(
      new URL("./fixtures/cloudflare-blocked.html", import.meta.url),
      "utf8",
    );

    test("bot protection (recorded Cloudflare block page)", async () => {
      const fixtures: Fixture[] = [
        {
          request: { method: "GET", url: "https://shop.example/p/1" },
          response: {
            status: 403,
            headers: {
              "content-type": "text/html; charset=UTF-8",
              server: "cloudflare",
              "cf-ray": "8f1e2d3c4b5a6978-LHR",
            },
            body: challenge,
          },
        },
      ];
      const result = await checkScraper(product, { fetch: replayFetch(fixtures) });
      expect(result.status).toBe("blocked");
      expect(result.botProtection).toMatchObject({ provider: "cloudflare" });
      expect(result.botProtection!.reason).toContain("8f1e2d3c4b5a6978");
      expect(result.error).toMatchObject({
        name: "ScraperFetchError",
        code: "BOT_PROTECTION",
        status: 403,
        url: "https://shop.example/p/1",
      });
      expectSerializable(result);
    });

    test.each([401, 403, 429])("HTTP %i without a recognized vendor", async (status) => {
      const { fetch } = fixtureFetch({ "https://shop.example/p/1": html("nope", { status }) });
      const result = await checkScraper(product, { fetch });
      expect(result.status).toBe("blocked");
      expect(result.error).toMatchObject({ code: "HTTP_ERROR", status });
      expect(result).not.toHaveProperty("botProtection");
    });
  });

  describe("unreachable", () => {
    test("network failure", async () => {
      const fetch: FetchLike = async () => {
        throw new TypeError("fetch failed");
      };
      const result = await checkScraper(product, { fetch });
      expect(result.status).toBe("unreachable");
      expect(result.error).toMatchObject({ code: "NETWORK_ERROR" });
      expectSerializable(result);
    });

    test.each([500, 502, 503, 408])("HTTP %i", async (status) => {
      const { fetch } = fixtureFetch({ "https://shop.example/p/1": html("down", { status }) });
      const result = await checkScraper(product, { fetch });
      expect(result.status).toBe("unreachable");
      expect(result.error).toMatchObject({ code: "HTTP_ERROR", status });
    });

    test("timeout, even when fetch ignores the abort signal", async () => {
      const fetch: FetchLike = () => new Promise<Response>(() => {});
      const started = Date.now();
      const result = await checkScraper(product, { fetch, timeout: 30 });
      expect(Date.now() - started).toBeLessThan(1000);
      expect(result.status).toBe("unreachable");
      expect(result.error).toEqual({
        name: "ScraperFetchError",
        code: "TIMEOUT",
        message: "The check timed out after 30ms",
      });
    });

    test("timeout aborts the in-flight request", async () => {
      let signal: AbortSignal | undefined;
      const fetch: FetchLike = (_url, init) => {
        signal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      };
      await checkScraper(product, { fetch, timeout: 10 });
      expect(signal?.aborted).toBe(true);
    });
  });

  describe("invalid", () => {
    test("invalid definition", async () => {
      const result = await checkScraper({ name: "bad", source: { type: "html" } } as never);
      expect(result.status).toBe("invalid");
      expect(result.scraper).toBe("bad");
      expect(result.error).toMatchObject({
        name: "ScraperDefinitionError",
        code: "INVALID_DEFINITION",
      });
      expectSerializable(result);
    });

    test("example inputs that fail the input schema", async () => {
      const { exampleInputs: _, ...withoutInputs } = product;
      const result = await checkScraper(withoutInputs, { fetch: fixtureFetch({}).fetch });
      expect(result.status).toBe("invalid");
      expect(result.error?.code).toBe("INVALID_INPUT");
    });
  });

  test("cancellation through signal rejects instead of returning a status", async () => {
    const controller = new AbortController();
    const fetch: FetchLike = () => new Promise<Response>(() => {});
    const checking = checkScraper(product, { fetch, signal: controller.signal });
    controller.abort(new Error("shutting down"));
    expect((await failure(checking)).message).toBe("shutting down");

    await expect(checkScraper(product, { fetch, signal: AbortSignal.abort() })).rejects.toThrow();
  });

  test("secrets never reach the result", async () => {
    const api: ScraperDefinition = {
      name: "api",
      inputs: {
        type: "object",
        properties: { key: { type: "string" } },
        required: ["key"],
      },
      source: { type: "json", url: "https://api.example/items?api_key={key}" },
      extract: { jsonata: "items" },
      example: [1],
      exampleInputs: { key: "s3cret" },
    };
    const results = [
      await checkScraper(api, { fetch: fixtureFetch({}).fetch }),
      await checkScraper(api, {
        fetch: async (url) => {
          throw new Error(`connect ECONNREFUSED ${url}`);
        },
      }),
      await checkScraper(api, {
        fetch: fixtureFetch({ "https://api.example/*": json({ items: [1] }) }).fetch,
      }),
    ];
    expect(results.map((result) => result.status)).toEqual(["broken", "unreachable", "ok"]);
    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain("s3cret");
      expect(JSON.stringify(result)).toContain("api_key=REDACTED");
    }
  });

  test("redactUrlsInText only rewrites URLs that carry secrets", () => {
    expect(
      redactUrlsInText("GET https://a.example/x?token=abc failed; see https://Docs.example/page"),
    ).toBe("GET https://a.example/x?token=REDACTED failed; see https://Docs.example/page");
    expect(redactUrlsInText("https://user:pw@a.example/")).toBe(
      "https://REDACTED:REDACTED@a.example/",
    );
  });
});

describe("checkScrapers", () => {
  test("runs with bounded concurrency and keeps the input order", async () => {
    let active = 0;
    let peak = 0;
    const fetch: FetchLike = async (url) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      const id = url.split("/").at(-1);
      return id === "down"
        ? new Response("down", { status: 503 })
        : new Response(widget, { headers: { "content-type": "text/html" } });
    };
    const definitions = ["1", "2", "down", "3", "4"].map((id) => ({
      ...product,
      name: `product-${id}`,
      exampleInputs: { id },
    }));
    const results = await checkScrapers(definitions, { fetch, concurrency: 2 });
    expect(peak).toBe(2);
    expect(results.map((result) => [result.scraper, result.status])).toEqual([
      ["product-1", "ok"],
      ["product-2", "ok"],
      ["product-down", "unreachable"],
      ["product-3", "ok"],
      ["product-4", "ok"],
    ]);
    expect(await checkScrapers([])).toEqual([]);
  });
});

describe("docs/health-checks.md", () => {
  const doc = readFileSync(new URL("../../../docs/health-checks.md", import.meta.url), "utf8");
  const documented = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map(
    (match) => JSON.parse(match[1]!) as ScraperCheckResult,
  );
  const withoutTimes = (result: ScraperCheckResult) => {
    const copy: Partial<ScraperCheckResult> = { ...result };
    delete copy.checkedAt;
    delete copy.durationMs;
    copy.requests = result.requests?.map((request) => ({ ...request, durationMs: 0 }));
    return copy;
  };
  const definition = (extract: ScraperDefinition["extract"], example: unknown) =>
    ({
      name: "product-list",
      source: { type: "html", url: "https://shop.example/products" },
      extract,
      example,
    }) as ScraperDefinition;

  test("the documented results are real output", async () => {
    expect(documented).toHaveLength(2);
    const { fetch } = fixtureFetch({
      "https://shop.example/products": html(
        `<div class="item"><h2>A</h2><span class="price">$1</span></div><div class="item"><h2>B</h2><span class="price">ten</span></div><div class="item"><h2>C</h2><span class="price">$3</span></div>`,
      ),
    });
    const degraded = await checkScraper(
      definition(
        {
          css: ".item",
          all: true,
          fields: { name: { css: "h2" }, price: { css: ".price", transform: "number" } },
        },
        [{ name: "Widget", price: 5 }],
      ),
      { fetch, minCoverage: 0.9 },
    );
    expect(withoutTimes(degraded)).toEqual(withoutTimes(documented[0]!));

    const { fetch: blockedFetch } = fixtureFetch({
      "https://shop.example/products": html("<title>Just a moment...</title>", {
        status: 403,
        headers: { server: "cloudflare", "cf-ray": "8f1e2d3c4b5a6978-LHR" },
      }),
    });
    const blocked = await checkScraper(definition({}, null), { fetch: blockedFetch });
    expect(withoutTimes(blocked)).toEqual(withoutTimes(documented[1]!));
  });
});
