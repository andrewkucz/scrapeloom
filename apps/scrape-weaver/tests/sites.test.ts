/**
 * Sites: CRUD (internal and v1), sign-in versions, runs through a fake bridge (sign-in with
 * sealed credentials, hand-over, cancel), the AI proposer's limits, interrupted runs and the
 * session-check scheduler. No live calls: fetch is stubbed and the bridge is in memory.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { bridges } from "../server/bridge/registry.ts";
import { db } from "../server/db/database.ts";
import { newId } from "../server/ids.ts";
import { SessionCheckScheduler } from "../server/sites/checks.ts";
import { runner, runnerOptions } from "../server/sites/runner.ts";
import { checkSiteSession, loadSession, sessionRow } from "../server/sites/sessions.ts";
import { failInterruptedRuns } from "../server/sites/store.ts";
import { type Command, fakeBridge, snapshot } from "./fake-bridge.ts";
import {
  apiToken,
  call,
  connectionRow,
  cookie,
  makeUser,
  sessionCookie,
  signIn,
  stubFetch,
} from "./helpers.ts";

beforeAll(() => {
  runnerOptions.pollMs = 10;
  runnerOptions.settleMs = 300;
  runnerOptions.pauseScale = 0;
});

afterEach(async () => {
  await runner.idle();
  bridges.closeAll();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const PASSWORD = "s3cret-pw-!";

async function owner() {
  const user = await makeUser();
  return { user, cookie: await sessionCookie(user.email), token: await apiToken(user.id) };
}

type Owner = Awaited<ReturnType<typeof owner>>;

async function createShop(o: Owner, body: Record<string, unknown> = {}) {
  const res = await call("/api/sites", {
    cookie: o.cookie,
    body: { name: "Shop", startUrl: "https://shop.example/", ...body },
  });
  expect(res.status).toBe(201);
  return res.body.site as { id: string; slug: string };
}

async function createLogin(o: Owner, site: string, extra: Record<string, unknown> = {}) {
  const res = await call(`/api/sites/${site}/connections`, {
    cookie: o.cookie,
    body: { label: "Ann", username: "ann@shop.example", password: PASSWORD, ...extra },
  });
  expect(res.status).toBe(201);
  return res.body.connection as { id: string };
}

const formSignIn = {
  version: 1,
  strategy: "form",
  loginUrl: "https://shop.example/login",
  steps: [
    { op: "fill", target: { css: "#user" }, credential: "username" },
    { op: "fill", target: { css: "#pass" }, credential: "password" },
    { op: "press", key: "Enter", target: { css: "#pass" } },
  ],
  success: { urlExcludes: ["/login"] },
  check: { mode: "http", url: "https://shop.example/account", pattern: "sign out" },
};

const loginPage = {
  forms: [{ selector: "form", action: "https://shop.example/login", method: "post" }],
  inputs: [
    {
      selector: "#user",
      tag: "input" as const,
      type: "email",
      name: "email",
      id: "user",
      autocomplete: "username",
      label: "Email",
      placeholder: null,
      required: true,
      visible: true,
      form: 0,
    },
    {
      selector: "#pass",
      tag: "input" as const,
      type: "password",
      name: "password",
      id: "pass",
      autocomplete: "current-password",
      label: "Password",
      placeholder: null,
      required: true,
      visible: true,
      form: 0,
    },
  ],
  buttons: [{ selector: "form button", text: "Sign in", type: "submit", visible: true, form: 0 }],
};

/**
 * A browser on a fake shop: `/login` shows the form, pressing Enter signs in (unless `stuck`),
 * and the browser state then carries the session cookie.
 */
function fakeBrowser(opts: { stuck?: boolean } = {}) {
  const state = { url: "about:blank", signedIn: false, hasCookie: false };
  const page = () => ({ url: state.url, title: "Shop" });
  const handler = (cmd: Command) => {
    switch (cmd.op) {
      case "open":
        return { userAgent: "FakeChrome/1.0" };
      case "navigate":
        state.url = String(cmd.url);
        return { ...page(), status: 200 };
      case "snapshot":
        return snapshot({
          url: state.url,
          ...(new URL(state.url).pathname === "/login" ? loginPage : {}),
        });
      case "screenshot":
        return { image: "data:image/png;base64,AAAA", url: state.url };
      case "check": {
        const ok = state.signedIn && !state.url.includes("/login");
        return { ok, failures: ok ? [] : ["the URL contains /login"], url: state.url };
      }
      case "press":
        if (!opts.stuck) {
          state.signedIn = state.hasCookie = true;
          state.url = "https://shop.example/account";
        }
        return page();
      case "storageState":
        return {
          state: {
            cookies: state.hasCookie ? [cookie("sid", "fresh-session-1")] : [],
            origins: [],
          },
          userAgent: "FakeChrome/1.0",
        };
      case "network":
        return { entries: [] };
      case "close":
      case "focus":
        return {};
      default:
        return page();
    }
  };
  return { state, handler };
}

