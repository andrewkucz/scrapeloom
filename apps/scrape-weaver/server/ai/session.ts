/**
 * What the AI works with while it writes a definition for one page: the
 * page (fetched once, then served from a cache), the inspect report, an
 * optional browser capture, and the tools it calls.
 *
 * Every request the definitions make goes through the cache, so the site
 * sees each URL once per generation however many times the model runs its
 * draft, and the total is capped.
 */
import {
  DEFINITION_SCHEMA_URL,
  inspect,
  matchDefinitionUrl,
  runWithReport,
  type FetchLike,
  type InspectReport,
  type RunReport,
  type ScraperDefinition,
} from "@scrapeloom/core";
import { parseDefinition } from "@scrapeloom/core/yaml";
import { getDefinition } from "@scrapeloom/definitions";
import { stringify } from "yaml";
import { egressFetch, withHostSlot } from "../egress.ts";
import { serializeError } from "../errors.ts";
import { describe, trimExample } from "../format.ts";
import { curatedMatches } from "../inspect.ts";
import type { JobContext } from "../jobs/queue.ts";
import { captureNetwork } from "../network.ts";
import { requestSettings } from "../request.ts";
import type { CuratedMatch, GenerateRequest, GenerateStep, NetworkResult } from "../types.ts";
import { otherSections, readSection } from "./docs.ts";
import type { ToolSpec } from "./openrouter.ts";

/** Requests to the site per generation (cache misses). */
const MAX_REQUESTS = 40;
/** Definition runs per generation, submissions included. */
const MAX_RUNS = 14;
/** Longest tool result handed to the model. */
const MAX_RESULT_CHARS = 12_000;
const RUN_TIMEOUT_MS = 45_000;

export type StepInfo = Omit<GenerateStep, "at">;

export interface ToolOutcome {
  content: string;
  step: StepInfo;
}

export interface Finished {
  definition: ScraperDefinition;
  text: string;
  output: unknown;
  explanation: string;
}

export class GenerationFailed extends Error {
  readonly code = "GENERATION_FAILED";
  constructor(message: string) {
    super(message);
    this.name = "GenerationFailed";
  }
}

// ---------------------------------------------------------------------------
// Tools, as the model sees them
// ---------------------------------------------------------------------------

const definitionParam = {
  type: "string",
  description: "The whole definition, as YAML (preferred) or JSON.",
};
const inputsParam = {
  type: "object",
  description:
    "Inputs to run with. Leave out to derive them from the page URL (urlPattern, a `url` input, or the source URL template).",
};
const whereParam = {
  type: "string",
  enum: ["html", "browser"],
  description:
    "`html` (default): the HTML the server sent, which definitions read. `browser`: the DOM after scripts ran (needs capture_network first).",
};

function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): ToolSpec {
  return {
    type: "function",
    function: { name, description, parameters: { type: "object", properties, required } },
  };
}

export function toolSpecs(): ToolSpec[] {
  const sections = otherSections()
    .map((section) => section.title)
    .join(", ");
  return [
    tool(
      "search_page",
      "Find text in the page: each place it occurs in the HTML, with the markup around it, and which captured network responses contain it. Use it to locate the content the user wants.",
      {
        query: {
          type: "string",
          description: "Text to find, case-insensitive: a headline, a price, a name you expect.",
        },
        in: whereParam,
      },
      ["query"],
    ),
    tool(
      "css_query",
      "Run a CSS selector against the page and show the matches: how many, and the first ones' text and outer HTML. Use it to design and check selectors before writing a definition.",
      {
        selector: { type: "string" },
        in: whereParam,
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "Matches to show (default 4).",
        },
      },
      ["selector"],
    ),
    tool(
      "capture_network",
      "Load the page in a real browser (headless Chromium) and list the data responses it received (fetch/XHR JSON, GraphQL, React Server Components, feeds, ...), and say whether the content needs JavaScript. Use it when the content is not in the HTML. Slow (10-20 s): call it at most once.",
      {},
    ),
    tool(
      "view",
      "Show one item in full: an inspect suggestion (`suggestion-N`), a captured network response with the definition that repeats its request (`network-N`), a suggestion for a captured response (`network-N/suggestion-M`), or a curated definition (`curated-NAME`).",
      {
        id: { type: "string" },
        pointer: {
          type: "string",
          description:
            "For `network-N`: an RFC 6901 JSON Pointer into the decoded response, to see one part of a large response.",
        },
      },
      ["id"],
    ),
    tool(
      "read_docs",
      `Read a section of the definition reference that is not in the instructions. Sections: ${sections}.`,
      { section: { type: "string" } },
      ["section"],
    ),
    tool(
      "run_definition",
      "Run a definition against the live site: shows its output, which fields were found, diagnostics, and requests. Pages already fetched are reused.",
      { definition: definitionParam, inputs: inputsParam },
      ["definition"],
    ),
    tool(
      "submit_definition",
      "Finish with a definition. It runs once more and must succeed and return the data; `example` is filled in from its output.",
      {
        definition: definitionParam,
        inputs: inputsParam,
        explanation: {
          type: "string",
          description:
            "Two or three sentences for the user: where the data comes from, what each item holds, and any limits (only the first page, a field that is sometimes empty).",
        },
      },
      ["definition", "explanation"],
    ),
    tool(
      "give_up",
      "Stop without a definition, when the page cannot be scraped: blocked, behind a login, or the data the user wants is not there.",
      { reason: { type: "string", description: "Why, for the user." } },
      ["reason"],
    ),
  ];
}

