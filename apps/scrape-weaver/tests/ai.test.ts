import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { coreReference, otherSections, readSection } from "../server/ai/docs.ts";
import { chat, OpenRouterError } from "../server/ai/openrouter.ts";
import { GenerationFailed, Session } from "../server/ai/session.ts";
import type { JobContext } from "../server/jobs/queue.ts";
import { pageVerdict } from "../server/network.ts";
import type { PageDocument } from "../server/types.ts";
import { aiState } from "../src/lib/ai.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const doc = (over: Partial<PageDocument> = {}): PageDocument => ({
  url: "https://shop.example/",
  status: 200,
  contentType: "text/html",
  title: "Shop",
  bytes: 1000,
  ...over,
});

describe("aiState", () => {
  it("offers AI only when it is set up, and never counts below zero", () => {
    const status = { enabled: true, model: "a/b", dailyLimit: 25, usedToday: 3 };
    expect(aiState(undefined)).toEqual({ enabled: false, model: null, left: null });
    expect(aiState({ ...status, enabled: false }).left).toBeNull();
    expect(aiState(status)).toEqual({ enabled: true, model: "a/b", left: 22 });
    expect(aiState({ ...status, usedToday: 30 }).left).toBe(0);
  });
});

describe("pageVerdict", () => {
  it("compares the text with and without JavaScript", () => {
    expect(pageVerdict(doc(), 1000, 950)?.kind).toBe("static");
    expect(pageVerdict(doc(), 1000, 400)?.kind).toBe("partial");
    expect(pageVerdict(doc(), 3000, 27)?.kind).toBe("needs-js");
    expect(pageVerdict(doc(), 1000, 1500)?.staticShare).toBe(1);
    expect(pageVerdict(doc(), 0, 0)?.kind).toBe("static");
  });

  it("recognizes block pages and errors", () => {
    expect(pageVerdict(doc({ title: "Just a moment..." }), 200, 200)?.kind).toBe("blocked");
    expect(pageVerdict(doc(), 5000, 5000, true)?.kind).toBe("blocked");
    expect(pageVerdict(doc({ status: 403 }), 100, 100)?.kind).toBe("blocked");
    expect(pageVerdict(doc({ status: 404 }), 100, 100)?.kind).toBe("error");
    // A long page that merely mentions a captcha is not a block page.
    expect(pageVerdict(doc({ title: "Captcha solving guide" }), 9000, 9000)?.kind).toBe("static");
  });

  it("needs both renders", () => {
    expect(pageVerdict(null, 100, 100)).toBeNull();
    expect(pageVerdict(doc(), 100, null)).toBeNull();
  });
});