/** The shop's account page: signed in with a `sid` cookie. */
const accountPage = () =>
  stubFetch({
    "https://shop.example/account": (req) =>
      req.headers.get("cookie")?.includes("sid=")
        ? new Response("<a href=/logout>Sign out</a>")
        : new Response("Please sign in"),
  });

async function runUntil(o: Owner, runId: string, statuses: string[]) {
  for (let i = 0; i < 300; i++) {
    const res = await call(`/api/sites/runs/${runId}`, { cookie: o.cookie });
    expect(res.status).toBe(200);
    if (statuses.includes(res.body.run.status)) return res.body.run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`The run never got to ${statuses.join(" or ")}`);
}

describe("sites", () => {
  it("creates, updates and deletes sites, per owner", async () => {
    const o = await owner();
    const site = await createShop(o);
    expect(site).toMatchObject({
      slug: "shop",
      domains: ["shop.example"],
      signIn: null,
      capabilities: [],
      connections: { total: 0, ready: 0, expired: 0 },
      url: `https://weaver.test/app/sites/${site.id}`,
      signInVersions: 0,
      lastRun: null,
    });
    // A second "Shop" gets a free slug; an explicit clash is refused.
    expect((await createShop(o)).slug).toBe("shop-2");
    const clash = await call("/api/sites", {
      cookie: o.cookie,
      body: { name: "X", startUrl: "https://x.example/", slug: "shop" },
    });
    expect(clash.status).toBe(409);
    const reserved = await call("/api/sites", {
      cookie: o.cookie,
      body: { name: "X", startUrl: "https://x.example/", slug: "runs" },
    });
    expect(reserved.status).toBe(400);

    const patched = await call("/api/sites/shop", {
      method: "PATCH",
      cookie: o.cookie,
      body: { name: "The Shop", domains: ["shop.example", "auth.shop-id.example"] },
    });
    expect(patched.body.site).toMatchObject({
      name: "The Shop",
      domains: ["shop.example", "auth.shop-id.example"],
    });

    // Someone else's site is not found, by id or slug.
    const other = await owner();
    for (const ref of [site.id, "shop"]) {
      expect((await call(`/api/sites/${ref}`, { cookie: other.cookie })).status).toBe(404);
      expect((await call(`/api/v1/sites/${ref}`, { token: other.token })).status).toBe(404);
    }
    expect((await call("/api/sites", { cookie: other.cookie })).body.sites).toEqual([]);

    const deleted = await call("/api/sites/shop-2", { method: "DELETE", cookie: o.cookie });
    expect(deleted.status).toBe(200);
    const list = await call("/api/sites", { cookie: o.cookie });
    expect(list.body.sites.map((s: { slug: string }) => s.slug)).toEqual(["shop"]);
  });

  it("serves sites over v1 in the client's shapes", async () => {
    const o = await owner();
    const created = await call("/api/v1/sites", {
      token: o.token,
      body: { name: "Shop", startUrl: "https://shop.example/" },
    });
    expect(created.status).toBe(201);
    const keys = [
      "capabilities",
      "connections",
      "createdAt",
      "domains",
      "id",
      "name",
      "signIn",
      "slug",
      "startUrl",
      "updatedAt",
      "url",
    ];
    expect(Object.keys(created.body).toSorted()).toEqual(keys);
    const list = await call("/api/v1/sites", { token: o.token });
    expect(list.status).toBe(200);
    expect(Object.keys(list.body)).toEqual(["sites"]);
    expect(Object.keys(list.body.sites[0]).toSorted()).toEqual(keys);
    const got = await call("/api/v1/sites/shop", { token: o.token });
    expect(got.body).toEqual(created.body);
    const caps = await call("/api/v1/sites/shop/capabilities", { token: o.token });
    expect(caps.body).toEqual({ capabilities: [] });
    // v1 never takes a sign-in definition (the web app imports them).
    expect(
      (
        await call("/api/v1/sites", {
          token: o.token,
          body: { name: "X", startUrl: "https://x.example/", signIn: formSignIn },
        })
      ).status,
    ).toBe(201);
    expect((await call("/api/sites/x/sign-ins", { cookie: o.cookie })).body.versions).toEqual([]);
  });

  it("versions sign-in definitions and activates only tested ones", async () => {
    const o = await owner();
    const site = await createShop(o);
    const offSite = await call(`/api/sites/${site.id}/sign-ins`, {
      cookie: o.cookie,
      body: { definition: { ...formSignIn, loginUrl: "https://evil.example/login" } },
    });
    expect(offSite.status).toBe(400);
    const v1 = await call(`/api/sites/${site.id}/sign-ins`, {
      cookie: o.cookie,
      body: { definition: formSignIn, note: "by hand" },
    });
    expect(v1.status).toBe(201);
    expect(v1.body.version).toMatchObject({
      version: 1,
      status: "draft",
      source: "manual",
      note: "by hand",
      issues: [],
    });
    const v2 = await call(`/api/sites/${site.id}/sign-ins`, {
      cookie: o.cookie,
      body: { definition: { ...formSignIn, strategy: "manual", steps: [] } },
    });
    expect(v2.body.version.version).toBe(2);

    const untested = await call(`/api/sites/shop/sign-ins/${v1.body.version.id}/activate`, {
      cookie: o.cookie,
      body: {},
    });
    expect(untested.status).toBe(400);
    for (const v of [v1, v2]) {
      const forced = await call(`/api/sites/shop/sign-ins/${v.body.version.id}/activate`, {
        cookie: o.cookie,
        body: { force: true },
      });
      expect(forced.body.version.status).toBe("active");
    }
    const versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    expect(versions.map((v: { version: number; status: string }) => [v.version, v.status])).toEqual(
      [
        [2, "active"],
        [1, "retired"],
      ],
    );
    const info = (await call("/api/sites/shop", { cookie: o.cookie })).body.site;
    expect(info).toMatchObject({
      signIn: { version: 2, strategy: "manual" },
      activeSignInId: v2.body.version.id,
    });
    const deleteActive = await call(`/api/sites/shop/sign-ins/${v2.body.version.id}`, {
      method: "DELETE",
      cookie: o.cookie,
    });
    expect(deleteActive.status).toBe(409);
    const deleteOld = await call(`/api/sites/shop/sign-ins/${v1.body.version.id}`, {
      method: "DELETE",
      cookie: o.cookie,
    });
    expect(deleteOld.status).toBe(200);
  });

  it("needs a connected bridge to start a run", async () => {
    const o = await owner();
    await createShop(o);
    const res = await call("/api/sites/shop/inspect", { cookie: o.cookie, body: {} });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NO_BRIDGE");
  });

  it("signs a login in through the bridge, typing secrets only with fillSecret", async () => {
    const o = await owner();
    const site = await createShop(o);
    const login = await createLogin(o, "shop");
    const v1 = await call("/api/sites/shop/sign-ins", {
      cookie: o.cookie,
      body: { definition: formSignIn },
    });
    const browser = fakeBrowser();
    const bridge = fakeBridge(o.user.id, browser.handler);
    const { seen } = accountPage();

    // Without an active version, a sign-in needs the version to test.
    const none = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id },
    });
    expect(none.status).toBe(400);
    expect(none.body.error.message).toMatch(/no sign-in definition/);
    const started = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id, versionId: v1.body.version.id },
    });
    expect(started.status).toBe(201);
    expect(started.body.run).toMatchObject({ kind: "sign-in", mode: "auto" });
    await runner.idle();
    const run = (await call(`/api/sites/runs/${started.body.run.id}`, { cookie: o.cookie })).body
      .run;
    expect(run.error).toBeNull();
    expect(run).toMatchObject({
      status: "succeeded",
      connectionId: login.id,
      connectionLabel: "Ann",
      signInVersion: 1,
    });
    expect(run.observations.check).toMatchObject({ outcome: "authenticated" });

    // The password went once, through fillSecret, bound to the site's domains.
    const secret = bridge.commands.filter((c) => c.op === "fillSecret");
    expect(secret.map((c) => [c.value, c.domains])).toEqual([
      ["ann@shop.example", ["shop.example"]],
      [PASSWORD, ["shop.example"]],
    ]);
    const others = bridge.commands.filter((c) => c.op !== "fillSecret");
    expect(JSON.stringify(others)).not.toContain(PASSWORD);
    expect(JSON.stringify(run)).not.toContain(PASSWORD);
    expect(JSON.stringify(run)).not.toContain("fresh-session-1");

    // The session is sealed and checked; the version tested and, as the first, active.
    expect(seen.at(-1)?.headers.get("cookie")).toBe("sid=fresh-session-1");
    const loaded = await loadSession(login.id);
    expect(loaded?.row.status).toBe("authenticated");
    expect(loaded?.state.storageState.cookies[0]?.value).toBe("fresh-session-1");
    const versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    expect(versions[0]).toMatchObject({
      id: v1.body.version.id,
      status: "active",
      testRunId: run.id,
    });
    const logins = (await call("/api/sites/shop/connections", { cookie: o.cookie })).body
      .connections;
    expect(logins[0]).toMatchObject({ id: login.id, activeRunId: null, signInVersion: 1 });
    expect(JSON.stringify(logins)).not.toContain(PASSWORD);
    const v1Site = (await call(`/api/v1/sites/${site.id}`, { token: o.token })).body;
    expect(v1Site).toMatchObject({
      signIn: { version: 1, strategy: "form" },
      connections: { total: 1, ready: 1, expired: 0 },
    });
  });

  it("hands over to the person, who confirms or cancels", async () => {
    const o = await owner();
    await createShop(o);
    const login = await createLogin(o, "shop");
    const v1 = await call("/api/sites/shop/sign-ins", {
      cookie: o.cookie,
      body: { definition: formSignIn },
    });
    const browser = fakeBrowser();
    fakeBridge(o.user.id, browser.handler);
    accountPage();

    const started = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id, mode: "manual", versionId: v1.body.version.id },
    });
    const waiting = await runUntil(o, started.body.run.id, ["waiting"]);
    expect(waiting.waitingFor).toBe("Sign in in the browser window");
    const busy = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id },
    });
    expect(busy.status).toBe(409);
    // The person signs in on a page the success check can't see, and says so.
    browser.state.hasCookie = true;
    const confirmed = await call(`/api/sites/runs/${started.body.run.id}/control`, {
      cookie: o.cookie,
      body: { action: "confirm" },
    });
    expect(confirmed.status).toBe(200);
    await runner.idle();
    const done = await runUntil(o, started.body.run.id, ["succeeded", "failed"]);
    expect(done.error).toBeNull();
    expect(done.status).toBe("succeeded");
    const again = await call(`/api/sites/runs/${started.body.run.id}/control`, {
      cookie: o.cookie,
      body: { action: "cancel" },
    });
    expect(again.status).toBe(409);

    const second = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id, mode: "manual" },
    });
    await runUntil(o, second.body.run.id, ["waiting"]);
    await call(`/api/sites/runs/${second.body.run.id}/control`, {
      cookie: o.cookie,
      body: { action: "cancel" },
    });
    await runner.idle();
    expect((await runUntil(o, second.body.run.id, ["cancelled"])).error).toBe("Cancelled");

    // Someone else's run is not found.
    const other = await owner();
    expect(
      (await call(`/api/sites/runs/${second.body.run.id}`, { cookie: other.cookie })).status,
    ).toBe(404);
  });

  it("signs in by hand without a sign-in definition, with the generic manual one", async () => {
    const o = await owner();
    const site = await createShop(o);
    const login = await createLogin(o, "shop");
    const browser = fakeBrowser();
    fakeBridge(o.user.id, browser.handler);
    stubFetch({
      "https://shop.example/": (req) =>
        req.headers.get("cookie")?.includes("sid=")
          ? new Response("<a href=/logout>Log out</a>")
          : new Response("Welcome"),
    });

    // Automatic sign-ins still need a definition.
    const auto = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id },
    });
    expect(auto.status).toBe(400);
    expect(auto.body.error.message).toMatch(/sign in by hand/);

    const byHand = async () => {
      const started = await call("/api/sites/shop/sign-in", {
        cookie: o.cookie,
        body: { connection: login.id, mode: "manual" },
      });
      expect(started.status).toBe(201);
      const waiting = await runUntil(o, started.body.run.id, ["waiting"]);
      expect(waiting.waitingFor).toBe("Sign in in the browser window");
      expect(browser.state.url).toBe("https://shop.example/");
      browser.state.hasCookie = true;
      await call(`/api/sites/runs/${started.body.run.id}/control`, {
        cookie: o.cookie,
        body: { action: "confirm" },
      });
      await runner.idle();
      return runUntil(o, started.body.run.id, ["succeeded", "failed"]);
    };
    const done = await byHand();
    expect(done.error).toBeNull();
    expect(done.status).toBe("succeeded");
    expect((await sessionRow(login.id))?.status).toBe("authenticated");
    // The manual definition became a version: tested, and active as the site's first.
    let versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      status: "active",
      source: "manual",
      definition: { strategy: "manual", steps: [] },
    });
    const v1Site = (await call(`/api/v1/sites/${site.id}`, { token: o.token })).body;
    expect(v1Site.signIn).toMatchObject({ strategy: "manual" });

    // Signing in by hand again uses it; no new version piles up.
    expect((await byHand()).status).toBe("succeeded");
    versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    expect(versions).toHaveLength(1);
  });

  it("fails a sign-in whose check doesn't pass, keeping the session as an error", async () => {
    const o = await owner();
    await createShop(o);
    const login = await createLogin(o, "shop");
    const v1 = await call("/api/sites/shop/sign-ins", {
      cookie: o.cookie,
      body: { definition: formSignIn },
    });
    const browser = fakeBrowser();
    fakeBridge(o.user.id, browser.handler);
    stubFetch({ "https://shop.example/account": () => new Response("Please sign in") });
    const started = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id, versionId: v1.body.version.id },
    });
    await runner.idle();
    const run = await runUntil(o, started.body.run.id, ["failed"]);
    expect(run.error).toMatch(/the check failed/);
    expect((await sessionRow(login.id))?.status).toBe("error");
    const versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    expect(versions[0].status).toBe("draft");
  });

  it("repairs a login with a connect session: the sign-in starts at once and it follows the run", async () => {
    const o = await owner();
    await createShop(o);
    const v1 = await call("/api/sites/shop/sign-ins", {
      cookie: o.cookie,
      body: { definition: formSignIn },
    });
    await call(`/api/sites/shop/sign-ins/${v1.body.version.id}/activate`, {
      cookie: o.cookie,
      body: { force: true },
    });
    const created = await call("/api/v1/connections", {
      token: o.token,
      body: { site: "shop", label: "Ann", username: "ann", password: PASSWORD },
    });
    fakeBridge(o.user.id, fakeBrowser().handler);
    accountPage();
    const res = await call("/api/v1/connect-sessions", {
      token: o.token,
      body: { want: { kind: "repair", connection: created.body.id } },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: "repair",
      status: "working",
      pollToken: null,
      token: null,
      url: `https://weaver.test/connect/${res.body.id}`,
      code: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/),
      user: { id: o.user.id },
    });
    let session = res.body;
    for (let i = 0; i < 20 && !["completed", "failed"].includes(session.status); i++) {
      session = (await call(`/api/v1/connect-sessions/${res.body.id}?wait=5`, { token: o.token }))
        .body;
    }
    expect(session).toMatchObject({
      status: "completed",
      connections: [{ id: created.body.id, status: "ready" }],
    });
    await runner.idle();

    // Only the token that made it reads it: not another of the user's tokens, nor another user.
    const other = await owner();
    for (const token of [await apiToken(o.user.id), other.token]) {
      expect((await call(`/api/v1/connect-sessions/${res.body.id}`, { token })).status).toBe(404);
    }
    // Another user's connection can't be repaired: it's "not found".
    const foreign = await call("/api/v1/connect-sessions", {
      token: other.token,
      body: { want: { kind: "repair", connection: created.body.id } },
    });
    expect(foreign.status).toBe(404);
    // The old sign-in endpoint is gone from v1.
    const gone = await call(`/api/v1/connections/${created.body.id}/sign-in`, {
      token: o.token,
      body: {},
    });
    expect(gone.status).toBe(404);
  });

  it("waits for the bridge, then retries from the page; a stuck sign-in waits for the person", async () => {
    const o = await owner();
    await createShop(o);
    const v1 = await call("/api/sites/shop/sign-ins", {
      cookie: o.cookie,
      body: { definition: formSignIn },
    });
    await call(`/api/sites/shop/sign-ins/${v1.body.version.id}/activate`, {
      cookie: o.cookie,
      body: { force: true },
    });
    const login = await createLogin(o, "shop");
    accountPage();

    // No bridge: the session waits for one.
    const res = await call("/api/v1/connect-sessions", {
      token: o.token,
      body: { want: { kind: "repair", connection: login.id } },
    });
    expect(res.body).toMatchObject({ status: "waiting", waitingFor: "bridge" });
    let page = (await call(`/api/connect-sessions/${res.body.id}`, { cookie: o.cookie })).body
      .session;
    expect(page).toMatchObject({
      kind: "repair",
      mayAct: true,
      want: { kind: "repair", connection: { id: login.id }, mode: "auto" },
      run: null,
      waitingFor: "bridge",
    });

    // The bridge starts; "Try again" on the page. This site needs the person (a stuck form).
    fakeBridge(o.user.id, fakeBrowser({ stuck: true }).handler);
    const retried = await call(`/api/connect-sessions/${res.body.id}/sign-in`, {
      cookie: o.cookie,
      body: {},
    });
    expect(retried.status).toBe(200);
    expect(retried.body.session.run).toMatchObject({ id: expect.any(String) });
    const runId = retried.body.session.run.id;
    await runUntil(o, runId, ["waiting"]);
    let session = retried.body.session;
    for (
      let i = 0;
      i < 20 && (session.status !== "waiting" || session.waitingFor === "bridge");
      i++
    ) {
      session = (await call(`/api/v1/connect-sessions/${res.body.id}?wait=2`, { token: o.token }))
        .body;
    }
    expect(session).toMatchObject({ status: "waiting", waitingFor: expect.any(String) });
    expect(session.waitingFor).not.toBe("bridge");

    // Cancelling the session cancels the run.
    const cancelled = await call(`/api/v1/connect-sessions/${res.body.id}`, {
      token: o.token,
      method: "DELETE",
    });
    expect(cancelled.body.status).toBe("cancelled");
    await runner.idle();
    expect((await runUntil(o, runId, ["cancelled", "failed"])).status).toMatch(/cancelled|failed/);
    page = (await call(`/api/connect-sessions/${res.body.id}`, { cookie: o.cookie })).body.session;
    expect(page).toMatchObject({ status: "cancelled", mayAct: false, refusal: "settled" });
  });

  /** A shop with an active sign-in, a login, and a bridge whose sign-ins get stuck. */
  async function stuckShop() {
    const o = await owner();
    await createShop(o);
    const v1 = await call("/api/sites/shop/sign-ins", {
      cookie: o.cookie,
      body: { definition: formSignIn },
    });
    await call(`/api/sites/shop/sign-ins/${v1.body.version.id}/activate`, {
      cookie: o.cookie,
      body: { force: true },
    });
    const login = await createLogin(o, "shop");
    accountPage();
    fakeBridge(o.user.id, fakeBrowser({ stuck: true }).handler);
    const repair = async () => {
      const res = await call("/api/v1/connect-sessions", {
        token: o.token,
        body: { want: { kind: "repair", connection: login.id } },
      });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    const page = async (id: string) =>
      (await call(`/api/connect-sessions/${id}`, { cookie: o.cookie })).body.session;
    const run = (id: string) =>
      db
        .selectFrom("siteRun")
        .select(["status", "control"])
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
    return { o, login, repair, page, run };
  }

  it("signs in by hand instead: the session's own sign-in is replaced, and can't fail it", async () => {
    const { o, repair, page, run } = await stuckShop();
    const id = await repair();
    const first = (await page(id)).run.id as string;
    await runUntil(o, first, ["waiting"]);
    const signIn = (body: Record<string, unknown>) =>
      call(`/api/connect-sessions/${id}/sign-in`, { cookie: o.cookie, body });

    // "Try again" while it's going: refused. By hand instead: a new run replaces it.
    expect((await signIn({})).status).toBe(409);
    const manual = await signIn({ mode: "manual" });
    expect(manual.status).toBe(200);
    const second = manual.body.session.run.id as string;
    expect(second).not.toBe(first);
    expect(manual.body.session.status).toMatch(/^(working|waiting)$/);
    expect((await runUntil(o, first, ["cancelled", "failed"])).status).toBe("cancelled");
    await runUntil(o, second, ["waiting"]);

    // The old run's end didn't settle the session: it follows the manual one.
    let session = (await call(`/api/v1/connect-sessions/${id}`, { token: o.token })).body;
    for (let i = 0; i < 20 && session.status !== "waiting"; i++) {
      session = (await call(`/api/v1/connect-sessions/${id}?wait=2`, { token: o.token })).body;
    }
    expect(session).toMatchObject({ status: "waiting", error: null });
    expect((await page(id)).run).toMatchObject({ id: second, status: "waiting" });

    // Cancelling the session stops the run it started.
    await call(`/api/v1/connect-sessions/${id}`, { token: o.token, method: "DELETE" });
    expect((await runUntil(o, second, ["cancelled", "failed"])).status).toBe("cancelled");
    expect((await run(first)).status).toBe("cancelled");
  });

  it("follows a sign-in it didn't start, never cancels it, and never joins one being cancelled", async () => {
    const { o, login, repair, page, run } = await stuckShop();
    // A sign-in started from Scrape Weaver's own pages, waiting for the person.
    const own = await call("/api/sites/shop/sign-in", {
      cookie: o.cookie,
      body: { connection: login.id },
    });
    expect(own.status).toBe(201);
    const theirs = own.body.run.id as string;
    await runUntil(o, theirs, ["waiting"]);

    // Joined, and left alone: by hand is refused, and cancel, decline and expiry don't touch it.
    const cancelled = await repair();
    expect((await page(cancelled)).run.id).toBe(theirs);
    const byHand = await call(`/api/connect-sessions/${cancelled}/sign-in`, {
      cookie: o.cookie,
      body: { mode: "manual" },
    });
    expect(byHand.status).toBe(409);
    expect(byHand.body.error.message).toMatch(/somewhere else/);
    const deleted = await call(`/api/v1/connect-sessions/${cancelled}`, {
      token: o.token,
      method: "DELETE",
    });
    expect(deleted.body.status).toBe("cancelled");
    const declined = await repair();
    await call(`/api/connect-sessions/${declined}/decline`, { cookie: o.cookie, method: "POST" });
    expect((await page(declined)).status).toBe("declined");
    const expired = await repair();
    await db
      .updateTable("connectSession")
      .set({ expiresAt: Date.now() - 1 })
      .where("id", "=", expired)
      .execute();
    expect(
      (await call(`/api/v1/connect-sessions/${expired}`, { token: o.token })).body.status,
    ).toBe("expired");
    expect(await run(theirs)).toEqual({ status: "waiting", control: null });

    // The person cancels it: a session made meanwhile starts its own sign-in instead of joining.
    const following = await repair();
    const control = await call(`/api/sites/runs/${theirs}/control`, {
      cookie: o.cookie,
      body: { action: "cancel" },
    });
    expect(control.status).toBe(200);
    const fresh = await repair();
    const freshRun = (await page(fresh)).run.id as string;
    expect(freshRun).not.toBe(theirs);
    expect((await runUntil(o, theirs, ["cancelled", "failed"])).status).toBe("cancelled");

    // The session that followed it isn't failed: it hands back to the page, which can retry.
    let followed = await page(following);
    for (let i = 0; i < 100 && followed.run; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      followed = await page(following);
    }
    expect(followed).toMatchObject({
      status: "waiting",
      run: null,
      mayAct: true,
      waitingFor: expect.stringMatching(/started elsewhere was cancelled/),
    });

    await call(`/api/v1/connect-sessions/${fresh}`, { token: o.token, method: "DELETE" });
    expect((await runUntil(o, freshRun, ["cancelled", "failed"])).status).toBe("cancelled");
  });

  it("inspects a site and drafts a sign-in, with the AI when it's set up", async () => {
    const o = await owner();
    await createShop(o);
    fakeBridge(o.user.id, (cmd) => {
      const handler = fakeBrowser().handler;
      // The start page is the sign-in page.
      return cmd.op === "snapshot"
        ? snapshot({ url: "https://shop.example/login", ...loginPage })
        : handler(cmd);
    });

    // No AI: a detected draft only.
    const plain = await call("/api/sites/shop/inspect", { cookie: o.cookie, body: {} });
    expect(plain.status).toBe(201);
    await runner.idle();
    const inspected = await runUntil(o, plain.body.run.id, ["succeeded", "failed"]);
    expect(inspected.status).toBe("succeeded");
    expect(inspected.observations.detection).toMatchObject({ form: "password" });
    expect(inspected.log.map((l: { message: string }) => l.message).join("\n")).toMatch(
      /AI isn't set up/,
    );
    let versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    expect(versions.map((v: { source: string }) => v.source)).toEqual(["detected"]);
    expect(versions[0].definition.steps.some((s: { credential?: string }) => s.credential)).toBe(
      true,
    );

    const propose = await call("/api/sites/shop/sign-ins/propose", {
      cookie: o.cookie,
      body: {},
    });
    expect(propose.status).toBe(503);
    expect(propose.body.error.code).toBe("NOT_CONFIGURED");

    // With AI: the model sees value-free outlines and its draft is saved and logged.
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("OPENROUTER_MODEL", "test/model");
    vi.stubEnv("SCRAPE_WEAVER_SITES_MODEL", "test/sites-model");
    const proposal = (over: Record<string, unknown> = {}) => ({
      strategy: "form",
      loginUrl: "https://shop.example/login",
      credentialDomains: [],
      steps: [
        { op: "fill", target: { by: "css", value: "#user", name: null }, credential: "username" },
        { op: "fill", target: { by: "css", value: "#pass", name: null }, credential: "password" },
        { op: "press", target: { by: "css", value: "#pass", name: null }, key: "Enter" },
      ],
      success: { urlExcludes: ["/login"] },
      check: { mode: "http", url: "https://shop.example/account", pattern: "sign out" },
      reason: "A plain form",
      ...over,
    });
    let answer = proposal();
    const { seen } = stubFetch({
      "https://openrouter.ai/api/v1/chat/completions": () =>
        Response.json({
          model: "test/sites-model",
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }],
          usage: { prompt_tokens: 120, completion_tokens: 40, cost: 0.001 },
        }),
    });
    const withAi = await call("/api/sites/shop/inspect", { cookie: o.cookie, body: {} });
    await runner.idle();
    expect((await runUntil(o, withAi.body.run.id, ["succeeded"])).observations.versions).toEqual([
      { version: 2, source: "detected" },
      { version: 3, source: "ai" },
    ]);
    const request = JSON.parse(seen.at(-1)!.body!) as {
      model: string;
      tools?: unknown;
      response_format: { type: string; json_schema: { strict: boolean } };
      messages: unknown[];
    };
    expect(request.model).toBe("test/sites-model");
    expect(request.tools).toBeUndefined();
    expect(request.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { strict: true },
    });
    expect(JSON.stringify(request.messages)).toContain("#pass");
    expect(JSON.stringify(request.messages)).not.toContain(o.user.email);
    versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    expect(versions[0]).toMatchObject({ version: 3, source: "ai", note: "A plain form" });
    const generations = await db
      .selectFrom("aiGeneration")
      .select(["purpose", "status", "model", "promptTokens"])
      .where("userId", "=", o.user.id)
      .execute();
    expect(generations).toEqual([
      {
        purpose: "site-sign-in",
        status: "succeeded",
        model: "test/sites-model",
        promptTokens: 120,
      },
    ]);

    // A draft that would type credentials on a host no inspected page was on is refused.
    answer = proposal({
      loginUrl: "https://login.evil.example/",
      credentialDomains: ["login.evil.example"],
    });
    const refused = await call("/api/sites/shop/sign-ins/propose", {
      cookie: o.cookie,
      body: {},
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/login\.evil\.example.*refused/);

    // A site never inspected has nothing to go on.
    await createShop(o, { name: "Other", startUrl: "https://other.example/" });
    const nothing = await call("/api/sites/other/sign-ins/propose", {
      cookie: o.cookie,
      body: {},
    });
    expect(nothing.status).toBe(400);
    expect(nothing.body.error.message).toMatch(/Inspect/);
  });

  it("marks runs a restart interrupted as failed", async () => {
    const o = await owner();
    const site = await createShop(o);
    const now = Date.now();
    const insert = (status: "queued" | "running" | "waiting" | "succeeded") =>
      db
        .insertInto("siteRun")
        .values({
          id: newId(),
          siteId: site.id,
          ownerId: o.user.id,
          connectionId: null,
          signInVersionId: null,
          capabilityVersionId: null,
          kind: "inspect",
          mode: null,
          status,
          waitingFor: status === "waiting" ? "Sign in" : null,
          control: null,
          log: "[]",
          observations: "{}",
          screenshot: null,
          url: null,
          error: null,
          createdAt: now,
          startedAt: now,
          finishedAt: status === "succeeded" ? now : null,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    const ids = await Promise.all(
      (["queued", "running", "waiting", "succeeded"] as const).map(insert),
    );
    expect(await failInterruptedRuns()).toBe(3);
    const runs = (await call("/api/sites/shop/runs", { cookie: o.cookie })).body.runs as {
      id: string;
      status: string;
      waitingFor: string | null;
      error: string | null;
      finishedAt: string | null;
    }[];
    for (const { id } of ids.slice(0, 3)) {
      expect(runs.find((r) => r.id === id)).toMatchObject({
        status: "failed",
        waitingFor: null,
        error: expect.stringMatching(/restarted/),
        finishedAt: expect.any(String),
      });
    }
    expect(runs.find((r) => r.id === ids[3]!.id)?.status).toBe("succeeded");
  });

  it("re-checks due sessions on a schedule", async () => {
    const o = await owner();
    const site = await createShop(o);
    await call("/api/sites/shop/sign-ins", { cookie: o.cookie, body: { definition: formSignIn } });
    const versions = (await call("/api/sites/shop/sign-ins", { cookie: o.cookie })).body.versions;
    await call(`/api/sites/shop/sign-ins/${versions[0].id}/activate`, {
      cookie: o.cookie,
      body: { force: true },
    });
    const login = await createLogin(o, site.id);
    await signIn(await connectionRow(login.id), [cookie("sid", "abc")]);
    const due = Date.now() + 60_000;
    await db
      .updateTable("siteSession")
      .set({ nextCheckAt: due })
      .where("connectionId", "=", login.id)
      .execute();
    const scheduler = new SessionCheckScheduler();
    const { seen } = stubFetch({
      "https://shop.example/account": () => new Response("Please sign in"),
    });
    expect(await scheduler.tick(due - 1)).toBe(0);
    expect(seen).toHaveLength(0);
    expect(await scheduler.tick(due)).toBe(1);
    expect(seen.map((r) => r.headers.get("cookie"))).toEqual(["sid=abc"]);
    const row = await sessionRow(login.id);
    expect(row).toMatchObject({ status: "expired", nextCheckAt: null });
    // An expired session isn't checked again until it signs in again.
    await scheduler.tick(due + 7 * 60 * 60 * 1000);
    expect(seen.filter((r) => r.headers.get("cookie") === "sid=abc")).toHaveLength(1);
  });

  it("checks browser-mode sessions in the owner's bridge", async () => {
    const o = await owner();
    await createShop(o);
    const browserCheck = {
      ...formSignIn,
      check: { mode: "browser", url: "https://shop.example/account", selector: "#me" },
    };
    const saved = await call("/api/sites/shop/sign-ins", {
      cookie: o.cookie,
      body: { definition: browserCheck },
    });
    await call(`/api/sites/shop/sign-ins/${saved.body.version.id}/activate`, {
      cookie: o.cookie,
      body: { force: true },
    });
    const created = await call("/api/v1/connections", {
      token: o.token,
      body: { site: "shop", label: "Ann" },
    });
    await signIn(await connectionRow(created.body.id), [cookie("sid", "abc")]);

    // No bridge: inconclusive, and the session keeps its status.
    const without = await checkSiteSession(await connectionRow(created.body.id));
    expect(without).toMatchObject({ outcome: "inconclusive", mode: "browser" });
    expect(without.detail).toMatch(/bridge/);
    expect((await sessionRow(created.body.id))?.status).toBe("authenticated");

    const bridge = fakeBridge(o.user.id, (cmd) => {
      if (cmd.op === "check")
        return { ok: true, failures: [], url: "https://shop.example/account" };
      if (cmd.op === "storageState") {
        return {
          state: { cookies: [cookie("sid", "rotated-in-browser")], origins: [] },
          userAgent: "FakeChrome/1.0",
        };
      }
      if (cmd.op === "navigate") return { url: String(cmd.url), title: "Me", status: 200 };
      return {};
    });
    const checked = await checkSiteSession(await connectionRow(created.body.id));
    expect(checked).toMatchObject({ outcome: "authenticated" });
    expect(bridge.commands.map((c) => c.op)).toEqual([
      "open",
      "navigate",
      "check",
      "storageState",
      "close",
    ]);
    expect(bridge.commands[0]).toMatchObject({ domains: ["shop.example"] });
    const loaded = await loadSession(created.body.id);
    expect(loaded?.state.storageState.cookies[0]?.value).toBe("rotated-in-browser");
  });
});
