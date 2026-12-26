/**
 * Site capabilities: versions and their tests, fixtures and replay, the v1 run, drift and
 * recovery, rotated cookies and sign-outs, browser capabilities through a fake bridge, and the
 * AI proposer's limits. A fake shop behind a stubbed fetch; no live calls.
 */
import { type CapabilityDefinition, totp } from "@scrapeloom/sites";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { bridges } from "../server/bridge/registry.ts";
import { db } from "../server/db/database.ts";
import { proposedCapability } from "../server/sites/proposer.ts";
import { runner, runnerOptions } from "../server/sites/runner.ts";
import { loadSession, sessionRow } from "../server/sites/sessions.ts";
import { fakeBridge, snapshot } from "./fake-bridge.ts";
import {
  activateSignIn,
  apiToken,
  call,
  connectionRow,
  cookie,
  makeUser,
  sessionCookie,
  signIn,
  stubFetch,
} from "./helpers.ts";

const HOST = "https://shop.example";
const SID = "s1-session-value";
const ROTATED = "r2-rotated-session-value";

const listItems: CapabilityDefinition = {
  version: 1,
  key: "items.list",
  name: "List items",
  effect: "read",
  input: { type: "object", properties: { q: { type: "string", default: "" } } },
  output: {
    type: "array",
    items: {
      type: "object",
      properties: { id: { type: "string" }, title: { type: "string" } },
      required: ["id", "title"],
    },
  },
  execution: {
    kind: "http",
    request: { method: "GET", url: `${HOST}/api/items`, query: { q: "{{input.q}}" } },
    response: { status: [200], output: "body.items" },
  },
};

const createItem: CapabilityDefinition = {
  version: 1,
  key: "items.create",
  name: "Create item",
  effect: "write",
  input: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  output: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  execution: {
    kind: "http",
    request: { method: "POST", url: `${HOST}/api/items`, body: "{'title': input.title}" },
    response: { status: [201], output: "body" },
  },
};

/** A capability whose site echoes the session cookie back (and rotates it). */
const readMe: CapabilityDefinition = {
  version: 1,
  key: "me.read",
  name: "Read me",
  effect: "read",
  input: { type: "object", properties: {} },
  output: {
    type: "object",
    properties: { name: { type: "string" }, sid: { type: "string" } },
    required: ["name"],
  },
  execution: {
    kind: "http",
    request: { method: "GET", url: `${HOST}/api/me` },
    response: { status: [200], output: "body" },
  },
};

const readTitles: CapabilityDefinition = {
  version: 1,
  key: "titles.read",
  name: "Read titles",
  effect: "read",
  input: { type: "object", properties: {} },
  output: { type: "array", items: { type: "string" } },
  execution: {
    kind: "browser",
    url: `${HOST}/items`,
    steps: [
      {
        op: "extract",
        name: "rows",
        container: "li.item",
        fields: [{ name: "title", css: ".title" }],
      },
    ],
    output: "extracted.rows.title",
  },
};

