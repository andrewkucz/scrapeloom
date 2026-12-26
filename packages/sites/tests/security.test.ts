/** The guards that keep secrets in and costs bounded: limits, masking, private hosts. */
import { describe, expect, it } from "vite-plus/test";

import { type CapabilityDefinition, parseCapability } from "../src/capability.ts";
import {
  type CapturedExchange,
  MASK,
  detectCandidates,
  exchangeForModel,
  isSecretKey,
  maskBody,
  redactCapture,
} from "../src/capture.ts";
import { isPrivateHost } from "../src/domains.ts";
import { evaluateMapping, MappingError } from "../src/evaluate.ts";
import { executeHttpCapability } from "../src/http-capability.ts";
import { execInWindows, readTextCapped, regexProblem, REGEX_WINDOW } from "../src/limits.ts";
import { checkSession, type Session } from "../src/session.ts";
import { parseSignIn, type SignInDefinition } from "../src/sign-in.ts";

/** A response whose body never ends (a stream of `x`). */
function endless(headers: Record<string, string> = {}): Response {
  const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
    }),
    { headers },
  );
}

const session: Session = { domains: ["shop.example.com"], cookies: [], headers: {} };

const capability = (over: Partial<CapabilityDefinition> = {}): CapabilityDefinition => ({
  version: 1,
  key: "orders.list",
  name: "List orders",
  effect: "read",
  input: { type: "object", properties: {} },
  output: {},
  execution: {
    kind: "http",
    request: { method: "GET", url: "https://shop.example.com/api/orders" },
    response: {},
  },
  ...over,
});

const signIn = (over: Partial<SignInDefinition> = {}): SignInDefinition => ({
  version: 1,
  strategy: "form",
  loginUrl: "https://shop.example.com/login",
  steps: [
    { op: "fill", target: { css: "#email" }, credential: "username" },
    { op: "fill", target: { css: "#password" }, credential: "password" },
    { op: "press", key: "Enter" },
  ],
  success: { urlExcludes: ["/login"] },
  check: { mode: "http", url: "https://shop.example.com/account", pattern: "sign out" },
  ...over,
});

const exchange = (over: Partial<CapturedExchange>): CapturedExchange => ({
  method: "POST",
  url: "https://shop.example.com/session",
  status: 200,
  resourceType: "fetch",
  contentType: "application/json",
  requestHeaders: { "content-type": "application/json" },
  droppedHeaders: [],
  requestBody: null,
  responseBody: JSON.stringify({ ok: true }),
  truncated: false,
  at: 1,
  ...over,
});

describe("mapping limits", () => {
  it("still evaluates ordinary mappings", async () => {
    expect(
      await evaluateMapping("items.{ 'n': name }", { items: [{ name: "a" }, { name: "b" }] }),
    ).toEqual([{ n: "a" }, { n: "b" }]);
  });

  it("stops runaway recursion and huge maps close to the time limit", async () => {
    for (const expr of [
      "($f := function($n){ $f($n + 1) }; $f(0))",
      "$count($map([1..3000000], function($v){ $v * 2 }))",
      "($f := function($n){ $n > 0 ? 1 + $f($n - 1) : 0 }; $f(100000))",
    ]) {
      const started = Date.now();
      const error = await evaluateMapping(expr, {}, { timeoutMs: 200 }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MappingError);
      expect(Date.now() - started).toBeLessThan(1_000);
    }
  });

  it("refuses ranges and sequences that are too long", async () => {
    await expect(evaluateMapping("$count([1..20000000])", {})).rejects.toThrow(/range/);
    await expect(evaluateMapping("$count([1..2000000])", {})).rejects.toThrow(/sequence/);
  });
});

describe("private hosts", () => {
  it("catches IPv4 in every notation and IPv6 forms of private IPv4", () => {
    for (const h of [
      "127.0.0.1",
      "2130706433",
      "0x7f.1",
      "0177.0.0.1",
      "0.0.0.0",
      "100.64.0.1",
      "169.254.169.254",
      "224.0.0.1",
      "255.255.255.255",
      "[::ffff:7f00:1]",
      "[::ffff:127.0.0.1]",
      "::ffff:a9fe:a9fe",
      "[::ffff:a00:1]",
      "[::ffff:c0a8:101]",
      "[64:ff9b::7f00:1]",
      "[64:ff9b::a9fe:a9fe]",
      "[2002:c0a8:101::1]",
      "[::127.0.0.1]",
      "[::]",
      "[::1]",
      "[fe80::1]",
      "[fc00::1]",
      "[fd12:3456::1]",
      "[ff02::1]",
    ]) {
      expect(isPrivateHost(h), h).toBe(true);
    }
  });

  it("catches local names, also with a trailing dot", () => {
    for (const h of [
      "localhost",
      "localhost.",
      "LOCALHOST..",
      "app.localhost.",
      "metadata.google.internal.",
      "foo.local.",
      "nas.home.arpa.",
      "router",
      "router.",
    ]) {
      expect(isPrivateHost(h), h).toBe(true);
    }
  });

  it("leaves public hosts alone", () => {
    for (const h of [
      "example.com",
      "example.com.",
      "8.8.8.8",
      "172.32.0.1",
      "[2001:db8::1]",
      "[2606:4700::1111]",
      "[::ffff:808:808]",
      "[64:ff9b::808:808]",
    ]) {
      expect(isPrivateHost(h), h).toBe(false);
    }
  });
});

