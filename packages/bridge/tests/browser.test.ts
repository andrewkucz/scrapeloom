/**
 * The bridge in a real browser, against a sign-in site on localhost: what a server does through
 * it (draft a sign-in from a snapshot, sign in, hand the session over, record a task, extract a
 * list), and the rules that keep it from being a remote browser anyone can drive. Commands go
 * through `answerCommand`, as they do from the WebSocket.
 *
 * Uses Playwright's Chromium (`vp run install-browser`), or an installed Chrome when that's
 * missing; skipped when neither starts.
 */
import {
  type BridgeMessage,
  checkSession,
  detectCandidates,
  detectLoginForm,
  draftSignIn,
  executeHttpCapability,
  type PageSnapshot,
  parseCapability,
  sessionFetch,
  sessionFromState,
  type SessionState,
  type SignInStep,
} from "@scrapeloom/sites";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { answerCommand, BrowserController, silentLogger } from "../src/index.ts";
import { type FixtureSite, startFixtureSite } from "../src/testing/index.ts";

/** The first browser that starts: Playwright's Chromium, else an installed Chrome. */
async function findChannel(): Promise<string | null> {
  for (const channel of ["chromium", "chrome"]) {
    try {
      const browser = await chromium.launch({ channel, headless: true });
      await browser.close();
      return channel;
    } catch {
      // Not installed; try the next one.
    }
  }
  return null;
}

const channel = await findChannel();
if (!channel) {
  console.warn(
    "Skipping the browser tests: no Chromium (vp run install-browser in packages/bridge) or Chrome.",
  );
}

const EMAIL = "reader@fixture.test";
const PASSWORD = "correct horse battery staple";