describe("the definition reference", () => {
  it("splits into a core and sections read on demand", () => {
    const core = coreReference();
    expect(core).toContain("## Top level");
    expect(core).toContain("### `css`");
    expect(core).not.toContain("### `ical`");
    const titles = otherSections().map((section) => section.title);
    expect(titles).toContain("feed");
    expect(titles).toContain("Transforms");
    expect(titles).not.toContain("css");
  });

  it("reads a section with its subsections, ignoring headings in code", () => {
    const transforms = readSection("Transforms");
    expect(transforms).toMatch(/^## Transforms/);
    expect(transforms).toContain("### JSON:API documents");
    expect(transforms).not.toContain("## Missing values");
    expect(readSection("`feed`")).toMatch(/^### `feed`/);
    expect(readSection("no such section")).toBeNull();
  });
});

const CONFIG = { apiKey: "sk-test", model: "anthropic/claude-test", maxTokens: 1000 };
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const choice = (message: object) => ({
  choices: [{ finish_reason: "tool_calls", message }],
  usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 },
});

describe("chat", () => {
  const signal = new AbortController().signal;
  const messages = [
    { role: "system" as const, content: "You write definitions." },
    { role: "user" as const, content: "Go." },
  ];

  it("sends tools and a cache breakpoint, and returns tool calls and usage", async () => {
    const fetch = vi.fn(async () =>
      reply(
        choice({
          content: null,
          tool_calls: [{ id: "a", type: "function", function: { name: "x", arguments: "{}" } }],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const response = await chat(CONFIG, { messages, tools: [], signal });
    expect(response.message.tool_calls?.[0]?.function.name).toBe("x");
    expect(response.usage).toEqual({
      promptTokens: 10,
      completionTokens: 5,
      cachedTokens: 0,
      cost: 0.001,
    });
    const sent = JSON.parse(
      (fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(sent.provider).toEqual({ require_parameters: true });
    expect(sent.max_completion_tokens).toBe(1000);
    expect(sent.messages[0].content[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("retries rate limits and reports errors sent with a 200", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        reply({ error: { code: 429, message: "slow down" } }, 429, { "retry-after": "0.01" }),
      )
      .mockResolvedValueOnce(reply({ error: { code: 402, message: "Insufficient credits" } }));
    vi.stubGlobal("fetch", fetch);
    const error = await chat(CONFIG, { messages, tools: [], signal }).catch((e: unknown) => e);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(error).toBeInstanceOf(OpenRouterError);
    expect((error as OpenRouterError).code).toBe("NO_CREDITS");
    expect((error as OpenRouterError).message).toBe(
      "The OpenRouter account is out of credits. (Insufficient credits)",
    );
  });
});

const PAGE = `<!doctype html><html><head><title>Shop</title></head><body>
<ul class="products">
  <li class="product"><a href="/p/1"><h2>Lamp</h2></a><span class="price">$10</span></li>
  <li class="product"><a href="/p/2"><h2>Chair</h2></a><span class="price">$25</span></li>
</ul></body></html>`;

function context(): JobContext {
  return {
    id: "job",
    userId: "user",
    signal: new AbortController().signal,
    progress: () => {},
    use: (_pool, fn) => fn(),
  };
}

const DEFINITION = (extra = "") => `name: shop-products
description: Products on the shop page.
source:
  type: html
  url: https://shop.example/
extract:
  css: li.product
  all: true
  fields:
    name:
      css: h2
    url:
      css: a
      attr: href
${extra}example: null
`;

describe("Session", () => {
  it("inspects once, then serves runs and queries from its cache", async () => {
    const fetch = vi.fn(async (url: string) => {
      const response = new Response(url === "https://shop.example/" ? PAGE : "not found", {
        status: url === "https://shop.example/" ? 200 : 404,
        headers: { "content-type": "text/html" },
      });
      Object.defineProperty(response, "url", { value: url });
      return response;
    });
    vi.stubGlobal("fetch", fetch);
    const session = new Session(
      { url: "https://shop.example/", intent: "products", headers: {} },
      context(),
    );
    const summary = await session.start();
    expect(summary).toContain("Title: Shop");
    expect(summary).toContain("Lamp");
    const pageRequests = () =>
      fetch.mock.calls.filter(([url]) => url === "https://shop.example/").length;
    expect(pageRequests()).toBe(1);

    const query = await session.call("css_query", { selector: "li.product .price" });
    expect(query.content).toMatch(/^2 matches/);
    expect(query.content).toContain("$25");

    const search = await session.call("search_page", { query: "chair" });
    expect(search.content).toMatch(/^1 match /);

    const ran = await session.call("run_definition", { definition: DEFINITION() });
    expect(ran.step.ok).toBe(true);
    expect(ran.content).toContain('"name": "Lamp"');
    expect(ran.content).toContain('"url": "https://shop.example/p/1"');

    // A field that never matches is pointed out once, then accepted as is.
    const withMissing = DEFINITION("    sku:\n      css: .sku\n");
    const rejected = await session.call("submit_definition", {
      definition: withMissing,
      explanation: "x",
    });
    expect(rejected.content).toMatch(/^Not accepted: these fields never found a value: \[\]\.sku/);
    expect(session.finished).toBeNull();
    await session.call("submit_definition", { definition: withMissing, explanation: "Products." });
    expect(session.finished?.definition.example).toEqual([
      { name: "Lamp", url: "https://shop.example/p/1", sku: null },
      { name: "Chair", url: "https://shop.example/p/2", sku: null },
    ]);
    expect(session.finished?.text).toMatch(
      /^\$schema: https:\/\/andrewkucz\.github\.io\/scrapeloom\/schema\/v2\//,
    );
    expect(session.finished?.text).toContain("exampleUrl: https://shop.example/");

    expect(pageRequests()).toBe(1);
  });

  it("reports invalid definitions to the model, and ends on give_up", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(PAGE, { headers: { "content-type": "text/html" } }),
    );
    const session = new Session(
      { url: "https://shop.example/", intent: "", headers: {} },
      context(),
    );
    await session.start();
    const invalid = await session.call("run_definition", { definition: "name: x\nsource: 3\n" });
    expect(invalid.step.ok).toBe(false);
    expect(invalid.content).toMatch(/^The definition is invalid:/);
    await expect(session.call("give_up", { reason: "Login wall." })).rejects.toThrow(
      GenerationFailed,
    );
  });
});