describe("body and pattern limits", () => {
  it("reads bodies only up to the cap", async () => {
    const read = await readTextCapped(endless(), 200_000);
    expect(read.truncated).toBe(true);
    expect(read.text.length).toBe(200_000);
    const declared = await readTextCapped(
      new Response("x", { headers: { "content-length": "999999999" } }),
      1_000,
    );
    expect(declared).toMatchObject({ truncated: true, text: "" });
    expect(await readTextCapped(new Response("héllo"), 1_000)).toMatchObject({
      text: "héllo",
      truncated: false,
    });
  });

  it("fails a capability whose response never ends, instead of buffering it", async () => {
    const run = await executeHttpCapability(
      capability(),
      {},
      {
        domains: session.domains,
        session,
        fetch: async () => endless({ "content-type": "application/json" }),
      },
    );
    expect(run).toMatchObject({ ok: false, error: expect.stringContaining("over 5 MB") });
  });

  it("checks a session on an endless page from its first part", async () => {
    const outcome = await checkSession({
      check: { mode: "http", url: "https://shop.example.com/account", pattern: "never there" },
      session,
      fetch: async () => endless({ "content-type": "text/html" }),
    });
    expect(outcome.outcome).toBe("expired");
  });

  it("refuses patterns that can backtrack catastrophically", () => {
    for (const p of [
      "(a+)+$",
      "(a|ab)*c",
      "(\\w+\\s?)*$",
      "(x+x+)+y",
      "(.*a){12}",
      "(\\d+,){3}",
      "(a)\\1",
      ".*.*.*.*x",
    ]) {
      expect(regexProblem(p), p).not.toBeNull();
    }
    for (const p of [
      "sign out|log out",
      '"loggedIn":\\s*true',
      "[a-z]+@[a-z]+\\.com",
      "(?:my )?account",
      'csrf[^>]*value="([^"]+)"',
      "(?<token>[A-Za-z0-9]{20,40})",
      "\\p{L}+",
    ]) {
      expect(regexProblem(p), p).toBeNull();
    }
    expect(
      parseSignIn(
        signIn({ check: { mode: "http", url: "https://shop.example.com/a", pattern: "(a+)+$" } }),
      ).ok,
    ).toBe(false);
    const prelude = capability({
      execution: {
        kind: "http",
        prelude: {
          url: "https://shop.example.com/",
          values: [{ from: "regex", name: "csrf", pattern: "(a|aa)+" }],
        },
        request: { method: "GET", url: "https://shop.example.com/api/orders" },
        response: {},
      },
    });
    expect(parseCapability(prelude).ok).toBe(false);
  });

  it("finds a match past the first window", () => {
    const text = `${"x".repeat(REGEX_WINDOW * 2 + 10)}signed in as ann`;
    expect(execInWindows(/signed in as (\w+)/i, text)?.[1]).toBe("ann");
    expect(execInWindows(/nowhere/, text)).toBeNull();
  });
});

describe("prelude values stay in the request", () => {
  const withPrelude = (output: string, header = "x-csrf"): CapabilityDefinition =>
    capability({
      execution: {
        kind: "http",
        prelude: {
          url: "https://shop.example.com/",
          values: [
            { from: "cookie", name: "sid", cookie: "session_id" },
            { from: "header", name: "h", header },
          ],
        },
        request: {
          method: "GET",
          url: "https://shop.example.com/api/orders",
          headers: { "x-csrf": "{{prelude.h}}" },
        },
        response: { output },
      },
    });

  it("refuses Set-Cookie as a prelude header and prelude in the output", () => {
    expect(parseCapability(withPrelude("body")).ok).toBe(true);
    expect(parseCapability(withPrelude("body", "Set-Cookie")).ok).toBe(false);
    const leak = parseCapability(withPrelude('{"leak": prelude.sid}'));
    expect(leak.ok).toBe(false);
    if (!leak.ok) expect(leak.issues[0]!.message).toMatch(/request only/);
  });

  it("doesn't give the output mapping prelude values at run time", async () => {
    const def = withPrelude("body");
    // Bypass parsing: even a definition that reads `prelude` in its output gets nothing.
    (def.execution as { response: { output: string } }).response.output =
      '{"leak": $string($$.prelude.sid)}';
    const run = await executeHttpCapability(
      def,
      {},
      {
        domains: session.domains,
        session: {
          ...session,
          cookies: [
            {
              name: "session_id",
              value: "SECRET-SID",
              domain: "shop.example.com",
              path: "/",
              expires: -1,
              httpOnly: true,
              secure: true,
              sameSite: "Lax",
            },
          ],
        },
        fetch: async () =>
          new Response(JSON.stringify({ orders: [] }), {
            headers: { "content-type": "application/json", "x-csrf": "tok" },
          }),
      },
    );
    expect(run.ok).toBe(true);
    expect(JSON.stringify(run)).not.toContain("SECRET-SID");
  });
});

