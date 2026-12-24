import {
  detectBotProtection,
  discoverEmbeddedData,
  type EmbeddedKind,
  expandUriTemplate,
  extractPageMetadata,
  parseFlight,
  parseLinkHeader,
  parseUriTemplate,
} from "@scrapeloom/core";
import {
  type Command,
  flag,
  list,
  noMorePositionals,
  type Options,
  positional,
  text,
  UsageError,
} from "../args.ts";
import { DOCUMENT_OPTIONS, loadDocument } from "../document.ts";
import { EXIT } from "../errors.ts";
import { readArgument } from "../inputs.ts";
import { emit, OUTPUT_OPTIONS } from "../output.ts";
import { network, REQUEST_OPTIONS } from "../request.ts";

/** Request options without the fixture recording a one-off fetch has no use for. */
const FETCH_OPTIONS: Options = {
  header: REQUEST_OPTIONS.header!,
  timeout: REQUEST_OPTIONS.timeout!,
  fixtures: REQUEST_OPTIONS.fixtures!,
};

const DOCUMENT_GROUPS: Command["options"] = [
  ["Requests (URLs)", FETCH_OPTIONS],
  ["Files and stdin", DOCUMENT_OPTIONS],
  ["Output", OUTPUT_OPTIONS],
];

export const templateCommand: Command = {
  name: "template",
  summary: "Expand an RFC 6570 URI template.",
  usage: "<template> [options]",
  description:
    "Expands a URI template (Level 4: {var}, {+path}, {?query*}, {/segments}, ...) the way source URLs are expanded. Values are strings unless given with key:=<json> (arrays and objects explode with *).",
  options: [
    [
      "Template",
      {
        var: {
          type: "string",
          short: "v",
          multiple: true,
          value: "key=value",
          help: 'A variable; "key:=<json>" for numbers, arrays, and objects.',
        },
        vars: {
          type: "string",
          value: "json|@file",
          help: "All variables as a JSON object. --var values override it.",
        },
        variables: {
          type: "boolean",
          help: "Print the template's variable names (JSON) instead of expanding it.",
        },
      },
    ],
  ],
  examples: [
    "scrapeloom template 'https://api.example/items{?page,tags*}' -v page=2 -v 'tags:=[\"a\",\"b\"]'",
    "scrapeloom template '{+base}/search{?q}' -v base=https://example.com -v 'q=a b'",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const template = positional(args, 0, "template");
    if (flag(args.values, "variables")) {
      context.io.stdout(`${JSON.stringify(parseUriTemplate(template).variables)}\n`);
      return EXIT.ok;
    }
    let variables: Record<string, unknown> = {};
    const raw = text(args.values, "vars");
    if (raw !== undefined) {
      const parsed = JSON.parse(await readArgument(context.io, raw)) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new UsageError("--vars must be a JSON object");
      }
      variables = parsed as Record<string, unknown>;
    }
    for (const pair of list(args.values, "var")) {
      const json = /^([^=:]+):=([\s\S]*)$/.exec(pair);
      const plain = json ? null : /^([^=]+)=([\s\S]*)$/.exec(pair);
      if (!json && !plain) throw new UsageError(`--var "${pair}" must be key=value or key:=json`);
      const [, key, value] = (json ?? plain)!;
      try {
        variables[key!] = json ? JSON.parse(value!) : value;
      } catch {
        throw new UsageError(`--var ${key} is not valid JSON`);
      }
    }
    context.io.stdout(`${expandUriTemplate(template, variables)}\n`);
    return EXIT.ok;
  },
};

export const embeddedCommand: Command = {
  name: "embedded",
  summary: "List the embedded structured data in an HTML page.",
  usage: "<url|file|-> [options]",
  description:
    "Every JSON-LD block, JSON script, framework hydration state (Next.js, Nuxt, Remix, React Router, Apollo, Inertia, Astro, SvelteKit, Qwik, Angular, Gatsby, Shopify, Livewire), and JS state assignment, decoded without running scripts, in document order. Each candidate has a kind, a name, and its value: use them in an embedded-json source.",
  options: [
    [
      "Discovery",
      {
        kind: {
          type: "string",
          short: "k",
          multiple: true,
          value: "kind",
          help: "Only these kinds (json-ld, next-data, nuxt, assignment, call, ...).",
        },
        selector: {
          type: "string",
          value: "css",
          help: "Only inside elements matching a CSS selector.",
        },
        attribute: {
          type: "string",
          value: "name",
          help: "Read JSON from this attribute (with --selector).",
        },
        variable: {
          type: "string",
          multiple: true,
          value: "name",
          help: "Read assignments to this variable (window.__STATE__).",
        },
        callee: {
          type: "string",
          multiple: true,
          value: "name",
          help: "Read literal arguments of calls to this function (dataLayer.push).",
        },
      },
    ],
    ...DOCUMENT_GROUPS,
  ],
  examples: [
    "scrapeloom embedded https://shop.example/p/1 --kind json-ld",
    "scrapeloom embedded page.html --variable window.__INITIAL_STATE__ --format yaml",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const document = await loadDocument(
      context.io,
      positional(args, 0, "URL, file, or -"),
      args.values,
      await network(context.io, args.values),
    );
    const kinds = list(args.values, "kind") as EmbeddedKind[];
    const variables = list(args.values, "variable");
    const callees = list(args.values, "callee");
    const selector = text(args.values, "selector");
    const attribute = text(args.values, "attribute");
    const candidates = discoverEmbeddedData(document.body, {
      ...(kinds.length > 0 ? { kinds } : {}),
      ...(variables.length > 0 ? { variables } : {}),
      ...(callees.length > 0 ? { callees } : {}),
      ...(selector ? { selector } : {}),
      ...(attribute ? { attribute } : {}),
    });
    await emit(context, args.values, candidates);
    return EXIT.ok;
  },
};