/** The fake shop: answers with the session cookie, and can drift, sign out or rotate. */
function fakeShop() {
  const shop = {
    mode: "ok" as "ok" | "drift" | "signedOut" | "rotate" | "down",
    items: [
      { id: "a1", title: "Alpha", price: 3 },
      { id: "b2", title: "Beta", price: 5 },
    ],
  };
  const stub = stubFetch({
    [`${HOST}/*`]: (req) => {
      if (shop.mode === "signedOut" || !req.headers.get("cookie")?.includes("sid=")) {
        return new Response("sign in", { status: 401 });
      }
      if (shop.mode === "down") return new Response("maintenance", { status: 503 });
      const u = new URL(req.url);
      if (u.pathname === "/api/items" && req.method === "GET") {
        const q = (u.searchParams.get("q") ?? "").toLowerCase();
        const items = shop.items.filter((i) => i.title.toLowerCase().includes(q));
        if (shop.mode === "drift") return Response.json({ results: items });
        return Response.json(
          { items },
          shop.mode === "rotate"
            ? { headers: { "set-cookie": "sid=rotated-value; Path=/; Secure" } }
            : {},
        );
      }
      if (u.pathname === "/api/me") {
        const sid = /sid=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1] ?? "";
        return Response.json(
          { name: "Me", sid, [sid]: true, next: ROTATED },
          { headers: { "set-cookie": `sid=${ROTATED}; Path=/; Secure` } },
        );
      }
      if (u.pathname === "/api/items" && req.method === "POST") {
        const { title } = JSON.parse(req.body ?? "{}") as { title: string };
        const item = { id: `n${shop.items.length + 1}`, title, price: 0 };
        shop.items.push(item);
        return Response.json(item, { status: 201 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return Object.assign(shop, stub);
}

let cookieHeader: string;
let token: string;
let userId: string;
let siteId: string;
let loginId: string;
let shop: ReturnType<typeof fakeShop>;

const versionsOf = async (key: string) => {
  const res = await call("/api/sites/shop/capabilities", { cookie: cookieHeader });
  return res.body.capabilities.find((c: { key: string }) => c.key === key) as {
    key: string;
    active: { id: string; health: string } | null;
    versions: {
      id: string;
      version: number;
      status: string;
      source: string;
      health: string;
      healthError: string | null;
      definition: CapabilityDefinition;
    }[];
  };
};

const run = (key: string, body: Record<string, unknown>, as = token) =>
  call(`/api/v1/sites/shop/capabilities/${key}/run`, { token: as, body });

beforeAll(async () => {
  vi.stubEnv("SCRAPE_WEAVER_CAPABILITY_PACE_MS", "0");
  runnerOptions.pollMs = 10;
  runnerOptions.pauseScale = 0;
  const user = await makeUser();
  userId = user.id;
  cookieHeader = await sessionCookie(user.email);
  token = await apiToken(user.id);
  const site = await call("/api/sites", {
    cookie: cookieHeader,
    body: { name: "Shop", startUrl: `${HOST}/` },
  });
  siteId = site.body.site.id;
  await activateSignIn(siteId);
  const login = await call("/api/sites/shop/connections", {
    cookie: cookieHeader,
    body: { label: "Me", username: "me@shop.example", password: "s3cret-pw" },
  });
  loginId = login.body.connection.id;
  await signIn(await connectionRow(loginId), [cookie("sid", SID)]);
});

beforeEach(() => {
  shop = fakeShop();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  bridges.closeAll();
  vi.unstubAllEnvs();
});

describe("site capabilities", () => {
  it("versions definitions, refusing ones that leave the site", async () => {
    const save = (definition: unknown) =>
      call("/api/sites/shop/capabilities", { cookie: cookieHeader, body: { definition } });
    const offSite = await save({
      ...listItems,
      execution: { ...listItems.execution, request: { method: "GET", url: "https://evil.test/x" } },
    });
    expect(offSite.status).toBe(400);
    // A DELETE can't be a mere write.
    const understated = await save({
      ...createItem,
      execution: {
        ...createItem.execution,
        request: { method: "DELETE", url: `${HOST}/api/items` },
      },
    });
    expect(understated.status).toBe(400);
    const v1 = await save(listItems);
    const v2 = await save({ ...listItems, name: "List items v2" });
    expect(v1.status).toBe(201);
    expect([v1.body.version.version, v2.body.version.version, v1.body.version.status]).toEqual([
      1,
      2,
      "draft",
    ]);
    const untested = await call(
      `/api/sites/shop/capabilities/versions/${v1.body.version.id}/activate`,
      { cookie: cookieHeader, body: {} },
    );
    expect(untested.status).toBe(400);
    expect(untested.body.error.message).toMatch(/[Tt]est/);
    const deleted = await call(`/api/sites/shop/capabilities/versions/${v2.body.version.id}`, {
      method: "DELETE",
      cookie: cookieHeader,
    });
    expect(deleted.status).toBe(200);
    // Nothing is active yet: v1 shows no capability.
    expect((await call("/api/v1/sites/shop/capabilities", { token })).body).toEqual({
      capabilities: [],
    });
    const other = await makeUser();
    const otherCookie = await sessionCookie(other.email);
    expect((await call(`/api/sites/${siteId}/capabilities`, { cookie: otherCookie })).status).toBe(
      404,
    );
  });

  it("tests a version live, keeps a redacted fixture and activates it", async () => {
    const cap = await versionsOf("items.list");
    const version = cap.versions[0]!;
    const tested = await call(`/api/sites/shop/capabilities/versions/${version.id}/test`, {
      cookie: cookieHeader,
      body: { connection: loginId, input: { q: "" } },
    });
    expect(tested.status).toBe(200);
    expect(tested.body.run).toMatchObject({
      kind: "test",
      status: "succeeded",
      error: null,
      capability: { key: "items.list", version: 1 },
      capabilityVersionId: version.id,
    });
    expect(shop.seen.at(-1)).toMatchObject({ method: "GET" });
    expect(shop.seen.at(-1)!.headers.get("cookie")).toBe(`sid=${SID}`);

    const after = await versionsOf("items.list");
    expect(after.active?.id).toBe(version.id);
    const active = after.versions.find((v) => v.id === version.id)!;
    expect(active).toMatchObject({ status: "active", health: "ok" });
    expect(active.definition.fixtures?.[0]?.output).toEqual(shop.items.slice(0, 2));
    // The session cookie never lands in the fixture or the run.
    expect(JSON.stringify(active.definition)).not.toContain(SID);
    expect(JSON.stringify(tested.body.run)).not.toContain(SID);

    const curl = await call(`/api/sites/shop/capabilities/versions/${version.id}/curl`, {
      cookie: cookieHeader,
      body: { input: { q: "al" } },
    });
    expect(curl.body.error).toBeNull();
    expect(curl.body.curl).toContain(`${HOST}/api/items?q=al`);
    expect(curl.body.curl).toContain("$SESSION_COOKIES");
    expect(curl.body.curl).not.toContain(SID);
    const replay = await call(`/api/sites/shop/capabilities/versions/${version.id}/replay`, {
      cookie: cookieHeader,
      body: {},
    });
    expect(replay.body.results).toEqual([{ index: 0, ok: true, error: null }]);

    const v1 = await call("/api/v1/sites/shop/capabilities", { token });
    expect(v1.body.capabilities).toEqual([
      {
        key: "items.list",
        name: "List items",
        description: null,
        effect: "read",
        kind: "http",
        input: listItems.input,
        output: listItems.output,
        version: 1,
        health: "ok",
        healthError: null,
      },
    ]);
    const site = await call("/api/v1/sites/shop", { token });
    expect(site.body.capabilities.map((c: { key: string }) => c.key)).toEqual(["items.list"]);
  });

  it("runs an active capability over v1, as one of the site's logins", async () => {
    const res = await run("items.list", { connection: loginId, input: { q: "be" } });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).toSorted()).toEqual(["durationMs", "output", "status", "version"]);
    expect(res.body).toMatchObject({
      output: [{ id: "b2", title: "Beta", price: 5 }],
      status: 200,
      version: 1,
    });
    expect((await run("items.list", { input: {} })).status).toBe(400);
    expect((await run("nothing.here", { connection: loginId })).status).toBe(404);
    // Someone else's token sees neither the site nor the login.
    const other = await makeUser();
    expect(
      (await run("items.list", { connection: loginId }, await apiToken(other.id))).status,
    ).toBe(404);
  });

  it("runs writes only when confirmed", async () => {
    const saved = await call("/api/sites/shop/capabilities", {
      cookie: cookieHeader,
      body: { definition: createItem },
    });
    const test = (confirm?: boolean) =>
      call(`/api/sites/shop/capabilities/versions/${saved.body.version.id}/test`, {
        cookie: cookieHeader,
        body: { connection: loginId, input: { title: "Test" }, confirm },
      });
    const unconfirmed = await test();
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmed.body.error.message).toMatch(/Confirm/);
    expect(shop.seen).toHaveLength(0);
    const confirmed = await test(true);
    expect(confirmed.body.run.status).toBe("succeeded");
    expect(shop.seen.at(-1)).toMatchObject({ method: "POST", body: '{"title":"Test"}' });

    const created = await run("items.create", { connection: loginId, input: { title: "Gamma" } });
    expect(created.status).toBe(200);
    expect(created.body.output).toMatchObject({ title: "Gamma" });
    expect(shop.items.at(-1)).toMatchObject({ title: "Gamma" });
  });

  it("marks a capability degraded when the site changes, and recovers", async () => {
    shop.mode = "drift";
    const drifted = await run("items.list", { connection: loginId });
    expect(drifted.status).toBe(422);
    expect(drifted.body.error).toMatchObject({
      code: "CAPABILITY_FAILED",
      reason: "output",
      retryable: false,
    });
    let cap = (await call("/api/v1/sites/shop/capabilities", { token })).body.capabilities.find(
      (c: { key: string }) => c.key === "items.list",
    );
    expect(cap).toMatchObject({ health: "degraded", healthError: expect.any(String) });
    expect((await call("/api/sites/shop", { cookie: cookieHeader })).body.site.degraded).toBe(1);

    shop.mode = "ok";
    expect((await run("items.list", { connection: loginId })).status).toBe(200);
    cap = (await call("/api/v1/sites/shop/capabilities", { token })).body.capabilities.find(
      (c: { key: string }) => c.key === "items.list",
    );
    expect(cap).toMatchObject({ health: "ok", healthError: null });
  });

  it("says when a failure may pass, with the site's status", async () => {
    shop.mode = "down";
    const down = await run("items.list", { connection: loginId });
    expect(down.status).toBe(502);
    expect(down.body.error).toMatchObject({
      code: "CAPABILITY_FAILED",
      reason: "status",
      retryable: true,
      status: 503,
    });
    // An outage isn't drift.
    expect((await versionsOf("items.list")).active?.health).toBe("ok");
  });

  it("keeps rotated cookies, and asks for a sign-in on a sign-out without calling it drift", async () => {
    shop.mode = "rotate";
    expect((await run("items.list", { connection: loginId })).status).toBe(200);
    const loaded = await loadSession(loginId);
    expect(loaded?.state.storageState.cookies.find((c) => c.name === "sid")?.value).toBe(
      "rotated-value",
    );

    // An HTTP-checked session gets checked soon; it isn't expired on the site's word alone.
    const later = Date.now() + 60 * 60 * 1000;
    await db
      .updateTable("siteSession")
      .set({ nextCheckAt: later })
      .where("connectionId", "=", loginId)
      .execute();
    shop.mode = "signedOut";
    const refused = await run("items.list", { connection: loginId });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("SIGN_IN_REQUIRED");
    const row = await sessionRow(loginId);
    expect(row?.status).toBe("authenticated");
    expect(row?.nextCheckAt).toBeLessThan(later);
    const cap = await versionsOf("items.list");
    expect(cap.active?.health).toBe("ok");
    await signIn(await connectionRow(loginId), [cookie("sid", SID)]);
  });

  it("never returns or keeps session values a site echoes back", async () => {
    const drafts = async () =>
      (await call("/api/sites/shop", { cookie: cookieHeader })).body.site.draftCapabilities;
    const before = await drafts();
    const saved = await call("/api/sites/shop/capabilities", {
      cookie: cookieHeader,
      body: { definition: readMe },
    });
    // A key with only a draft counts until a version is active.
    expect(await drafts()).toBe(before + 1);
    const tested = await call(
      `/api/sites/shop/capabilities/versions/${saved.body.version.id}/test`,
      {
        cookie: cookieHeader,
        body: { connection: loginId },
      },
    );
    expect(tested.body.run.status).toBe("succeeded");
    expect(tested.body.run.observations.output).toMatchObject({ name: "Me" });
    const ran = await run("me.read", { connection: loginId });
    expect(ran.status).toBe(200);
    expect(ran.body.output).toMatchObject({ name: "Me" });
    expect(await drafts()).toBe(before);
    const definition = (await versionsOf("me.read")).versions[0]!.definition;
    for (const kept of [tested.body.run, ran.body, definition]) {
      const text = JSON.stringify(kept);
      expect(text).not.toContain(SID);
      expect(text).not.toContain(ROTATED);
    }
    // Scrubbed consistently, the fixture still replays, so it's kept.
    expect(definition.fixtures?.length).toBeGreaterThan(0);
    // The rotated cookie itself is kept (sealed), so the session goes on working.
    const loaded = await loadSession(loginId);
    expect(loaded?.state.storageState.cookies.find((c) => c.name === "sid")?.value).toBe(ROTATED);
    await signIn(await connectionRow(loginId), [cookie("sid", SID)]);
  });

  it("runs browser capabilities in the owner's bridge", async () => {
    const saved = await call("/api/sites/shop/capabilities", {
      cookie: cookieHeader,
      body: { definition: readTitles },
    });
    expect(saved.status).toBe(201);
    const test = () =>
      call(`/api/sites/shop/capabilities/versions/${saved.body.version.id}/test`, {
        cookie: cookieHeader,
        body: { connection: loginId },
      });
    const without = await test();
    expect(without.status).toBe(409);
    expect(without.body.error.code).toBe("NO_BRIDGE");

    const bridge = fakeBridge(userId, (cmd) => {
      switch (cmd.op) {
        case "navigate":
          return { url: String(cmd.url), title: "Items", status: 200 };
        case "extract":
          return { items: [{ title: "Alpha" }, { title: "Beta" }], url: `${HOST}/items` };
        case "snapshot":
          return snapshot({ url: `${HOST}/items` });
        case "storageState":
          return {
            state: { cookies: [cookie("sid", SID)], origins: [] },
            userAgent: "TestBrowser/1.0",
          };
        default:
          return {};
      }
    });
    const tested = await test();
    expect(tested.body.run.error).toBeNull();
    expect(tested.body.run.status).toBe("succeeded");
    expect(bridge.commands.map((c) => c.op)).toEqual([
      "open",
      "navigate",
      "extract",
      "snapshot",
      "storageState",
      "close",
    ]);
    // The session goes to the bridge for the site's own domains only.
    expect(bridge.commands[0]).toMatchObject({ domains: ["shop.example"] });
    expect(bridge.commands[0]!.storageState).toMatchObject({ cookies: [{ value: SID }] });
    const res = await run("titles.read", { connection: loginId });
    expect(res.body).toMatchObject({ output: ["Alpha", "Beta"], status: null, version: 1 });
  });

  it("raises AI drafts to their effect, keeps a repair's key and refuses off-site drafts", async () => {
    const asRead = proposedCapability(JSON.stringify({ ...createItem, effect: "read" }));
    expect(asRead.ok && asRead.definition.effect).toBe("write");
    const withFixtures = proposedCapability(
      JSON.stringify({ ...listItems, fixtures: [{ input: {}, output: [] }] }),
    );
    expect(withFixtures.ok && withFixtures.definition.fixtures).toBeUndefined();

    const cap = await versionsOf("items.list");
    const propose = () =>
      call("/api/sites/shop/capabilities/propose", {
        cookie: cookieHeader,
        body: { versionId: cap.active?.id },
      });
    const unconfigured = await propose();
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.body.error.code).toBe("NOT_CONFIGURED");

    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("OPENROUTER_MODEL", "test/model");
    let drafts: unknown[] = [];
    const { seen } = stubFetch({
      "https://openrouter.ai/api/v1/chat/completions": () =>
        Response.json({
          model: "test/model",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  capabilities: drafts.map((d) => ({
                    definition_json: JSON.stringify(d),
                    why: "fixed",
                  })),
                  reason: "repair",
                }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
    });
    drafts = [
      {
        ...listItems,
        execution: {
          ...listItems.execution,
          request: { method: "GET", url: "https://evil.test/api" },
        },
      },
    ];
    const offSite = await propose();
    expect(offSite.status).toBe(400);
    expect(offSite.body.error.message).toMatch(/refused/);
    drafts = [{ ...listItems, key: "something.else", name: "Repaired" }];
    const repaired = await propose();
    expect(repaired.status).toBe(200);
    // A repair keeps the key, and is only a draft.
    expect(repaired.body.versions[0]).toMatchObject({
      key: "items.list",
      status: "draft",
      source: "ai",
      note: "fixed",
    });
    // The model saw the definition and the shapes, never the session or response values.
    const prompt = JSON.stringify(JSON.parse(seen.at(-1)!.body!).messages);
    expect(prompt).toContain("items.list");
    expect(prompt).not.toContain(SID);
    expect(prompt).not.toContain("Alpha");
    const generations = await db
      .selectFrom("aiGeneration")
      .select(["purpose", "status"])
      .where("userId", "=", userId)
      .execute();
    expect(generations).toEqual([
      { purpose: "site-capability", status: "succeeded" },
      { purpose: "site-capability", status: "succeeded" },
    ]);
  });

  it("retires an active version, taking it out of the API", async () => {
    const cap = await versionsOf("items.create");
    const retired = await call(`/api/sites/shop/capabilities/versions/${cap.active?.id}/retire`, {
      cookie: cookieHeader,
      body: {},
    });
    expect(retired.body.version.status).toBe("retired");
    const keys = (await call("/api/v1/sites/shop/capabilities", { token })).body.capabilities.map(
      (c: { key: string }) => c.key,
    );
    expect(keys).not.toContain("items.create");
    const res = await run("items.create", { connection: loginId, input: { title: "x" } });
    expect(res.status).toBe(404);
    expect(res.body.error.message).toMatch(/no active capability/);
  });

  it("scrubs stored passwords and TOTP codes typed during a recording", async () => {
    const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    const withCode = await call("/api/sites/shop/connections", {
      cookie: cookieHeader,
      body: {
        label: "Second",
        username: "two@shop.example",
        password: 'pa"ss word!',
        totpSecret: secret,
      },
    });
    expect(withCode.status).toBe(201);
    const code = await totp(secret);
    // Typed into ordinary fields the capture has no reason to mask.
    const capture = {
      actions: [
        {
          kind: "fill",
          url: `${HOST}/notes`,
          target: { css: "#q", role: "searchbox", name: "Search", label: null, placeholder: null },
          value: "s3cret-pw",
          key: null,
          at: 1,
        },
        {
          kind: "fill",
          url: `${HOST}/notes`,
          target: { css: "#n", role: "textbox", name: "Note", label: null, placeholder: null },
          value: `code ${code}`,
          key: null,
          at: 2,
        },
      ],
      exchanges: [
        {
          method: "POST",
          url: `${HOST}/api/notes`,
          status: 200,
          resourceType: "fetch",
          contentType: "application/json",
          requestHeaders: { "content-type": "application/json" },
          droppedHeaders: ["cookie"],
          requestBody: JSON.stringify({ text: "s3cret-pw", other: 'pa"ss word!', code }),
          responseBody: JSON.stringify({ notes: [{ id: "n1", text: "s3cret-pw" }] }),
          truncated: false,
          at: 3,
        },
        {
          method: "POST",
          url: `${HOST}/api/form`,
          status: 200,
          resourceType: "fetch",
          contentType: "application/json",
          requestHeaders: { "content-type": "application/x-www-form-urlencoded" },
          droppedHeaders: [],
          requestBody: `memo=${encodeURIComponent('pa"ss word!').replaceAll("%20", "+")}`,
          responseBody: JSON.stringify({ ok: true }),
          truncated: false,
          at: 4,
        },
      ],
    };
    fakeBridge(userId, (cmd) => {
      switch (cmd.op) {
        case "open":
          return { userAgent: "TestBrowser/1.0" };
        case "record":
          return { recording: true };
        case "navigate":
          return { url: String(cmd.url), title: "Notes", status: 200 };
        case "screenshot":
          return { image: "data:image/png;base64,AAAA", url: `${HOST}/notes` };
        case "capture":
          return { capture, url: `${HOST}/notes` };
        case "storageState":
          return { state: { cookies: [cookie("sid", SID)], origins: [] }, userAgent: "T/1" };
        default:
          return {};
      }
    });
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("OPENROUTER_MODEL", "test/model");
    const { seen } = stubFetch({
      "https://openrouter.ai/api/v1/chat/completions": () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify({ capabilities: [], reason: "nothing" }) },
            },
          ],
        }),
    });
    const started = await call("/api/sites/shop/record", {
      cookie: cookieHeader,
      body: { connection: loginId, url: `${HOST}/notes` },
    });
    let current = started.body.run;
    for (let i = 0; i < 300 && current.status !== "waiting"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      current = (await call(`/api/sites/runs/${current.id}`, { cookie: cookieHeader })).body.run;
    }
    await call(`/api/sites/runs/${current.id}/control`, {
      cookie: cookieHeader,
      body: { action: "confirm" },
    });
    await runner.idle();
    const done = (await call(`/api/sites/runs/${current.id}`, { cookie: cookieHeader })).body.run;
    expect(done.status).toBe("succeeded");
    const capabilities = (await call("/api/sites/shop/capabilities", { cookie: cookieHeader }))
      .body;
    const prompt = seen.length ? JSON.stringify(JSON.parse(seen.at(-1)!.body!).messages) : "";
    expect(seen.length).toBeGreaterThan(0);
    for (const [what, text] of [
      ["the run", JSON.stringify(done)],
      ["the drafts", JSON.stringify(capabilities)],
      ["the AI prompt", prompt],
    ] as const) {
      for (const value of ["s3cret-pw", 'pa\\"ss word!', "pa%22ss+word!", 'pa"ss word', code]) {
        expect(text, `${what} contains ${value}`).not.toContain(value);
      }
    }
    await call(`/api/connections/${withCode.body.connection.id}`, {
      cookie: cookieHeader,
      method: "DELETE",
    });
  });

  it("records a task and drafts capabilities from it, showing the AI no values", async () => {
    const orders = { orders: [{ id: "o-981", title: "Running shoes", total: 89.5 }] };
    const capture = {
      actions: [
        {
          kind: "fill",
          url: `${HOST}/orders`,
          target: { css: "#q", role: "searchbox", name: "Search", label: null, placeholder: null },
          value: "running shoes",
          key: null,
          at: 1,
        },
      ],
      exchanges: [
        {
          method: "GET",
          url: `${HOST}/api/orders?q=running+shoes`,
          status: 200,
          resourceType: "fetch",
          contentType: "application/json",
          requestHeaders: { accept: "application/json" },
          droppedHeaders: ["cookie"],
          requestBody: null,
          responseBody: JSON.stringify(orders),
          truncated: false,
          at: 2,
        },
      ],
    };
    const bridge = fakeBridge(userId, (cmd) => {
      switch (cmd.op) {
        case "open":
          return { userAgent: "TestBrowser/1.0" };
        case "record":
          return { recording: true };
        case "navigate":
          return { url: String(cmd.url), title: "Orders", status: 200 };
        case "screenshot":
          return { image: "data:image/png;base64,AAAA", url: `${HOST}/orders` };
        case "capture":
          return { capture, url: `${HOST}/orders` };
        case "storageState":
          return {
            state: { cookies: [cookie("sid", SID)], origins: [] },
            userAgent: "TestBrowser/1.0",
          };
        default:
          return {};
      }
    });
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("OPENROUTER_MODEL", "test/model");
    const drafted = {
      ...listItems,
      key: "orders.search",
      name: "Search orders",
      execution: {
        kind: "http",
        request: { method: "GET", url: `${HOST}/api/orders`, query: { q: "{{input.q}}" } },
        response: { status: [200], output: "body.orders" },
      },
    };
    const { seen } = stubFetch({
      "https://openrouter.ai/api/v1/chat/completions": () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  capabilities: [{ definition_json: JSON.stringify(drafted), why: "Searches" }],
                  reason: "one search",
                }),
              },
            },
          ],
        }),
    });

    const started = await call("/api/sites/shop/record", {
      cookie: cookieHeader,
      body: { connection: loginId, url: `${HOST}/orders` },
    });
    expect(started.status).toBe(201);
    let current = started.body.run;
    for (let i = 0; i < 300 && current.status !== "waiting"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      current = (await call(`/api/sites/runs/${current.id}`, { cookie: cookieHeader })).body.run;
    }
    expect(current.waitingFor).toMatch(/press Done/);
    await call(`/api/sites/runs/${current.id}/control`, {
      cookie: cookieHeader,
      body: { action: "confirm" },
    });
    await runner.idle();
    const done = (await call(`/api/sites/runs/${current.id}`, { cookie: cookieHeader })).body.run;
    expect(done.error).toBeNull();
    expect(done.status).toBe("succeeded");
    expect(bridge.commands[0]).toMatchObject({
      op: "open",
      domains: ["shop.example"],
      storageState: { cookies: [{ value: SID }] },
    });
    expect(done.observations.candidates.length).toBeGreaterThan(0);
    expect(done.observations.aiDrafts).toEqual([
      { key: "orders.search", version: 1, note: "Searches" },
    ]);
    const sources = (
      await call("/api/sites/shop/capabilities", { cookie: cookieHeader })
    ).body.capabilities.flatMap((c: { versions: { source: string }[] }) =>
      c.versions.map((v) => v.source),
    );
    expect(sources).toEqual(expect.arrayContaining(["detected", "ai"]));

    // The model saw the request's structure, not what was typed or returned.
    const prompt = JSON.stringify(JSON.parse(seen.at(-1)!.body!).messages);
    expect(prompt).toContain("/api/orders");
    expect(prompt).toContain("searchbox");
    for (const value of ["running", "shoes", "o-981", "89.5", SID]) {
      expect(prompt).not.toContain(value);
    }
  });
});