describe("recording redaction", () => {
  it("knows secret keys by their parts, in several languages", () => {
    for (const k of [
      "password",
      "user[password]",
      "user%5Bpassword%5D",
      "login[pass]",
      "pass",
      "pw",
      "pwd",
      "pin",
      "pin_code",
      "passcode",
      "newPassword",
      "password_confirmation",
      "otp",
      "totp_code",
      "mfa_code",
      "verification_code",
      "client_secret",
      "access_token",
      "Passwort",
      "kennwort",
      "mot_de_passe",
      "contraseña",
      "senha",
      "api-key",
      "x_csrf",
      "card_number",
      "cvv",
    ]) {
      expect(isSecretKey(k), k).toBe(true);
    }
    for (const k of [
      "q",
      "page",
      "sku",
      "qty",
      "name",
      "email",
      "passengers",
      "pinned",
      "keyword",
    ]) {
      expect(isSecretKey(k), k).toBe(false);
    }
  });

  it("masks form, bracketed and multipart bodies", () => {
    const form = "user%5Bemail%5D=a%40b.c&user%5Bpassword%5D=hunter2%21x";
    for (const ct of ["application/x-www-form-urlencoded", null, "text/plain"]) {
      const masked = maskBody(form, ct)!;
      expect(masked, String(ct)).not.toContain("hunter2");
      expect(new URLSearchParams(masked).get("user[email]")).toBe("a@b.c");
    }
    const multipart = [
      "--XyZ",
      'Content-Disposition: form-data; name="username"',
      "",
      "ann",
      "--XyZ",
      'Content-Disposition: form-data; name="login[pass]"',
      "",
      "hunter2!x",
      "--XyZ--",
    ].join("\r\n");
    const masked = maskBody(multipart, "multipart/form-data; boundary=XyZ")!;
    expect(masked).not.toContain("hunter2");
    expect(masked).toContain("ann");
    expect(masked).toContain(MASK);
  });

  it("never turns a secret into an input default", () => {
    const capture = redactCapture({
      actions: [],
      exchanges: [
        exchange({
          resourceType: "document",
          contentType: "text/html",
          requestHeaders: { "content-type": "application/x-www-form-urlencoded" },
          requestBody: "user%5Bemail%5D=a%40b.c&user%5Bpassword%5D=hunter2%21x&remember=1",
          responseBody: "<html></html>",
        }),
        exchange({
          url: "https://shop.example.com/api/profile?api_key=k123456",
          requestBody: JSON.stringify({ name: "Ann", auth: { pin: "1234" }, pw: "hunter2!x" }),
        }),
      ],
    });
    const drafts = detectCandidates(capture, ["shop.example.com"]);
    expect(drafts.length).toBe(2);
    const text = JSON.stringify(drafts);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("1234");
    expect(text).not.toContain("k123456");
    expect(text).not.toContain(MASK);
    const form = drafts.find((d) => d.kind === "form")!;
    expect(form.draft.input).toMatchObject({
      properties: {
        "user[email]": { type: "string", default: "a@b.c" },
        "user[password]": { type: "string" },
      },
    });
    expect(
      (form.draft.input.properties as Record<string, object>)["user[password]"],
    ).not.toHaveProperty("default");
  });

  it("shows the model GraphQL code without its literals, and nothing else with values", () => {
    const notGraphql = exchangeForModel(
      exchange({ requestBody: JSON.stringify({ query: "lamps", password: "hunter2!x", n: 3 }) }),
      { samples: 0 },
    );
    expect(JSON.stringify(notGraphql)).not.toContain("hunter2");
    expect(JSON.stringify(notGraphql)).not.toContain("lamps");
    const gql = exchangeForModel(
      exchange({
        url: "https://shop.example.com/graphql",
        requestBody: JSON.stringify({
          query: 'mutation Login { login(email: "ann@x.test", password: "hunter2!x") { id } }',
          operationName: "Login",
          variables: { remember: true },
          extensions: { persistedQuery: { sha256Hash: "abc123" } },
        }),
      }),
      { samples: 0 },
    );
    const text = JSON.stringify(gql);
    expect(text).toContain("mutation Login");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("ann@x.test");
    expect(text).not.toContain("abc123");
  });
});