// ---------------------------------------------------------------------------
// The response cache
// ---------------------------------------------------------------------------

interface Cached {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: Uint8Array<ArrayBuffer>;
  url: string;
}

async function toCached(response: Response, input: string): Promise<Cached> {
  return {
    status: response.status,
    statusText: response.statusText,
    // The body is already decoded.
    headers: [...response.headers].filter(
      ([name]) => name !== "content-encoding" && name !== "content-length",
    ),
    body: new Uint8Array(await response.arrayBuffer()),
    url: response.url || input,
  };
}

function fromCached(hit: Cached): Response {
  const empty = hit.status === 204 || hit.status === 304;
  const response = new Response(empty ? null : hit.body.slice(), {
    status: hit.status,
    statusText: hit.statusText,
    headers: hit.headers,
  });
  Object.defineProperty(response, "url", { value: hit.url });
  return response;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text;

const json = (value: unknown, max: number) => clip(JSON.stringify(value, null, 1) ?? "null", max);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const templateSafe = (url: string) => url.replace(/[{}]/g, (char) => encodeURIComponent(char));

/** Visible text of an HTML document, roughly: scripts and tags removed. */
function roughText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function atPointer(value: unknown, pointer: string): unknown {
  if (!pointer || pointer === "/") return value;
  let current = value;
  for (const raw of pointer.replace(/^\//, "").split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function parseText(text: string): ScraperDefinition {
  return parseDefinition(text, { format: text.trimStart().startsWith("{") ? "json" : "yaml" });
}

const KEY_ORDER = [
  "$schema",
  "name",
  "description",
  "version",
  "urlPattern",
  "inputs",
  "exampleUrl",
  "exampleInputs",
  "request",
  "source",
  "sources",
  "fragments",
  "extract",
  "output",
  "limits",
  "metadata",
  "example",
];

function ordered(definition: ScraperDefinition): ScraperDefinition {
  const entries = Object.entries(definition).sort(([a], [b]) => {
    const ia = KEY_ORDER.indexOf(a);
    const ib = KEY_ORDER.indexOf(b);
    return (ia === -1 ? KEY_ORDER.length : ia) - (ib === -1 ? KEY_ORDER.length : ib);
  });
  return Object.fromEntries(entries) as unknown as ScraperDefinition;
}

const toYaml = (value: unknown) => stringify(value, { lineWidth: 0 });

function errorText(error: unknown): string {
  const serialized = serializeError(error);
  const lines = [`${serialized.code}: ${serialized.message}`];
  const issues =
    serialized.issues ??
    (error as { issues?: { instancePath?: string; message: string }[] }).issues?.map((issue) => ({
      pointer: issue.instancePath ?? "",
      message: issue.message,
    }));
  for (const issue of (issues ?? []).slice(0, 12)) {
    const where = "line" in issue && issue.line ? ` (line ${issue.line})` : "";
    lines.push(`- ${issue.pointer || "/"}${where}: ${issue.message}`);
  }
  return lines.join("\n");
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.values(value).every(isEmpty);
  return value === "";
}

// ---------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------

export class Session {
  readonly url: string;
  readonly input: GenerateRequest;
  readonly ctx: JobContext;
  report!: InspectReport;
  /** The page as the server sent it. */
  page: { body: string; contentType: string; status: number; url: string } | null = null;
  network: NetworkResult | null = null;
  curated: CuratedMatch[] = [];
  finished: Finished | null = null;
  runs = 0;
  readonly fetch: FetchLike;
  #left = MAX_REQUESTS;
  #cache = new Map<string, Promise<Cached>>();
  #first: Promise<Cached> | undefined;
  #warned = new Set<string>();

  constructor(input: GenerateRequest, ctx: JobContext) {
    this.input = input;
    this.url = input.url;
    this.ctx = ctx;
    const base = egressFetch({ signal: ctx.signal });
    this.fetch = (url, init) => this.#cached(base, url, init);
  }

  async #cached(base: FetchLike, url: string, init?: RequestInit): Promise<Response> {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : init?.body == null ? "" : null;
    const key = body === null ? null : `${method} ${url}\n${body}`;
    let entry = key ? this.#cache.get(key) : undefined;
    if (!entry) {
      if (this.#left <= 0) {
        throw new Error(
          `The request budget (${MAX_REQUESTS} requests to the site) is used up: work with the responses already fetched.`,
        );
      }
      this.#left--;
      const fetched = base(url, init).then((response) => toCached(response, url));
      entry = fetched;
      this.#first ??= fetched;
      if (key) {
        this.#cache.set(key, fetched);
        fetched.then(
          (hit) => {
            if (method === "GET" && hit.url !== url) this.#cache.set(`GET ${hit.url}\n`, fetched);
          },
          () => this.#cache.delete(key),
        );
      }
    }
    return fromCached(await entry);
  }

  #runOptions(signal: AbortSignal) {
    const headers = this.input.headers;
    return {
      fetch: this.fetch,
      fetchOptions: Object.keys(headers).length > 0 ? { headers, signal } : { signal },
    };
  }

  /** Fetches and inspects the page; returns the summary the model starts from. */
  async start(): Promise<string> {
    const { ctx, input } = this;
    ctx.progress("Fetching and inspecting the page");
    this.report = await ctx.use("fetch", () =>
      inspect(this.url, {
        fetch: this.fetch,
        fetchOptions: { signal: ctx.signal },
        request: { headers: input.headers, ...requestSettings(input.request) },
        limit: 8,
        fetchEndpoints: true,
      }),
    );
    const first = await this.#first?.catch(() => undefined);
    if (first) {
      this.page = {
        body: new TextDecoder().decode(first.body),
        contentType: first.headers.find(([name]) => name === "content-type")?.[1] ?? "",
        status: first.status,
        url: first.url,
      };
    }
    this.curated = curatedMatches(this.report.finalUrl, this.report);
    return this.#summary();
  }

  #summary(): string {
    const r = this.report;
    const lines: string[] = [];
    const add = (title: string, items: string[]) => {
      if (items.length > 0) lines.push("", `${title}:`, ...items.map((item) => `- ${item}`));
    };
    lines.push(
      `URL: ${r.url}${r.finalUrl !== r.url ? ` (redirected to ${r.finalUrl})` : ""}`,
      `Response: ${r.status}, ${r.contentType ?? "no content type"}, ${this.page?.body.length ?? 0} characters, read as ${r.format}. Title: ${r.title ?? "(none)"}`,
    );
    if (r.botProtection) {
      lines.push(
        `Bot protection: ${r.botProtection.provider} (${r.botProtection.reason}). The response is probably a block page, not the content.`,
      );
    }
    add(
      "Embedded data (read with an `embedded-json` source or `from: { embedded: ... }`)",
      r.embedded
        .slice(0, 10)
        .map(
          (e) =>
            `${e.kind}${e.name ? ` "${e.name}"` : ""}: ${e.summary}. Selector: ${JSON.stringify(e.selector)}`,
        ),
    );
    add(
      "JSON-LD",
      r.jsonLd.slice(0, 8).map((item) => `${item.types.join(", ") || "untyped"}: ${item.summary}`),
    );
    add(
      "Microdata / RDFa",
      [...r.microdata, ...r.rdfa]
        .slice(0, 6)
        .map((item) => `${item.types.join(", ")}: ${item.properties.slice(0, 12).join(", ")}`),
    );
    if (r.rsc) {
      lines.push(
        "",
        `React Server Components payload: ${r.rsc.elements} elements, ${r.rsc.props} props objects.`,
      );
    }
    add(
      "Repeated elements (list candidates)",
      r.lists
        .slice(0, 6)
        .map(
          (list) =>
            `\`${list.selector}\`: ${list.count} items; proposed fields ${JSON.stringify(list.fields).slice(0, 400)}`,
        ),
    );
    add(
      "Tables",
      r.tables
        .slice(0, 4)
        .map(
          (table) =>
            `\`${table.selector}\`: ${table.rows} rows; columns ${table.columns.join(", ") || "(no headers)"}`,
        ),
    );
    add(
      "Pagination",
      r.pagination.slice(0, 3).map((p) => `next page ${p.url} via ${JSON.stringify(p.next)}`),
    );
    add(
      "Arrays in the JSON",
      r.jsonArrays
        .slice(0, 6)
        .map((a) => `${a.pointer}: ${a.length} items; keys ${a.keys.slice(0, 15).join(", ")}`),
    );
    add(
      "Feeds",
      r.feeds
        .slice(0, 5)
        .map((feed) => `${feed.href} (${feed.type ?? "feed"}) ${feed.title ?? ""}`),
    );
    add(
      "Route data endpoints",
      r.routeData
        .slice(0, 4)
        .map((d) => `${d.framework}: ${d.url} (format ${d.format}). ${d.summary}`),
    );
    add(
      "Linked endpoints",
      r.linkedEndpoints.slice(0, 6).map((l) => `${l.kind}: ${l.url}`),
    );
    add(
      "Server-rendered UI frameworks",
      r.frameworks.map((f) => `${f.framework}: ${f.summary}`),
    );
    add(
      "Definitions inspect() proposed, each verified against the page (view one with `view`)",
      r.suggestions.map((s, i) => {
        const source = s.definition.source as { type: string; url?: string };
        return `suggestion-${i + 1}: ${s.title}. ${s.description} Source: ${source.type} ${source.url ?? ""}. Output: ${describe(s.definition.example)}: ${JSON.stringify(s.definition.example).slice(0, 300)}`;
      }),
    );
    add(
      "Curated definitions for this URL (view with `view curated-NAME`)",
      this.curated.map((c) => `curated-${c.name}: ${c.description} (${c.reason})`),
    );
    if (this.page && r.format === "html") {
      lines.push("", "The page's text (start):", clip(roughText(this.page.body), 2_500));
    } else if (this.page) {
      lines.push("", "The response (start):", clip(this.page.body, 2_500));
    }
    return lines.join("\n");
  }

  /** Runs one tool call. Errors become results the model can act on. */
  async call(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    const str = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
    try {
      switch (name) {
        case "search_page":
          return this.#search(str("query"), str("in") === "browser" ? "browser" : "html");
        case "css_query":
          return await this.#cssQuery(
            str("selector"),
            str("in") === "browser" ? "browser" : "html",
            typeof args.limit === "number" ? Math.min(20, Math.max(1, args.limit)) : 4,
          );
        case "capture_network":
          return await this.#capture();
        case "view":
          return this.#view(str("id"), str("pointer"));
        case "read_docs": {
          const text = readSection(str("section"));
          return {
            content:
              text ??
              `No section "${str("section")}". Sections: ${otherSections()
                .map((s) => s.title)
                .join(", ")}.`,
            step: { tool: name, title: `Read the docs: ${str("section")}`, ok: text !== null },
          };
        }
        case "run_definition":
          return await this.#run(str("definition"), inputsOf(args.inputs), false, "");
        case "submit_definition":
          return await this.#run(
            str("definition"),
            inputsOf(args.inputs),
            true,
            str("explanation"),
          );
        case "give_up":
          throw new GenerationFailed(str("reason") || "The model gave up.");
        default:
          return {
            content: `There is no tool "${name}".`,
            step: { tool: name, title: `Called an unknown tool (${name})`, ok: false },
          };
      }
    } catch (error) {
      if (error instanceof GenerationFailed) throw error;
      this.ctx.signal.throwIfAborted();
      return {
        content: `The tool failed: ${errorText(error)}`,
        step: {
          tool: name,
          title: `${name} failed`,
          detail: serializeError(error).message,
          ok: false,
        },
      };
    }
  }

  #document(where: "html" | "browser"): string | null {
    if (where === "browser") return this.network?.rendered?.html ?? null;
    return this.page?.body ?? null;
  }

  #search(query: string, where: "html" | "browser"): ToolOutcome {
    const step = { tool: "search_page", title: `Searched for “${query}”` };
    if (!query.trim()) return { content: "Give a query.", step: { ...step, ok: false } };
    const text = this.#document(where);
    if (text === null) {
      return {
        content:
          where === "browser" ? "Call capture_network first." : "The page has no body to search.",
        step: { ...step, ok: false },
      };
    }
    const pattern = new RegExp(escapeRegExp(query.trim()), "gi");
    const matches = [...text.matchAll(pattern)];
    const snippets = matches.slice(0, 6).map((match, i) => {
      const start = Math.max(0, match.index - 300);
      const end = Math.min(text.length, match.index + match[0].length + 300);
      return `[${i + 1}] at character ${match.index}:\n${text.slice(start, end).replace(/\s+/g, " ")}`;
    });
    const anywhere = new RegExp(escapeRegExp(query.trim()), "i");
    const inCalls = (this.network?.calls ?? [])
      .filter((call) => anywhere.test(call.text))
      .map((call) => call.id);
    const lines = [
      `${matches.length} match${matches.length === 1 ? "" : "es"} in the ${where === "html" ? "HTML the server sent" : "DOM after scripts ran"}.`,
      ...snippets,
    ];
    if (this.network) {
      lines.push(
        inCalls.length > 0
          ? `Also in captured responses: ${inCalls.join(", ")}.`
          : "Not in any captured network response.",
      );
    } else if (matches.length === 0) {
      lines.push(
        "Not in the HTML: it may be added by scripts (capture_network shows the requests that load it).",
      );
    }
    return {
      content: clip(lines.join("\n\n"), MAX_RESULT_CHARS),
      step: {
        ...step,
        detail: `${matches.length} in the ${where}${inCalls.length ? `, ${inCalls.length} responses` : ""}`,
        ok: matches.length > 0 || inCalls.length > 0,
      },
    };
  }

  async #cssQuery(
    selector: string,
    where: "html" | "browser",
    limit: number,
  ): Promise<ToolOutcome> {
    const step = { tool: "css_query", title: `Tried the selector ${selector}` };
    const html = this.#document(where);
    if (html === null) {
      return {
        content: where === "browser" ? "Call capture_network first." : "The page has no HTML.",
        step: { ...step, ok: false },
      };
    }
    const pageUrl = this.page?.url ?? this.report.finalUrl;
    const definition = {
      name: "css-query",
      source: { type: "html", url: templateSafe(pageUrl) },
      extract: {
        fields: {
          count: { css: selector, value: "count" },
          items: {
            css: selector,
            all: true,
            fields: {
              text: { css: ":scope" },
              html: { css: ":scope", value: "outerHtml" },
            },
          },
        },
      },
      example: null,
    } as unknown as ScraperDefinition;
    // Straight from memory: no request, and no run budget spent.
    const served: FetchLike = async () => {
      const response = new Response(html, { headers: { "content-type": "text/html" } });
      Object.defineProperty(response, "url", { value: pageUrl });
      return response;
    };
    const result = (await runWithReport(definition, { fetch: served })).data as {
      count: number;
      items: { text: string | null; html: string | null }[];
    };
    const shown = result.items.slice(0, limit).map((item, i) => {
      return `[${i + 1}] text: ${clip(item.text ?? "", 300)}\nhtml: ${clip(item.html ?? "", 1_500)}`;
    });
    return {
      content: clip(
        [`${result.count} match${result.count === 1 ? "" : "es"}.`, ...shown].join("\n\n"),
        MAX_RESULT_CHARS,
      ),
      step: { ...step, detail: `${result.count} matches`, ok: result.count > 0 },
    };
  }

  async #capture(): Promise<ToolOutcome> {
    const step = { tool: "capture_network", title: "Loaded the page in a browser" };
    const { ctx, input } = this;
    if (!this.network) {
      ctx.progress("Loading the page in a browser");
      const url = this.url;
      this.network = await ctx.use("browser", () =>
        withHostSlot(url, ctx.signal, () =>
          captureNetwork(
            {
              url,
              headers: input.headers,
              ...(input.request ? { request: input.request } : {}),
              fetchEndpoints: false,
              limit: 4,
              scroll: true,
              blockTrackers: true,
              compareStatic: true,
            },
            ctx.signal,
          ),
        ),
      );
    }
    const n = this.network;
    const lines = [
      `Loaded in ${n.durationMs} ms (${n.totalRequests} requests${n.reachedIdle ? "" : ", never idle"}).`,
      n.verdict ? `Verdict: ${n.verdict.kind}. ${n.verdict.message}` : "",
      `${n.calls.length} data responses:`,
      ...n.calls.map(
        (call) =>
          `${call.id}: ${call.method} ${call.url} → ${call.status}, ${call.kind}, ${call.bytes} bytes${call.graphql ? `, GraphQL ${call.graphql.operationName ?? "(anonymous)"}` : ""}. ${call.summary}${call.suggestions.length ? ` (${call.suggestions.length} suggestions)` : ""}`,
      ),
    ];
    return {
      content: clip(lines.filter(Boolean).join("\n"), MAX_RESULT_CHARS),
      step: {
        ...step,
        detail: `${n.calls.length} data responses${n.verdict ? ` · ${n.verdict.kind}` : ""}`,
        ok: true,
      },
    };
  }

  #view(id: string, pointer: string): ToolOutcome {
    const step = { tool: "view", title: `Looked at ${id}` };
    const notFound = (content: string) => ({ content, step: { ...step, ok: false } });

    const suggestion = /^suggestion-(\d+)$/.exec(id);
    if (suggestion) {
      const found = this.report.suggestions[Number(suggestion[1]) - 1];
      if (!found) return notFound(`No ${id}.`);
      return {
        content: clip(
          `${found.title}. ${found.description}\n\n${toYaml(found.definition)}`,
          MAX_RESULT_CHARS,
        ),
        step: { ...step, detail: found.title, ok: true },
      };
    }

    const curated = /^curated-(.+)$/.exec(id);
    if (curated) {
      const match = this.curated.find((c) => c.name === curated[1]);
      if (!match) return notFound(`No ${id}.`);
      return {
        content: clip(toYaml(getDefinition(match.name)), MAX_RESULT_CHARS),
        step: { ...step, detail: match.description, ok: true },
      };
    }

    const network = /^network-(\d+)(?:\/suggestion-(\d+))?$/.exec(id);
    if (network) {
      if (!this.network) return notFound("Call capture_network first.");
      const call = this.network.calls.find((c) => c.id === `network-${network[1]}`);
      if (!call) return notFound(`No ${id}.`);
      if (network[2]) {
        const found = call.suggestions[Number(network[2]) - 1];
        if (!found) return notFound(`No ${id}.`);
        return {
          content: clip(
            `${found.title}. ${found.description}\n\n${toYaml(found.definition)}`,
            MAX_RESULT_CHARS,
          ),
          step: { ...step, detail: found.title, ok: true },
        };
      }
      let body = call.text;
      if (pointer && call.language === "json") {
        try {
          body = JSON.stringify(atPointer(JSON.parse(call.text), pointer), null, 1) ?? "undefined";
        } catch {
          // Shown whole.
        }
      }
      const { example: _example, ...replay } = call.definition;
      const lines = [
        `${call.method} ${call.url} → ${call.status} ${call.contentType}, ${call.bytes} bytes. ${call.summary}`,
        "A definition that repeats this request (adapt its extract):",
        toYaml(replay),
        call.withheld.length > 0
          ? `Credential headers left out (the definition cannot use them): ${call.withheld.join(", ")}`
          : "",
        call.suggestions.length > 0
          ? `Suggestions: ${call.suggestions.map((s, i) => `${id}/suggestion-${i + 1}: ${s.title}`).join("; ")}`
          : "",
        `Decoded response${pointer ? ` at ${pointer}` : ""}:`,
        clip(body, 8_000),
      ];
      return {
        content: clip(lines.filter(Boolean).join("\n"), MAX_RESULT_CHARS),
        step: { ...step, detail: `${call.method} ${call.url}`, ok: true },
      };
    }
    return notFound(
      "Unknown id. Use suggestion-N, network-N, network-N/suggestion-M, or curated-NAME.",
    );
  }

  async #run(
    text: string,
    inputs: Record<string, unknown> | undefined,
    submit: boolean,
    explanation: string,
  ): Promise<ToolOutcome> {
    const tool = submit ? "submit_definition" : "run_definition";
    if (this.runs >= MAX_RUNS) {
      return {
        content: "The run budget is used up. Submit the best definition that worked, or give up.",
        step: { tool, title: "Out of runs", ok: false },
      };
    }
    let definition: ScraperDefinition;
    try {
      definition = parseText(text);
    } catch (error) {
      return {
        content: `The definition is invalid:\n${errorText(error)}`,
        step: {
          tool,
          title: submit ? "Submitted an invalid definition" : "Wrote an invalid definition",
          detail: serializeError(error).message,
          ok: false,
        },
      };
    }
    this.runs++;
    const name = definition.name;
    this.ctx.progress(submit ? `Checking ${name}` : `Running ${name}`);

    const usesUrl = !inputs && matchDefinitionUrl(definition, this.url) !== undefined;
    const signal = AbortSignal.any([this.ctx.signal, AbortSignal.timeout(RUN_TIMEOUT_MS)]);
    let report: RunReport<unknown>;
    try {
      report = await this.ctx.use("fetch", () =>
        runWithReport(definition, {
          ...this.#runOptions(signal),
          ...(inputs ? { inputs } : usesUrl ? { url: this.url } : {}),
        }),
      );
    } catch (error) {
      this.ctx.signal.throwIfAborted();
      return {
        content: `The run failed:\n${errorText(error)}`,
        step: {
          tool,
          title: submit ? `Submitted ${name}: it failed` : `Ran ${name}: it failed`,
          detail: serializeError(error).message,
          ok: false,
        },
      };
    }

    const data = report.data;
    const never = report.fields.filter((f) => f.total > 0 && f.found === 0 && f.defaulted === 0);
    const partly = report.fields.filter((f) => f.found > 0 && f.found < f.total);
    const lines = [
      `Ran in ${report.durationMs} ms with ${report.requests.length} request${report.requests.length === 1 ? "" : "s"}.`,
      `Output: ${describe(data)}.`,
      json(Array.isArray(data) ? data.slice(0, 3) : data, 5_000),
    ];
    if (never.length > 0) lines.push(`Never found: ${never.map((f) => f.path).join(", ")}.`);
    if (partly.length > 0) {
      lines.push(
        `Sometimes missing: ${partly.map((f) => `${f.path} (${f.found}/${f.total})`).join(", ")}.`,
      );
    }
    const notes = report.diagnostics.filter((d) => d.level !== "info").slice(0, 8);
    if (notes.length > 0) {
      lines.push(
        "Diagnostics:",
        ...notes.map((d) => `- ${d.code}${d.path ? ` at ${d.path}` : ""}: ${d.message}`),
      );
    }
    lines.push(
      "Requests:",
      ...report.requests
        .slice(0, 8)
        .map((r) => `- ${r.method} ${r.status ?? r.error ?? "?"} ${r.url}`),
    );
    const summary = clip(lines.join("\n"), MAX_RESULT_CHARS);
    const detail = describe(data);

    if (!submit) {
      return {
        content: summary,
        step: { tool, title: `Ran ${name}`, detail, ok: !isEmpty(data) },
      };
    }

    const reject = (reason: string) => ({
      content: `Not accepted: ${reason}\n\n${summary}`,
      step: { tool, title: `Submitted ${name}: not accepted`, detail: reason, ok: false },
    });
    if (isEmpty(data)) return reject("it returned no data.");
    const warning = never.map((f) => f.path).join(", ");
    if (never.length > 0 && !this.#warned.has(warning)) {
      this.#warned.add(warning);
      return reject(
        `these fields never found a value: ${warning}. Fix or remove them, then submit again (submit it unchanged to keep them).`,
      );
    }

    const final = ordered({
      $schema: DEFINITION_SCHEMA_URL,
      ...definition,
      ...(usesUrl && !definition.exampleUrl && !definition.exampleInputs
        ? { exampleUrl: this.url }
        : {}),
      ...(inputs && !definition.exampleInputs ? { exampleInputs: inputs } : {}),
      example: trimExample(data) as ScraperDefinition["example"],
    } as ScraperDefinition);
    const yaml = toYaml(final);
    this.finished = {
      definition: parseText(yaml),
      text: yaml,
      output: trimExample(data),
      explanation: explanation.trim(),
    };
    return {
      content: "Accepted.",
      step: { tool, title: `Submitted ${name}`, detail, ok: true },
    };
  }
}

function inputsOf(value: unknown): Record<string, unknown> | undefined {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
    ? (value as Record<string, unknown>)
    : undefined;
}