export const metadataCommand: Command = {
  name: "metadata",
  summary:
    "Extract page metadata: title, meta tags, Open Graph, Twitter, links, JSON-LD, microdata.",
  usage: "<url|file|-> [options]",
  options: DOCUMENT_GROUPS,
  examples: [
    "scrapeloom metadata https://en.wikipedia.org/wiki/Web_scraping",
    "scrapeloom metadata page.html --base-url https://example.com/page",
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const document = await loadDocument(
      context.io,
      positional(args, 0, "URL, file, or -"),
      args.values,
      await network(context.io, args.values),
    );
    await emit(context, args.values, extractPageMetadata(document.body, document.url));
    return EXIT.ok;
  },
};

export const flightCommand: Command = {
  name: "flight",
  summary: "Decode React Server Components (Next.js App Router Flight) data.",
  usage: "<url|file|-> [options]",
  description:
    "Reads the inline Flight data of a Next.js App Router page (self.__next_f.push) or a standalone text/x-component response, and prints { root, chunks, elements, props }. Exits 1 when there is none.",
  options: [
    [
      "Flight",
      {
        select: {
          type: "string",
          value: "part",
          help: "Print only one part: root, chunks, elements, or props.",
        },
      },
    ],
    ...DOCUMENT_GROUPS,
  ],
  examples: ["scrapeloom flight https://nextjs.example/ --select props --format ndjson"],
  async run(context, args) {
    noMorePositionals(args, 1);
    const document = await loadDocument(
      context.io,
      positional(args, 0, "URL, file, or -"),
      args.values,
      await network(context.io, args.values),
    );
    const payload = parseFlight(document.body);
    if (!payload) {
      context.warn("No React Server Components data found");
      return EXIT.failure;
    }
    const select = text(args.values, "select");
    if (select !== undefined && !["root", "chunks", "elements", "props"].includes(select)) {
      throw new UsageError("--select must be root, chunks, elements, or props");
    }
    await emit(
      context,
      args.values,
      select ? (payload as unknown as Record<string, unknown>)[select] : payload,
    );
    return EXIT.ok;
  },
};

export const botCheckCommand: Command = {
  name: "bot-check",
  summary: "Detect bot-protection block and challenge pages.",
  usage: "<url|file|-> [options]",
  description:
    "Recognizes challenge and block pages from Cloudflare, Akamai, DataDome, PerimeterX/HUMAN, Imperva, AWS WAF, Kasada, Sucuri, F5, Vercel, Anubis, and Wordfence, plus unidentified captcha pages, from the status, headers, and body. Prints the detection (or null) and exits 1 when the page is blocked, so it can gate scripts. For a file, pass --status and -H with the response's headers.",
  options: [
    [
      "Response (files and stdin)",
      {
        status: {
          type: "string",
          value: "code",
          help: "The response status of a file or stdin. Default 200.",
        },
      },
    ],
    ...DOCUMENT_GROUPS,
  ],
  examples: ["scrapeloom bot-check https://shop.example/ && echo 'not blocked'"],
  async run(context, args) {
    noMorePositionals(args, 1);
    const net = await network(context.io, args.values);
    const document = await loadDocument(
      context.io,
      positional(args, 0, "URL, file, or -"),
      args.values,
      net,
    );
    let status = document.status;
    let headers = document.headers;
    if (document.local) {
      const raw = text(args.values, "status");
      if (raw !== undefined) status = Number(raw);
      if (!Number.isInteger(status) || status < 100 || status > 599) {
        throw new UsageError(`--status must be an HTTP status, got "${raw}"`);
      }
      headers = new Headers([...document.headers, ...Object.entries(net.headers)]);
    } else if (args.values.status !== undefined) {
      throw new UsageError("--status applies to files and stdin, not URLs");
    }
    const detection = detectBotProtection({ status, headers, body: document.body }) ?? null;
    await emit(context, args.values, detection);
    return detection ? EXIT.failure : EXIT.ok;
  },
};

export const linkHeaderCommand: Command = {
  name: "link-header",
  summary: "Parse an HTTP Link header (RFC 8288).",
  usage: "<value> [options]",
  options: [
    [
      "Link header",
      {
        "base-url": {
          type: "string",
          value: "url",
          help: "Resolve relative link targets against this URL.",
        },
      },
    ],
    ["Output", OUTPUT_OPTIONS],
  ],
  examples: [
    'scrapeloom link-header \'<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=9>; rel="last"\'',
  ],
  async run(context, args) {
    noMorePositionals(args, 1);
    const value = positional(args, 0, "header value");
    await emit(context, args.values, parseLinkHeader(value, text(args.values, "base-url")));
    return EXIT.ok;
  },
};
