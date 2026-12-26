import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { FetchLike } from "@scrapeloom/core";
import { getDefinition } from "@scrapeloom/definitions";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { parse as parseYaml } from "yaml";
import { COMMAND_GROUPS, type Io, main, VERSION } from "../src/index.ts";

const dir = mkdtempSync(join(tmpdir(), "scrapeloom-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const definitionFixtures = (name: string) =>
  resolve(import.meta.dirname, `../../definitions/tests/fixtures/${name}.json`);

const page = (body: string, init: ResponseInit & { url?: string } = {}) => {
  const response = new Response(body, {
    status: init.status ?? 200,
    headers: init.headers ?? { "content-type": "text/html; charset=utf-8" },
  });
  if (init.url) Object.defineProperty(response, "url", { value: init.url });
  return response;
};

const noNetwork: FetchLike = async (url) => {
  throw new Error(`unexpected request: ${url}`);
};

async function cli(
  argv: string[],
  options: { stdin?: string; fetch?: FetchLike; env?: Record<string, string> } = {},
) {
  let stdout = "";
  let stderr = "";
  const io: Io = {
    stdout: (text) => void (stdout += text),
    stderr: (text) => void (stderr += text),
    readStdin: async () => options.stdin ?? "",
    readFile: (path) => readFile(resolve(dir, path), "utf8"),
    writeFile: async (path, content) => {
      const target = resolve(dir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    cwd: dir,
    fetch: options.fetch ?? noNetwork,
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: options.env ?? {},
  };
  const code = await main(argv, io);
  return { code, stdout, stderr };
}

const file = (name: string, content: string) => {
  writeFileSync(join(dir, name), content);
  return name;
};

const TITLE = JSON.stringify({
  name: "title",
  inputs: {
    type: "object",
    properties: { url: { type: "string" }, limit: { type: "integer" } },
    required: ["url"],
  },
  source: { type: "html", url: "{+url}" },
  extract: { fields: { title: { css: "title" }, limit: { from: "inputs", path: "/limit" } } },
  example: { title: "Hello", limit: null },
});
const helloFetch: FetchLike = async (url) =>
  page("<html><head><title>Hello</title></head></html>", { url });

describe("help and errors", () => {
  test("--help lists every command, and each has its own help", async () => {
    const { code, stdout } = await cli(["--help"]);
    expect(code).toBe(0);
    for (const [, commands] of COMMAND_GROUPS) {
      for (const command of commands) {
        expect(stdout).toContain(command.name);
        const help = await cli([command.name, "--help"]);
        expect(help.code).toBe(0);
        expect(help.stdout).toContain(`Usage: scrapeloom ${command.name}`);
      }
    }
    expect((await cli(["help", "run"])).stdout).toContain("--input");
  });

  test("--version, unknown commands and options", async () => {
    expect((await cli(["--version"])).stdout).toBe(`${VERSION}\n`);
    const unknown = await cli(["scrape"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Unknown command "scrape"');
    const option = await cli(["run", "npm-package", "--bogus"]);
    expect(option.code).toBe(2);
    expect(option.stderr).toContain("Unknown option '--bogus'");
    expect((await cli(["run"])).code).toBe(2);
  });
});

describe("run", () => {
  test("a curated definition with its recorded fixtures", async () => {
    const { code, stdout } = await cli([
      "run",
      "npm-package",
      "--example",
      "--fixtures",
      definitionFixtures("npm-package"),
    ]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual(getDefinition("npm-package")!.example);
  });

  test("inline JSON, typed --input values, and --format", async () => {
    const { code, stdout } = await cli(
      ["run", TITLE, "-i", "url=https://a.example/", "-i", "limit=3", "-f", "compact"],
      { fetch: helloFetch },
    );
    expect(code).toBe(0);
    expect(stdout).toBe('{"title":"Hello","limit":3}\n');
  });

  test("key:=json, --inputs @file, and --url", async () => {
    file("inputs.json", JSON.stringify({ url: "https://a.example/", limit: 1 }));
    const fromFile = await cli(["run", TITLE, "--inputs", "@inputs.json", "-i", "limit:=7"], {
      fetch: helloFetch,
    });
    expect(JSON.parse(fromFile.stdout)).toEqual({ title: "Hello", limit: 7 });
    const fromUrl = await cli(["run", TITLE, "--url", "https://a.example/"], { fetch: helloFetch });
    expect(JSON.parse(fromUrl.stdout)).toEqual({ title: "Hello", limit: null });
  });

  test("a definition from a URL, as JSON or YAML", async () => {
    const yaml =
      "name: title\nsource: { type: html, url: https://a.example/ }\nextract: { css: title }\nexample: Hello\n";
    const requests: string[] = [];
    const fetch: FetchLike = async (url, init) => {
      requests.push(url);
      if (url === "https://weaver.example/api/public/definitions/abc.json") {
        expect(new Headers(init?.headers).get("accept")).toContain("application/json");
        return new Response(TITLE, { headers: { "content-type": "application/json" } });
      }
      if (url === "https://weaver.example/defs/title.yaml") {
        return new Response(yaml, { headers: { "content-type": "text/plain" } });
      }
      if (url === "https://weaver.example/missing.json") return new Response("", { status: 404 });
      return helloFetch(url, init);
    };
    const json = await cli(
      [
        "run",
        "https://weaver.example/api/public/definitions/abc.json",
        "--url",
        "https://a.example/",
      ],
      { fetch },
    );
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({ title: "Hello", limit: null });
    const fromYaml = await cli(["run", "https://weaver.example/defs/title.yaml"], { fetch });
    expect(JSON.parse(fromYaml.stdout)).toBe("Hello");
    const missing = await cli(["validate", "https://weaver.example/missing.json"], { fetch });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("HTTP 404");
    expect(requests.filter((url) => url.startsWith("https://weaver.example/"))).toHaveLength(3);
  });

  test("YAML from stdin, as NDJSON", async () => {
    const yaml = `name: items
source: { type: json, url: "https://api.example/items" }
extract: { path: /items }
example: []
`;
    const { code, stdout } = await cli(["run", "-", "-f", "ndjson"], {
      stdin: yaml,
      fetch: async () =>
        page('{"items":[{"id":1},{"id":2}]}', { headers: { "content-type": "application/json" } }),
    });
    expect(code).toBe(0);
    expect(stdout).toBe('{"id":1}\n{"id":2}\n');
  });

  test("--report, --output, and request headers", async () => {
    let sent: string | null = null;
    const { code, stdout } = await cli(
      [
        "run",
        TITLE,
        "-i",
        "url=https://a.example/",
        "--report",
        "-o",
        "out/report.json",
        "-H",
        "X-Token: abc",
      ],
      {
        fetch: async (url, init) => {
          sent = new Headers(init?.headers).get("x-token");
          return helloFetch(url, init);
        },
      },
    );
    expect(code).toBe(0);
    expect(stdout).toBe("");
    const report = JSON.parse(readFileSync(join(dir, "out/report.json"), "utf8"));
    expect(report.data.title).toBe("Hello");
    expect(report.fields.map((field: { path: string }) => field.path)).toEqual(["title", "limit"]);
    expect(sent).toBe("abc");
  });

  test("--record writes fixtures that --fixtures replays offline", async () => {
    const recorded = await cli(
      ["run", TITLE, "-i", "url=https://a.example/", "--record", "fixtures/title.json"],
      { fetch: helloFetch },
    );
    expect(recorded.code).toBe(0);
    const replayed = await cli([
      "run",
      TITLE,
      "-i",
      "url=https://a.example/",
      "--fixtures",
      "fixtures/title.json",
    ]);
    expect(replayed.stdout).toBe(recorded.stdout);
  });

  test("failures exit 1 with ScrapeLoom's error details", async () => {
    const missing = await cli(["run", "github-repository"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("INVALID_INPUT");
    expect(missing.stderr).toContain('required property "owner"');

    file(
      "broken.yaml",
      "name: broken\nsource:\n  type: htm\n  url: x\nextract: {}\nexample: null\n",
    );
    const invalid = await cli(["run", "broken.yaml"]);
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain("INVALID_DEFINITION");
    expect(invalid.stderr).toContain("broken.yaml:3:");

    const http = await cli(["run", TITLE, "-i", "url=https://a.example/"], {
      fetch: async (url) => page("gone", { status: 410, url }),
    });
    expect(http.code).toBe(1);
    expect(http.stderr).toContain("HTTP 410");

    const notFound = await cli(["run", "no-such-definition"]);
    expect(notFound.code).toBe(2);
    expect(notFound.stderr).toContain("is not a file");
  });

  test("--timeout gives up with a TIMEOUT error", async () => {
    const { code, stderr } = await cli(
      ["run", TITLE, "-i", "url=https://a.example/", "--timeout", "20"],
      {
        fetch: (_url, init) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
          ),
      },
    );
    expect(code).toBe(1);
    expect(stderr).toContain("TIMEOUT");
    expect(stderr).toContain("20 ms");
  });
});

describe("validate and convert", () => {
  test("validate reports every issue with its line and column, and exits 1", async () => {
    file("bad.yaml", "name: bad\nsource:\n  type: htm\n  url: x\nextract: {}\n");
    const { code, stdout } = await cli(["validate", "bad.yaml", "curated:feed"]);
    expect(code).toBe(1);
    expect(stdout).toContain("✗ bad.yaml");
    expect(stdout).toMatch(/bad\.yaml:3:\d+ \/source\/type/);
    expect(stdout).toContain("/example");
    expect(stdout).toContain("✓ curated:feed feed · format v1");

    const json = JSON.parse((await cli(["validate", "bad.yaml", "--json"])).stdout);
    expect(json[0]).toMatchObject({ source: "bad.yaml", valid: false });
    expect((await cli(["validate", "curated:*"])).code).toBe(0);
  });

  test("convert round-trips between JSON and YAML", async () => {
    const yaml = await cli(["convert", "curated:recipe"]);
    expect(parseYaml(yaml.stdout)).toEqual(getDefinition("recipe"));
    file("recipe.yaml", yaml.stdout);
    const json = await cli(["convert", "recipe.yaml"]);
    expect(JSON.parse(json.stdout)).toEqual(getDefinition("recipe"));
  });
});

describe("check and test", () => {
  test("check with fixtures: ok exits 0, a changed site exits 1", async () => {
    const ok = await cli(["check", "npm-package", "--fixtures", definitionFixtures("npm-package")]);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toMatch(/^ok\s+npm-package/);

    const definition = structuredClone(getDefinition("npm-package")!) as unknown as Record<
      string,
      unknown
    >;
    definition.example = { ...(definition.example as object), extra: "field" };
    file("npm.json", JSON.stringify(definition));
    const broken = await cli([
      "check",
      "npm.json",
      "--fixtures",
      definitionFixtures("npm-package"),
      "--json",
    ]);
    expect(broken.code).toBe(1);
    expect(JSON.parse(broken.stdout).status).toBe("broken");
  });

  test("check several definitions, and inputs need exactly one", async () => {
    const { code, stdout } = await cli([
      "check",
      "npm-package",
      "wikipedia-summary",
      "--fixtures",
      definitionFixtures("npm-package"),
      "--json",
    ]);
    expect(code).toBe(1);
    expect(JSON.parse(stdout).map((r: { status: string }) => r.status)).toEqual([
      "ok",
      "unreachable",
    ]);
    expect((await cli(["check", "npm-package", "feed", "--example"])).code).toBe(2);
  });

  test("test compares exactly, and --update rewrites the example keeping YAML comments", async () => {
    const pass = await cli([
      "test",
      "npm-package",
      "--fixtures",
      definitionFixtures("npm-package"),
    ]);
    expect(pass.code).toBe(0);
    expect(pass.stdout).toContain("matches its example");

    file(
      "title.yaml",
      `# A page title.\nname: title\nsource: { type: html, url: "https://a.example/" }\nextract: { css: title }\nexample: Old\n`,
    );
    await cli(["run", "title.yaml", "--record", "title.fixtures.json"], { fetch: helloFetch });
    const fail = await cli(["test", "title.yaml", "--fixtures", "title.fixtures.json"]);
    expect(fail.code).toBe(1);
    expect(fail.stdout).toContain('is "Hello", expected "Old"');

    const update = await cli([
      "test",
      "title.yaml",
      "--fixtures",
      "title.fixtures.json",
      "--update",
    ]);
    expect(update.code).toBe(0);
    const updated = readFileSync(join(dir, "title.yaml"), "utf8");
    expect(updated).toContain("# A page title.");
    expect(updated).toContain("example: Hello");
    expect((await cli(["test", "title.yaml", "--fixtures", "title.fixtures.json"])).code).toBe(0);
  });
});

describe("inspect", () => {
  const html = `<!doctype html><html><head><title>Shop</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Lamp","offers":{"price":"20","priceCurrency":"EUR"}}</script>
</head><body><h1>Lamp</h1></body></html>`;

  test("a saved file: the report, one suggestion, and --save", async () => {
    file("shop.html", html);
    const report = await cli(["inspect", "shop.html", "--base-url", "https://shop.example/lamp"]);
    expect(report.code).toBe(0);
    expect(report.stdout).toContain("JSON-LD");
    expect(report.stdout).toContain("Product");
    expect(report.stdout).toMatch(/Suggestions \(\d+\)/);

    const one = await cli([
      "inspect",
      "shop.html",
      "--base-url",
      "https://shop.example/lamp",
      "-s",
      "1",
    ]);
    const definition = JSON.parse(one.stdout);
    expect(definition.source.url).toBe("https://shop.example/lamp");
    expect(definition.example).not.toBeNull();

    const saved = await cli([
      "inspect",
      "shop.html",
      "--base-url",
      "https://shop.example/lamp",
      "--save",
      "suggestions",
      "-f",
      "yaml",
    ]);
    expect(saved.code).toBe(0);
    expect(saved.stderr).toContain(join("suggestions", `${definition.name}.yaml`));
    const json = JSON.parse((await cli(["inspect", "-", "--json"], { stdin: html })).stdout);
    expect(json.jsonLd[0].types).toEqual(["Product"]);
  });

  test("a POST: -d sends the body, and suggestions keep the method and body", async () => {
    let sent: { method?: string; body?: unknown } = {};
    const { code, stdout } = await cli(
      ["inspect", "https://api.example/search", "-d", '{"q":"lamps"}', "-s", "1"],
      {
        fetch: async (url, init) => {
          sent = { method: init?.method, body: init?.body };
          return page('{"items":[{"id":1}]}', {
            url,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    expect(code).toBe(0);
    expect(sent).toEqual({ method: "POST", body: '{"q":"lamps"}' });
    expect(JSON.parse(stdout).source.request).toEqual({
      method: "POST",
      body: { type: "json", value: { q: "lamps" } },
    });
    expect((await cli(["inspect", "https://api.example/", "-X", "GET", "-d", "x"])).code).toBe(2);
  });
});

describe("catalog and URLs", () => {
  test("definitions, show, find, and match", async () => {
    const list = await cli(["definitions", "--category", "api"]);
    expect(list.stdout).toContain("github-repository");
    expect(list.stdout).not.toContain("recipe");
    const show = await cli(["definitions", "show", "feed"]);
    expect(JSON.parse(show.stdout)).toEqual(getDefinition("feed"));

    const find = await cli(["find", "https://github.com/cli/cli"]);
    expect(find.stdout).toMatch(/^github-repository \(pattern\) /m);
    expect(find.stderr).toContain("generic definitions");

    const match = await cli([
      "match",
      "github-repository",
      "https://github.com/cli/cli/tree/trunk",
      "-f",
      "compact",
    ]);
    expect(JSON.parse(match.stdout)).toEqual({
      inputs: { repo: "cli", owner: "cli" },
      match: "pattern",
    });
    expect((await cli(["match", "npm-package", "https://github.com/cli/cli"])).code).toBe(1);
  });

  test("schema prints the definition JSON Schema", async () => {
    const schema = JSON.parse((await cli(["schema"])).stdout);
    expect(schema.$id).toContain("scraper-definition.schema.json");
  });
});

describe("utilities", () => {
  test("template and link-header", async () => {
    const expanded = await cli([
      "template",
      "https://api.example/items{?page,tags*}",
      "-v",
      "page=2",
      "-v",
      'tags:=["a","b"]',
    ]);
    expect(expanded.stdout).toBe("https://api.example/items?page=2&tags=a&tags=b\n");
    expect((await cli(["template", "{+base}{/path}{?q}", "--variables"])).stdout).toBe(
      '["base","path","q"]\n',
    );
    const links = await cli([
      "link-header",
      '</items?page=2>; rel="next"',
      "--base-url",
      "https://api.example/",
      "-f",
      "compact",
    ]);
    expect(JSON.parse(links.stdout)).toEqual([
      { href: "https://api.example/items?page=2", rel: ["next"] },
    ]);
  });

  test("embedded, metadata, flight, and bot-check on files and URLs", async () => {
    file(
      "page.html",
      `<html><head><title>T</title><meta property="og:title" content="OG"><script>window.__STATE__ = {"a":1}</script></head></html>`,
    );
    const embedded = JSON.parse(
      (await cli(["embedded", "page.html", "--variable", "window.__STATE__"])).stdout,
    );
    expect(embedded[0]).toMatchObject({ kind: "assignment", value: { a: 1 } });

    const metadata = JSON.parse(
      (
        await cli(["metadata", "https://a.example/", "-f", "compact"], {
          fetch: async (url) => page(readFileSync(join(dir, "page.html"), "utf8"), { url }),
        })
      ).stdout,
    );
    expect(metadata.title).toBe("T");
    expect(metadata.url).toBe("https://a.example/");

    const flight = await cli(["flight", "page.html"]);
    expect(flight.code).toBe(1);
    expect(flight.stderr).toContain("No React Server Components data");

    const clean = await cli(["bot-check", "page.html"]);
    expect(clean).toMatchObject({ code: 0, stdout: "null\n" });
    const blocked = await cli(["bot-check", "https://a.example/"], {
      fetch: async (url) =>
        page("<title>Just a moment...</title>", {
          url,
          status: 403,
          headers: {
            "content-type": "text/html",
            "cf-mitigated": "challenge",
            server: "cloudflare",
          },
        }),
    });
    expect(blocked.code).toBe(1);
    expect(JSON.parse(blocked.stdout).provider).toBe("cloudflare");
  });
});

describe("commands and docs", () => {
  const docs = readFileSync(resolve(import.meta.dirname, "../../../docs/cli.md"), "utf8");
  const commands = COMMAND_GROUPS.flatMap(([, list]) => list);

  test.each(commands.map((command) => ({ name: command.name, command })))(
    "$name: unique short options, and every option is in docs/cli.md",
    ({ command }) => {
      expect(docs).toContain(`### ${command.name}\n`);
      const shorts = new Map<string, string>();
      for (const [, options] of command.options) {
        for (const [name, spec] of Object.entries(options)) {
          if (spec.short) {
            expect(shorts.get(spec.short), `-${spec.short}`).toBeUndefined();
            shorts.set(spec.short, name);
          }
          const flag =
            spec.type === "boolean" && spec.default === true ? `--no-${name}` : `--${name}`;
          const label = spec.short ? `\`-${spec.short}, ${flag}` : `\`${flag}`;
          if (name !== "help") expect(docs, flag).toContain(label);
        }
      }
    },
  );
});