describe.skipIf(!channel)("bridge in a browser", () => {
  let site: FixtureSite;
  let controller: BrowserController;
  let n = 0;

  /** Sends one command the way the server would and returns its result's data. */
  async function send<T = Record<string, unknown>>(cmd: Record<string, unknown>): Promise<T> {
    const reply = (await answerCommand(controller, silentLogger, String(++n), cmd)) as Extract<
      BridgeMessage,
      { t: "result" }
    >;
    if (!reply.ok) throw Object.assign(new Error(reply.error), { code: reply.code });
    return reply.data as T;
  }

  /** The failure code of a command that should fail. */
  async function refusal(cmd: Record<string, unknown>): Promise<string> {
    const reply = (await answerCommand(controller, silentLogger, String(++n), cmd)) as Extract<
      BridgeMessage,
      { t: "result" }
    >;
    if (reply.ok) throw new Error(`${String(cmd.op)} was not refused`);
    return reply.code;
  }

  beforeAll(async () => {
    site = await startFixtureSite({ email: EMAIL, password: PASSWORD });
    controller = new BrowserController({
      headless: true,
      allowPrivate: true,
      channel: channel ?? undefined,
    });
  });

  afterAll(async () => {
    await controller?.shutdown();
    await site?.close();
  });

  let state: SessionState;

  it("drafts a sign-in from a snapshot, signs in with it, and hands the session over", async () => {
    await send({ op: "open", session: "signin", domains: ["localhost"] });
    await send({ op: "navigate", session: "signin", url: `${site.url}/login` });
    const snapshot = await send<PageSnapshot>({ op: "snapshot", session: "signin" });
    const form = detectLoginForm(snapshot);
    expect(form?.kind).toBe("password");
    const def = draftSignIn({
      startUrl: site.url,
      siteDomains: ["localhost"],
      formPage: snapshot,
      form: form!,
    });
    expect(def.loginUrl).toBe(`${site.url}/login`);

    // What a server's runner does with the steps: credentials go through `fillSecret`.
    const values = { username: EMAIL, password: PASSWORD, totp: "" };
    for (const step of def.steps as SignInStep[]) {
      if (step.op === "fill" && step.credential) {
        await send({
          op: "fillSecret",
          session: "signin",
          target: step.target,
          value: values[step.credential],
          domains: ["localhost"],
        });
      } else if (step.op === "click") {
        await send({ op: "click", session: "signin", target: step.target });
      } else if (step.op === "press") {
        await send({ op: "press", session: "signin", key: step.key, target: step.target });
      }
    }
    await send({ op: "waitFor", session: "signin", urlIncludes: "/", timeoutMs: 5_000 });
    const check = await send({ op: "check", session: "signin", check: def.success });
    expect(check).toMatchObject({ ok: true, failures: [] });
    expect(site.attempts).toBe(1);

    const handed = await send<{ state: SessionState["storageState"]; userAgent: string }>({
      op: "storageState",
      session: "signin",
    });
    expect(handed.state.cookies.map((c) => c.name)).toContain("sid");
    state = { storageState: handed.state, userAgent: handed.userAgent };
  });

  it("never reports what it typed", async () => {
    const scrubbed = controller.scrub("signin", { echo: `typed ${PASSWORD} here` });
    expect(JSON.stringify(scrubbed)).not.toContain(PASSWORD);
    const network = await send({ op: "network", session: "signin" });
    expect(JSON.stringify(network)).not.toContain(PASSWORD);
  });

  it("lets HTTP code use the session on the site's domains only", async () => {
    const session = sessionFromState(state, null, ["localhost"]);
    const sf = sessionFetch(session);
    const items = await (await sf.fetch(`${site.url}/api/items`)).json();
    expect(items).toHaveLength(2);
    await expect(sf.fetch("https://elsewhere.example/api")).rejects.toThrow(/elsewhere.example/);

    const capability = parseCapability({
      version: 1,
      key: "items.search",
      name: "Search items",
      effect: "read",
      input: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
      output: { type: "array" },
      execution: {
        kind: "http",
        request: { method: "GET", url: `${site.url}/api/items`, query: { q: "{{input.q}}" } },
        response: {},
      },
    });
    expect(capability.ok, JSON.stringify(capability)).toBe(true);
    const run = await executeHttpCapability(
      capability.ok ? capability.definition : (null as never),
      { q: "fir" },
      { session, domains: ["localhost"] },
    );
    expect(run).toMatchObject({ ok: true, output: [{ name: "First" }] });
  });

  it("records a task without the session's secrets and finds its request", async () => {
    await send({
      op: "open",
      session: "rec",
      domains: ["localhost"],
      storageState: state.storageState,
    });
    await send({ op: "record", session: "rec", on: true });
    await send({ op: "navigate", session: "rec", url: `${site.url}/items` });
    await send({ op: "waitFor", session: "rec", target: { css: "#list li" }, timeoutMs: 5_000 });
    const { capture } = await send<{ capture: Parameters<typeof detectCandidates>[0] }>({
      op: "capture",
      session: "rec",
    });
    const sid = state.storageState.cookies.find((c) => c.name === "sid")!.value;
    expect(JSON.stringify(capture)).not.toContain(sid);
    expect(JSON.stringify(capture)).not.toContain(PASSWORD);
    const candidates = detectCandidates(capture, ["localhost"]);
    expect(candidates.map((c) => c.label)).toContain("GET /api/items");
  });

  it("extracts a list with the fixed script, never field values", async () => {
    await send({ op: "navigate", session: "rec", url: `${site.url}/catalog` });
    const { items } = await send<{ items: unknown[] }>({
      op: "extract",
      session: "rec",
      container: "li.product",
      fields: [
        { name: "title", css: "h2" },
        { name: "link", css: "a", attribute: "href" },
      ],
    });
    expect(items).toEqual([
      { title: "First", link: `${site.url}/catalog/1` },
      { title: "Second", link: `${site.url}/catalog/2` },
    ]);
    expect(
      await refusal({
        op: "extract",
        session: "rec",
        fields: [{ name: "pw", css: "input", attribute: "VALUE" }],
      }),
    ).toBe("invalid");
  });

  it("stays inside the session's domains", async () => {
    expect(
      await refusal({ op: "navigate", session: "rec", url: "https://elsewhere.example/" }),
    ).toBe("domain");
    // Only http and https: the protocol itself refuses other schemes.
    expect(await refusal({ op: "navigate", session: "rec", url: "file:///etc/passwd" })).toBe(
      "invalid",
    );
  });

  it("types a credential only into a field on the credential domains", async () => {
    await send({ op: "open", session: "guard", domains: ["localhost"] });
    await send({ op: "navigate", session: "guard", url: `${site.url}/login` });
    const code = await refusal({
      op: "fillSecret",
      session: "guard",
      target: { css: "#password" },
      value: "not-for-this-site",
      domains: ["accounts.example"],
    });
    expect(code).toBe("domain");
    const typed = await send({
      op: "extract",
      session: "guard",
      fields: [{ name: "type", css: "#password", attribute: "type" }],
    });
    expect(typed).toMatchObject({ items: [{ type: "password" }] });
    await send({ op: "close", session: "guard" });
    expect(await refusal({ op: "snapshot", session: "guard" })).toBe("no_session");
  });

  it("refuses private addresses unless allowed", async () => {
    const strict = new BrowserController({
      headless: true,
      allowPrivate: false,
      channel: channel ?? undefined,
      resolve: async () => ["10.0.0.7"],
    });
    try {
      await strict.run({ op: "open", session: "p", domains: ["localhost", "intranet.example"] });
      await expect(
        strict.run({ op: "navigate", session: "p", url: `${site.url}/` }),
      ).rejects.toMatchObject({ code: "private" });
      // A public name that points at the home network is refused too.
      await expect(
        strict.run({ op: "navigate", session: "p", url: "https://intranet.example/" }),
      ).rejects.toMatchObject({ code: "private" });
    } finally {
      await strict.shutdown();
    }
  });

  it("blocks requests to private addresses and won't read a page that lands on one", async () => {
    // A "public" site (public.test, mapped to loopback inside the browser) whose page tries to
    // reach a private address, and which redirects to one.
    let lanHits = 0;
    const lan = createServer((req, res) => {
      if (req.url === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          `<title>Public</title><h1>Public page</h1><img src="http://127.0.0.1:${port}/ping">` +
            `<script>fetch("http://127.0.0.1:${port}/ping").catch(() => {});</script>`,
        );
      } else if (req.url === "/redirect") {
        res.writeHead(302, { location: `http://127.0.0.1:${port}/secret` });
        res.end();
      } else {
        if (req.url === "/ping") lanHits++;
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<title>Router</title><h1>LAN SECRET</h1>");
      }
    });
    await new Promise<void>((r) => lan.listen(0, "127.0.0.1", r));
    const port = (lan.address() as AddressInfo).port;
    const strict = new BrowserController({
      headless: true,
      allowPrivate: false,
      channel: channel ?? undefined,
      args: ["--host-resolver-rules=MAP public.test 127.0.0.1"],
      resolve: async (host) => (host === "public.test" ? ["93.184.216.34"] : ["10.0.0.7"]),
    });
    try {
      await strict.run({ op: "open", session: "lan", domains: ["public.test"] });
      await strict.run({ op: "navigate", session: "lan", url: `http://public.test:${port}/` });
      const snap = (await strict.run({ op: "snapshot", session: "lan" })) as PageSnapshot;
      expect(snap.headings).toContain("Public page");
      // The image and the page's own fetch to 127.0.0.1 never left the browser.
      await new Promise((r) => setTimeout(r, 300));
      expect(lanHits).toBe(0);

      // Through a redirect: either the hop is blocked, or the page can't be read.
      await strict
        .run({ op: "navigate", session: "lan", url: `http://public.test:${port}/redirect` })
        .catch(() => {});
      for (const op of ["snapshot", "extract", "screenshot"] as const) {
        const cmd =
          op === "extract"
            ? { op, session: "lan", fields: [{ name: "h", css: "h1" }] }
            : { op, session: "lan" };
        const result = await strict.run(cmd as never).catch((e: { code?: string }) => e);
        expect(JSON.stringify(result)).not.toContain("LAN SECRET");
        if (result instanceof Error) expect((result as { code?: string }).code).toBe("private");
      }
    } finally {
      await strict.shutdown();
      await new Promise<void>((r) => lan.close(() => r()));
    }
  });

  it("notices when the site ends the session", async () => {
    const session = sessionFromState(state, null, ["localhost"]);
    const check = { mode: "http" as const, url: `${site.url}/api/me`, status: 200 };
    expect((await checkSession({ check, session })).outcome).toBe("authenticated");
    site.expireSessions();
    expect((await checkSession({ check, session })).outcome).toBe("expired");
  });
});
