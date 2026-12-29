/**
 * Connect sessions and scoped tokens: pairing (the token delivered once), who may read a
 * session, long polls, expiry and cancelling, the rate limit, every rule a scoped token runs
 * under, OAuth accounts connected from a session's page, and the sweep. Repairs of site logins
 * (through the bridge) are in `sites.test.ts`.
 */
import type {
  ConnectSession,
  ConnectSessionCreated,
  Connection,
  Me,
  TokenScope,
} from "@scrapeloom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ConnectPage, GrantInfo } from "../server/connect/types.ts";
import {
  listeningPolls,
  noteOAuthConnected,
  readConnectSession,
  resetPairingLimits,
  sweepConnectSessions,
} from "../server/connect/store.ts";
import { addressGroup } from "../server/client-ip.ts";
import { createOAuthConnection } from "../server/connections/store.ts";
import { db } from "../server/db/database.ts";
import {
  activateSignIn,
  apiToken,
  call,
  connectionRow,
  cookie,
  makeSite,
  makeUser,
  sessionCookie,
  signIn,
  stubFetch,
} from "./helpers.ts";

let ip = 0;
/**
 * Each pairing from its own address (the entry the proxy appended, on the right; the left is
 * whatever the client sent), so the per-address limit only bites where it's tested.
 */
const fromAddress = () => ({ "x-forwarded-for": `10.0.0.1, 198.51.100.${++ip % 250}` });

beforeEach(() => {
  vi.stubEnv("SCRAPE_WEAVER_IP_HEADER", "x-forwarded-for");
  resetPairingLimits();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function person() {
  const user = await makeUser();
  return { user, cookie: await sessionCookie(user.email), token: await apiToken(user.id) };
}

type Person = Awaited<ReturnType<typeof person>>;

async function pair(body: Record<string, unknown> = { client: { name: "scrapbook" } }) {
  const res = await call("/api/v1/connect-sessions", { body, headers: fromAddress() });
  expect(res.status).toBe(201);
  return res.body as ConnectSessionCreated;
}

async function page(p: Person, id: string): Promise<ConnectPage> {
  const res = await call(`/api/connect-sessions/${id}`, { cookie: p.cookie });
  expect(res.status).toBe(200);
  return res.body.session;
}

async function approve(p: Person, id: string, body: Record<string, unknown> = { connections: [] }) {
  return call(`/api/connect-sessions/${id}/approve`, { cookie: p.cookie, body });
}

const poll = (id: string, bearer: string, wait = 0) =>
  call(`/api/v1/connect-sessions/${id}${wait ? `?wait=${wait}` : ""}`, { token: bearer });

/** Pairs an app with `p`, granting `connections`; returns the scoped token. */
async function scopedToken(
  p: Person,
  connections: string[],
  opts: { want?: Record<string, unknown>; maxEffect?: string } = {},
) {
  const created = await pair({
    client: { name: "scrapbook", detail: "Personal" },
    ...(opts.want ? { want: opts.want } : {}),
  });
  const approved = await approve(p, created.id, {
    connections,
    ...(opts.maxEffect ? { maxEffect: opts.maxEffect } : {}),
  });
  expect(approved.status).toBe(200);
  const done = (await poll(created.id, created.pollToken!)).body as ConnectSession;
  expect(done.token).toMatch(/^swk_/);
  return done.token!;
}

/** A user with a site (`shop`), two logins (the first signed in) and one OAuth account. */
async function world() {
  const p = await person();
  const site = await makeSite(p.user.id);
  await activateSignIn(site.id);
  const login = async (label: string) =>
    (
      await call("/api/v1/connections", {
        token: p.token,
        body: { site: "shop", label, username: `${label}@shop.example`, password: "pw-123456" },
      })
    ).body as Connection;
  const ann = await login("ann");
  const bob = await login("bob");
  await signIn(await connectionRow(ann.id), [cookie("sid", "ann-session")]);
  const app = await call("/api/oauth-apps", {
    cookie: p.cookie,
    body: {
      name: "Example",
      clientId: "client-1",
      clientSecret: "s3cret",
      authorizationUrl: "https://auth.example/authorize",
      tokenUrl: "https://auth.example/token",
      apiDomains: ["api.example"],
    },
  });
  const appRow = await db
    .selectFrom("oauthApp")
    .selectAll()
    .where("id", "=", app.body.app.id)
    .executeTakeFirstOrThrow();
  const account = await createOAuthConnection({
    ownerId: p.user.id,
    app: appRow,
    label: "Work",
    credential: { type: "oauth2", accessToken: "at-1", scopes: [], tokenUrl: appRow.tokenUrl },
  });
  return { ...p, site, ann, bob, account, app: app.body.app as { id: string; slug: string } };
}

describe("pairing", () => {
  it("pairs an app with the account that approves it, and delivers the token once", async () => {
    const created = await pair({ client: { name: "scrapbook", detail: "Personal" } });
    expect(created).toMatchObject({
      kind: "pair",
      status: "pending",
      url: `https://weaver.test/connect/${created.id}`,
      code: expect.stringMatching(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/),
      pollToken: expect.stringMatching(/^swp_/),
      token: null,
      user: null,
      connections: [],
    });
    expect(created.id.length).toBeGreaterThanOrEqual(24);
    const ttl = Date.parse(created.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);

    // The page: who's asking (not verified), the code, nothing to pick for a plain pairing.
    const ann = await person();
    expect(await page(ann, created.id)).toMatchObject({
      kind: "pair",
      status: "pending",
      code: created.code,
      client: { name: "scrapbook", detail: "Personal" },
      grants: true,
      maxEffect: "write",
      want: null,
      mayAct: true,
      refusal: null,
      candidates: [],
      approvedBy: null,
    });

    // A long poll wakes when the person approves.
    const started = Date.now();
    const waiting = poll(created.id, created.pollToken!, 20);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const approved = await approve(ann, created.id);
    expect(approved.body.session).toMatchObject({
      status: "completed",
      approvedBy: { id: ann.user.id },
      mayAct: false,
      refusal: "settled",
    });
    const done = (await waiting).body as ConnectSession;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(done).toMatchObject({
      status: "completed",
      token: expect.stringMatching(/^swk_/),
      user: { id: ann.user.id, email: ann.user.email },
      connections: [],
    });

    // Once: every later answer has no token, and nothing in the database holds it.
    const again = await poll(created.id, created.pollToken!);
    expect(again.body).toMatchObject({ status: "completed", token: null });
    const row = await db
      .selectFrom("connectSession")
      .selectAll()
      .where("id", "=", created.id)
      .executeTakeFirstOrThrow();
    expect(row.sealedToken).toBeNull();
    expect(row.deliveredAt).toEqual(expect.any(Number));
    const tokens = await db.selectFrom("token").selectAll().execute();
    expect(JSON.stringify([row, tokens])).not.toContain(done.token!);

    // The token is scoped, and listed under Connected apps, not API tokens.
    const me = (await call("/api/v1/me", { token: done.token! })).body as Me;
    expect(me.user.id).toBe(ann.user.id);
    expect(me.token?.scope).toEqual({
      client: { name: "scrapbook", detail: "Personal" },
      connections: [],
      maxEffect: "write",
    } satisfies TokenScope);
    const grants = (await call("/api/grants", { cookie: ann.cookie })).body.grants as GrantInfo[];
    expect(grants).toEqual([
      expect.objectContaining({
        client: { name: "scrapbook", detail: "Personal" },
        approvedBy: { id: ann.user.id, name: ann.user.name, email: ann.user.email },
        maxEffect: "write",
        connections: [],
        lastUsedAt: expect.any(Number),
      }),
    ]);
    const listed = (await call("/api/tokens?kind=api", { cookie: ann.cookie })).body.tokens;
    expect(listed.map((t: { id: string }) => t.id)).not.toContain(grants[0]!.id);
    // A scoped token can't be revoked as an API token (it's a connected app).
    expect(
      (await call(`/api/tokens/${grants[0]!.id}`, { cookie: ann.cookie, method: "DELETE" })).status,
    ).toBe(404);

    // Settled: it can't be approved twice.
    expect((await approve(ann, created.id)).status).toBe(409);
  });

  it("refuses bad pairing requests", async () => {
    for (const body of [
      {},
      { client: { name: "  " } },
      { client: { name: "x" }, want: { kind: "repair", connection: "c1" } },
      { client: { name: "x" }, maxEffect: "everything" },
      { client: { name: "x" }, want: { kind: "nope" } },
    ]) {
      const res = await call("/api/v1/connect-sessions", { body, headers: fromAddress() });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("BAD_REQUEST");
    }
  });

  it("lets only the poll token (or the token that made it) read and cancel a session", async () => {
    const created = await pair();
    const other = await pair();
    const p = await person();
    expect((await call(`/api/v1/connect-sessions/${created.id}`)).status).toBe(401);
    for (const bearer of [other.pollToken!, "swp_nope", p.token]) {
      expect((await poll(created.id, bearer)).status).toBe(404);
      const cancel = await call(`/api/v1/connect-sessions/${created.id}`, {
        token: bearer,
        method: "DELETE",
      });
      expect(cancel.status).toBe(404);
    }
    // A poll token is good for its session and nothing else.
    const me = await call("/api/v1/me", { token: created.pollToken! });
    expect(me.status).toBe(401);
    expect(me.body.error.message).toMatch(/poll token/);

    // A session made with a token: that token only.
    const w = await world();
    const mine = await call("/api/v1/connect-sessions", {
      token: w.token,
      body: { want: { kind: "site", site: "shop" } },
    });
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({ kind: "site", pollToken: null, user: { id: w.user.id } });
    expect((await poll(mine.body.id, w.token)).status).toBe(200);
    expect((await poll(mine.body.id, await apiToken(w.user.id))).status).toBe(404);
    expect((await poll(mine.body.id, created.pollToken!)).status).toBe(404);
    // With a token, `want` is required.
    const noWant = await call("/api/v1/connect-sessions", { token: w.token, body: {} });
    expect(noWant.status).toBe(400);
  });

  it("answers a long poll when it times out, and expires and cancels sessions", async () => {
    const created = await pair();
    const started = Date.now();
    const res = await poll(created.id, created.pollToken!, 1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(res.body.status).toBe("pending");

    // Overdue: expired, and the page can't approve it.
    await db
      .updateTable("connectSession")
      .set({ expiresAt: Date.now() - 1 })
      .where("id", "=", created.id)
      .execute();
    expect((await poll(created.id, created.pollToken!)).body.status).toBe("expired");
    const p = await person();
    expect(await page(p, created.id)).toMatchObject({ status: "expired", mayAct: false });
    expect((await approve(p, created.id)).status).toBe(409);

    // Cancelled by the app: settled, and cancelling again changes nothing.
    const other = await pair();
    const cancel = () =>
      call(`/api/v1/connect-sessions/${other.id}`, {
        token: other.pollToken!,
        method: "DELETE",
      });
    expect((await cancel()).body.status).toBe("cancelled");
    expect((await cancel()).body.status).toBe("cancelled");
    expect((await approve(p, other.id)).status).toBe(409);

    // Declined by the person.
    const third = await pair();
    const declined = await call(`/api/connect-sessions/${third.id}/decline`, {
      cookie: p.cookie,
      method: "POST",
    });
    expect(declined.body.session.status).toBe("declined");
    expect((await poll(third.id, third.pollToken!)).body).toMatchObject({
      status: "declined",
      token: null,
    });
  });

  it("limits pairing requests per address, and caps pending ones", async () => {
    vi.stubEnv("SCRAPE_WEAVER_PAIRING_LIMIT", "3");
    const from = (address: string) =>
      call("/api/v1/connect-sessions", {
        body: { client: { name: "x" } },
        headers: { "x-forwarded-for": address },
      });
    for (let i = 0; i < 3; i++) expect((await from("203.0.113.7")).status).toBe(201);
    const limited = await from("203.0.113.7");
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: "RATE_LIMITED", retryable: true });
    expect((await from("203.0.113.8")).status).toBe(201);

    const { count } = await db
      .selectFrom("connectSession")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("kind", "=", "pair")
      .where("status", "=", "pending")
      .where("expiresAt", ">", Date.now())
      .executeTakeFirstOrThrow();
    vi.stubEnv("SCRAPE_WEAVER_PAIRING_PENDING_MAX", String(Number(count) + 1));
    expect((await from("203.0.113.9")).status).toBe(201);
    const capped = await from("203.0.113.10");
    expect(capped.status).toBe(429);
    expect(capped.body.error.message).toMatch(/waiting/);
  });

  it("pairs with a want: the connections picked are granted at once", async () => {
    const w = await world();
    const created = await pair({
      client: { name: "scrapbook" },
      want: { kind: "site", site: "shop", suggest: { name: "Shop", startUrl: "https://x/" } },
      maxEffect: "destructive",
    });
    const view = await page(w, created.id);
    expect(view).toMatchObject({
      want: { kind: "site", site: { slug: "shop" }, suggest: { name: "Shop" } },
      maxEffect: "destructive",
    });
    expect(view.candidates.map((c) => c.id).toSorted()).toEqual([w.ann.id, w.bob.id].toSorted());

    // Not logins of the site, someone else's, or nothing at all: refused.
    const other = await world();
    for (const connections of [[w.account.id], [other.ann.id], []]) {
      expect((await approve(w, created.id, { connections })).status).toBe(400);
    }
    const ok = await approve(w, created.id, { connections: [w.ann.id], maxEffect: "read" });
    expect(ok.status).toBe(200);
    const done = (await poll(created.id, created.pollToken!)).body as ConnectSession;
    expect(done.connections.map((c) => c.id)).toEqual([w.ann.id]);
    const me = (await call("/api/v1/me", { token: done.token! })).body as Me;
    expect(me.token?.scope).toMatchObject({ connections: [w.ann.id], maxEffect: "read" });
  });

  it("shows another account's session as theirs, and refuses changes from cross-site pages", async () => {
    const w = await world();
    const mine = await call("/api/v1/connect-sessions", {
      token: w.token,
      body: { want: { kind: "oauth", app: "example", label: "Work" } },
    });
    const stranger = await person();
    expect(await page(stranger, mine.body.id)).toMatchObject({
      mayAct: false,
      refusal: "other-account",
      want: null,
      candidates: [],
      connections: [],
    });
    const refused = await approve(stranger, mine.body.id, { connections: [w.account.id] });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("NOT_ALLOWED");

    const created = await pair();
    const crossSite = await call(`/api/connect-sessions/${created.id}/approve`, {
      cookie: w.cookie,
      body: { connections: [] },
      headers: { origin: "https://evil.example" },
    });
    expect(crossSite.status).toBe(403);
    const fetchSite = await call(`/api/connect-sessions/${created.id}/approve`, {
      cookie: w.cookie,
      body: { connections: [] },
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(fetchSite.status).toBe(403);
    const sameSite = await call(`/api/connect-sessions/${created.id}/approve`, {
      cookie: w.cookie,
      body: { connections: [] },
      headers: { origin: "https://weaver.test" },
    });
    expect(sameSite.status).toBe(200);
  });
});

describe("scoped tokens", () => {
  it("see only their grant, change nothing, and run within their ceiling", async () => {
    const w = await world();
    const scoped = await scopedToken(w, [w.ann.id], {
      want: { kind: "site", site: "shop" },
      maxEffect: "read",
    });
    const as = (path: string, init: Parameters<typeof call>[1] = {}) =>
      call(path, { ...init, token: scoped });

    // Only the granted connection, and only its site, with counts of granted logins only.
    const list = await as("/api/v1/connections");
    expect(list.body.connections.map((c: Connection) => c.id)).toEqual([w.ann.id]);
    expect((await as("/api/v1/connections?site=shop")).body.connections).toHaveLength(1);
    expect((await as(`/api/v1/connections/${w.ann.id}`)).body.id).toBe(w.ann.id);
    for (const id of [w.bob.id, w.account.id, "nope"]) {
      const res = await as(`/api/v1/connections/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
      expect((await as(`/api/v1/connections/${id}/token`, { method: "POST" })).status).toBe(404);
    }
    expect((await as(`/api/v1/connections?app=${w.app.slug}`)).status).toBe(404);
    const sites = (await as("/api/v1/sites")).body.sites;
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({ slug: "shop", connections: { total: 1, ready: 1 } });
    await makeSite(w.user.id, ["other.example"], "other");
    expect((await as("/api/v1/sites/other")).status).toBe(404);
    expect((await as("/api/v1/sites/other/capabilities")).status).toBe(404);

    // Nothing that creates, changes or deletes; no scrapers or OAuth apps.
    for (const [path, init] of [
      ["/api/v1/connections", { body: { site: "shop", label: "x" } }],
      [`/api/v1/connections/${w.ann.id}`, { method: "PATCH", body: { label: "x" } }],
      [`/api/v1/connections/${w.ann.id}`, { method: "DELETE" }],
      ["/api/v1/sites", { body: { name: "x", startUrl: "https://x.example/" } }],
      ["/api/v1/oauth-apps", {}],
      [`/api/v1/oauth-apps/${w.app.slug}`, {}],
      ["/api/v1/scrapers", {}],
      ["/api/v1/scrapers/anything/run", { body: {} }],
    ] as const) {
      const res = await as(path, init);
      expect(res.status, path).toBe(403);
      expect(res.body.error.code).toBe("NOT_ALLOWED");
    }

    // The proxy: GET and HEAD only, with a read grant.
    const { seen } = stubFetch({
      "https://shop.example/api/items": () => Response.json({ items: [{ id: "a", title: "A" }] }),
      "https://shop.example/account": () => new Response("<a>sign out</a>"),
    });
    const got = await as(`/api/v1/connections/${w.ann.id}/fetch`, {
      body: { url: "https://shop.example/api/items" },
    });
    expect(got.status).toBe(200);
    const posted = await as(`/api/v1/connections/${w.ann.id}/fetch`, {
      body: { method: "POST", url: "https://shop.example/api/items", body: "{}" },
    });
    expect(posted.status).toBe(403);
    expect(posted.body.error.code).toBe("NOT_ALLOWED");
    expect(seen.filter((r) => r.method === "POST")).toHaveLength(0);
    expect((await as(`/api/v1/connections/${w.ann.id}/check`, { method: "POST" })).status).toBe(
      200,
    );

    // Capabilities: a read one runs; a write one is above the ceiling.
    for (const definition of [
      {
        version: 1,
        key: "items.list",
        name: "List items",
        effect: "read",
        input: { type: "object", properties: {} },
        output: { type: "array" },
        execution: {
          kind: "http",
          request: { method: "GET", url: "https://shop.example/api/items" },
          response: { status: [200], output: "body.items" },
        },
      },
      {
        version: 1,
        key: "items.create",
        name: "Create item",
        effect: "write",
        input: { type: "object", properties: {} },
        output: { type: "object" },
        execution: {
          kind: "http",
          request: { method: "POST", url: "https://shop.example/api/items", body: "{}" },
          response: { status: [201], output: "body" },
        },
      },
    ]) {
      const saved = await call("/api/sites/shop/capabilities", {
        cookie: w.cookie,
        body: { definition },
      });
      expect(saved.status).toBe(201);
      const active = await call(
        `/api/sites/shop/capabilities/versions/${saved.body.version.id}/activate`,
        { cookie: w.cookie, body: { force: true } },
      );
      expect(active.status).toBe(200);
    }
    const read = await as("/api/v1/sites/shop/capabilities/items.list/run", {
      body: { connection: w.ann.id },
    });
    expect(read.status).toBe(200);
    expect(read.body.output).toEqual([{ id: "a", title: "A" }]);
    const write = await as("/api/v1/sites/shop/capabilities/items.create/run", {
      body: { connection: w.ann.id },
    });
    expect(write.status).toBe(403);
    expect(write.body.error.message).toMatch(/write capability/);
    // As a login outside the grant: not found.
    const outside = await as("/api/v1/sites/shop/capabilities/items.list/run", {
      body: { connection: w.bob.id },
    });
    expect(outside.status).toBe(404);
    // A personal token runs either.
    const personal = await call("/api/v1/sites/shop/capabilities/items.list/run", {
      token: w.token,
      body: { connection: w.bob.id },
    });
    expect(personal.status).not.toBe(403);
  });

  it("grow with connect sessions, give connections back, and stop at revoke", async () => {
    const w = await world();
    const scoped = await scopedToken(w, [w.ann.id], {
      want: { kind: "site", site: "shop" },
    });
    const scope = async () =>
      ((await call("/api/v1/me", { token: scoped })).body as Me).token?.scope?.connections;

    // A session made with the scoped token shows the app's own name; what's allowed is granted.
    const more = await call("/api/v1/connect-sessions", {
      token: scoped,
      body: { client: { name: "ignored" }, want: { kind: "site", site: "shop" } },
    });
    expect(more.status).toBe(201);
    const view = await page(w, more.body.id);
    expect(view).toMatchObject({
      client: { name: "scrapbook", detail: "Personal" },
      grants: true,
      want: { kind: "site", site: { slug: "shop" } },
    });
    expect((await approve(w, more.body.id, { connections: [w.bob.id] })).status).toBe(200);
    expect((await scope())?.toSorted()).toEqual([w.ann.id, w.bob.id].toSorted());
    expect(
      (await poll(more.body.id, scoped)).body.connections.map((c: Connection) => c.id),
    ).toEqual([w.bob.id]);
    // It can only repair what it was granted.
    const repairOther = await call("/api/v1/connect-sessions", {
      token: scoped,
      body: { want: { kind: "repair", connection: w.account.id } },
    });
    expect(repairOther.status).toBe(404);

    // Giving one back.
    const release = (id: string) =>
      call(`/api/v1/grant/connections/${id}`, { token: scoped, method: "DELETE" });
    expect((await release(w.bob.id)).body).toEqual({ ok: true });
    expect((await release(w.bob.id)).status).toBe(404);
    expect((await call(`/api/v1/connections/${w.bob.id}`, { token: scoped })).status).toBe(404);
    // Personal tokens have no grant.
    expect((await call("/api/v1/grant", { token: w.token, method: "DELETE" })).status).toBe(403);

    // Deleting a connection takes it out of every grant.
    await call(`/api/v1/connections/${w.ann.id}`, { token: w.token, method: "DELETE" });
    expect(await scope()).toEqual([]);

    // Revoking: the token stops working at once.
    expect((await call("/api/v1/grant", { token: scoped, method: "DELETE" })).body).toEqual({
      ok: true,
    });
    const after = await call("/api/v1/me", { token: scoped });
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe("UNAUTHENTICATED");
    expect((await call("/api/grants", { cookie: w.cookie })).body.grants).toEqual([]);
  });

  it("are listed, changed and revoked under Connected apps", async () => {
    const w = await world();
    const scoped = await scopedToken(w, [w.ann.id], { want: { kind: "site" } });
    const [grant] = (await call("/api/grants", { cookie: w.cookie })).body.grants as GrantInfo[];
    expect(grant).toMatchObject({
      client: { name: "scrapbook", detail: "Personal" },
      prefix: expect.stringMatching(/^swk_/),
      maxEffect: "write",
      connections: [{ id: w.ann.id }],
    });
    expect(scoped.startsWith(grant!.prefix)).toBe(true);
    const forConnection = (id: string) =>
      call(`/api/grants?connection=${id}`, { cookie: w.cookie }).then((r) => r.body.grants);
    expect(await forConnection(w.ann.id)).toHaveLength(1);
    expect(await forConnection(w.bob.id)).toHaveLength(0);

    const changed = await call(`/api/grants/${grant!.id}`, {
      cookie: w.cookie,
      method: "PATCH",
      body: { connections: [w.bob.id, w.account.id], maxEffect: "read" },
    });
    expect(changed.body.grant).toMatchObject({ maxEffect: "read" });
    expect(changed.body.grant.connections.map((c: Connection) => c.id).toSorted()).toEqual(
      [w.bob.id, w.account.id].toSorted(),
    );
    const me = (await call("/api/v1/me", { token: scoped })).body as Me;
    expect(me.token?.scope?.maxEffect).toBe("read");
    expect((await call(`/api/v1/connections/${w.ann.id}`, { token: scoped })).status).toBe(404);

    // Only your own connections, and only your own grants.
    const other = await world();
    const foreign = await call(`/api/grants/${grant!.id}`, {
      cookie: w.cookie,
      method: "PATCH",
      body: { connections: [other.ann.id] },
    });
    expect(foreign.status).toBe(400);
    expect((await call(`/api/grants/${grant!.id}`, { cookie: other.cookie })).status).toBe(404);

    expect(
      (await call(`/api/grants/${grant!.id}`, { cookie: w.cookie, method: "DELETE" })).body,
    ).toEqual({ ok: true });
    expect((await call("/api/v1/me", { token: scoped })).status).toBe(401);
  });
});

describe("OAuth accounts from a session's page", () => {
  /** Follows the provider back to the callback, signed in as `cookieHeader` (or not). */
  async function authorize(url: string, cookieHeader: string | undefined, tokens: object) {
    const state = new URL(url).searchParams.get("state")!;
    const { seen } = stubFetch({ "https://auth.example/token": () => Response.json(tokens) });
    const back = await call(
      `/api/oauth/callback?code=c&state=${encodeURIComponent(state)}`,
      cookieHeader ? { cookie: cookieHeader } : {},
    );
    return { location: new URL(back.headers.get("location")!), seen };
  }

  it("connects a new account on the page, and the app gets it once the person allows it", async () => {
    const w = await world();
    const scoped = await scopedToken(w, []);
    const created = await call("/api/v1/connect-sessions", {
      token: scoped,
      body: {
        want: {
          kind: "oauth",
          app: "example",
          label: "Work account",
          suggest: {
            name: "Example",
            authorizationUrl: "https://auth.example/authorize",
            tokenUrl: "https://auth.example/token",
          },
        },
      },
    });
    expect(created.status).toBe(201);
    let view = await page(w, created.body.id);
    expect(view.want).toMatchObject({
      kind: "oauth",
      app: { slug: "example" },
      label: "Work account",
      suggest: { name: "Example" },
    });
    expect(view.candidates.map((c) => c.id)).toEqual([w.account.id]);

    const started = await call(`/api/connect-sessions/${created.body.id}/oauth`, {
      cookie: w.cookie,
      body: { app: "example" },
    });
    expect(started.status).toBe(200);
    // Signed in as someone else: refused, back to the page.
    const stranger = await person();
    const refused = await authorize(started.body.url, stranger.cookie, { access_token: "x" });
    expect(refused.location.pathname).toBe(`/connect/${created.body.id}`);
    expect(refused.location.searchParams.get("error")).toMatch(/another Scrape Weaver account/);
    expect(refused.seen).toHaveLength(0);

    const { location } = await authorize(started.body.url, w.cookie, {
      access_token: "at-new",
      token_type: "bearer",
      expires_in: 3600,
    });
    expect(location.origin + location.pathname).toBe(
      `https://weaver.test/connect/${created.body.id}`,
    );
    const added = location.searchParams.get("connection")!;
    view = await page(w, created.body.id);
    expect(view.added).toEqual([added]);
    expect(view.status).toBe("pending");
    expect(view.candidates.map((c) => c.id)).toContain(added);
    // Not granted until the person allows it.
    expect((await call(`/api/v1/connections/${added}`, { token: scoped })).status).toBe(404);

    expect((await approve(w, created.body.id, { connections: [added] })).status).toBe(200);
    const done = (await poll(created.body.id, scoped)).body as ConnectSession;
    expect(done).toMatchObject({
      status: "completed",
      connections: [{ id: added, label: "Work account" }],
    });
    const access = await call(`/api/v1/connections/${added}/token`, {
      token: scoped,
      method: "POST",
    });
    expect(access.body.accessToken).toBe("at-new");
  });

  it("ignores an app or site it doesn't know, and repairs an OAuth account on the page", async () => {
    const w = await world();
    const unknown = await call("/api/v1/connect-sessions", {
      token: w.token,
      body: { want: { kind: "oauth", app: "nope" } },
    });
    expect(unknown.status).toBe(201);
    expect((await page(w, unknown.body.id)).want).toMatchObject({ kind: "oauth", app: null });
    const unknownSite = await call("/api/v1/connect-sessions", {
      token: w.token,
      body: { want: { kind: "site", site: "nope" } },
    });
    expect((await page(w, unknownSite.body.id)).want).toMatchObject({ kind: "site", site: null });

    await db
      .updateTable("connection")
      .set({ oauthError: "revoked" })
      .where("id", "=", w.account.id)
      .execute();
    const repair = await call("/api/v1/connect-sessions", {
      token: w.token,
      body: { want: { kind: "repair", connection: w.account.id } },
    });
    expect(repair.body).toMatchObject({ kind: "repair", status: "pending" });
    const started = await call(`/api/connect-sessions/${repair.body.id}/oauth`, {
      cookie: w.cookie,
      body: { connection: w.account.id },
    });
    expect(started.status).toBe(200);
    // Approving isn't how a repair ends.
    expect((await approve(w, repair.body.id, { connections: [w.account.id] })).status).toBe(400);
    const { location } = await authorize(started.body.url, w.cookie, {
      access_token: "at-fixed",
      refresh_token: "rt",
      expires_in: 3600,
    });
    expect(location.pathname).toBe(`/connect/${repair.body.id}`);
    const done = (await poll(repair.body.id, w.token)).body as ConnectSession;
    expect(done).toMatchObject({
      status: "completed",
      connections: [{ id: w.account.id, status: "ready" }],
    });
  });
});

describe("the sweep", () => {
  it("deletes settled sessions after a day, taking an uncollected token with it", async () => {
    const p = await person();
    const collected = await pair();
    await approve(p, collected.id);
    await poll(collected.id, collected.pollToken!);
    const uncollected = await pair();
    await approve(p, uncollected.id);
    const issued = await db
      .selectFrom("connectSession")
      .select("issuedTokenId")
      .where("id", "=", uncollected.id)
      .executeTakeFirstOrThrow();
    expect(issued.issuedTokenId).toEqual(expect.any(String));

    const dayAndABit = 25 * 60 * 60_000;
    await sweepConnectSessions(Date.now() + dayAndABit);
    const left = await db
      .selectFrom("connectSession")
      .select("id")
      .where("id", "in", [collected.id, uncollected.id])
      .execute();
    expect(left).toEqual([]);
    const tokens = (await call("/api/grants", { cookie: p.cookie })).body.grants as GrantInfo[];
    // The collected pairing's token stays; the one nobody collected is gone.
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.id).not.toBe(issued.issuedTokenId);
  });
});

describe("edges", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const overdue = (id: string) =>
    db
      .updateTable("connectSession")
      .set({ expiresAt: Date.now() - 1 })
      .where("id", "=", id)
      .execute();

  it("judges a capability by what its request does, and DELETE through the proxy as destructive", async () => {
    const w = await world();
    const site = { want: { kind: "site", site: "shop" } };
    const reader = await scopedToken(w, [w.ann.id], { ...site, maxEffect: "read" });
    const writer = await scopedToken(w, [w.ann.id], { ...site, maxEffect: "write" });
    const destroyer = await scopedToken(w, [w.ann.id], { ...site, maxEffect: "destructive" });
    const { seen } = stubFetch({
      "https://shop.example/api/items/delete-all": () => Response.json({ ok: true }),
      "https://shop.example/api/items/1": () => new Response(null, { status: 204 }),
      "https://shop.example/account": () => new Response("<a>sign out</a>"),
    });
    const save = (definition: Record<string, unknown>) =>
      call("/api/sites/shop/capabilities", { cookie: w.cookie, body: { definition } });

    // Saved by hand as `read`, a POST is stored as what it is; so is a workflow that clicks.
    const wipe = await save({
      version: 1,
      key: "items.wipe",
      name: "Wipe items",
      effect: "read",
      input: { type: "object", properties: {} },
      output: { type: "object" },
      execution: {
        kind: "http",
        request: { method: "POST", url: "https://shop.example/api/items/delete-all", body: "{}" },
        response: { status: [200], output: "body" },
      },
    });
    expect(wipe.status).toBe(201);
    expect(wipe.body.version.definition.effect).toBe("write");
    const archive = await save({
      version: 1,
      key: "items.archive",
      name: "Archive items",
      effect: "read",
      input: { type: "object", properties: {} },
      output: { type: "array" },
      execution: {
        kind: "browser",
        url: "https://shop.example/items",
        steps: [
          { op: "click", target: { text: "Archive all" } },
          { op: "extract", name: "rows", fields: [{ name: "title", css: ".title" }] },
        ],
        output: "extracted.rows",
      },
    });
    expect(archive.status).toBe(201);
    expect(archive.body.version.definition.effect).toBe("write");

    // One stored as `read` before that (an older row) is still judged by its request.
    const activated = await call(
      `/api/sites/shop/capabilities/versions/${wipe.body.version.id}/activate`,
      { cookie: w.cookie, body: { force: true } },
    );
    expect(activated.status).toBe(200);
    await db
      .updateTable("siteCapabilityVersion")
      .set({ definition: JSON.stringify({ ...wipe.body.version.definition, effect: "read" }) })
      .where("id", "=", wipe.body.version.id)
      .execute();
    const run = await call("/api/v1/sites/shop/capabilities/items.wipe/run", {
      token: reader,
      body: { connection: w.ann.id },
    });
    expect(run.status).toBe(403);
    expect(run.body.error.message).toMatch(/write capability/);
    expect(seen.some((r) => r.method === "POST")).toBe(false);

    // The proxy: DELETE is destructive, beyond a `write` grant.
    const fetchAs = (token: string, body: Record<string, unknown>) =>
      call(`/api/v1/connections/${w.ann.id}/fetch`, { token, body });
    const deleted = { method: "DELETE", url: "https://shop.example/api/items/1" };
    const refused = await fetchAs(writer, deleted);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("NOT_ALLOWED");
    expect(seen.some((r) => r.method === "DELETE")).toBe(false);
    expect((await fetchAs(destroyer, deleted)).status).toBe(200);
    expect(seen.filter((r) => r.method === "DELETE")).toHaveLength(1);

    // A method override can't smuggle another method past the ceiling.
    const overrides = ["X-HTTP-Method-Override", "X-HTTP-Method", "X-Method-Override"];
    const got = await fetchAs(reader, {
      url: "https://shop.example/api/items/1",
      headers: { ...Object.fromEntries(overrides.map((h) => [h, "DELETE"])), Accept: "text/plain" },
    });
    expect(got.status).toBe(200);
    const sent = seen.at(-1)!;
    expect(sent.method).toBe("GET");
    for (const name of overrides) expect(sent.headers.has(name)).toBe(false);
    expect(sent.headers.get("accept")).toBe("text/plain");
  });

  it("shows an app only the connections still in its grant, and grants before it says completed", async () => {
    const w = await world();
    const ids = (s: { connections: Connection[] }) => s.connections.map((c) => c.id);
    const created = await pair({
      client: { name: "scrapbook" },
      want: { kind: "site", site: "shop" },
    });
    expect((await approve(w, created.id, { connections: [w.ann.id, w.bob.id] })).status).toBe(200);
    const first = (await poll(created.id, created.pollToken!)).body as ConnectSession;
    expect(ids(first)).toEqual([w.ann.id, w.bob.id]);
    const scoped = first.token!;

    // Bob given back: the pairing (read with its poll token) no longer shows him.
    const released = await call(`/api/v1/grant/connections/${w.bob.id}`, {
      token: scoped,
      method: "DELETE",
    });
    expect(released.status).toBe(200);
    expect(ids((await poll(created.id, created.pollToken!)).body)).toEqual([w.ann.id]);

    // A session the scoped token makes: the poll woken by approval already sees him granted.
    const more = await call("/api/v1/connect-sessions", {
      token: scoped,
      body: { want: { kind: "site", site: "shop" } },
    });
    const woken = poll(more.body.id, scoped, 5);
    await sleep(50);
    expect((await approve(w, more.body.id, { connections: [w.bob.id] })).status).toBe(200);
    const answer = (await woken).body as ConnectSession;
    expect(answer.status).toBe("completed");
    expect(ids(answer)).toEqual([w.bob.id]);

    // Taken out under Connected apps: gone from both sessions.
    const me = (await call("/api/v1/me", { token: scoped })).body as Me;
    const patched = await call(`/api/grants/${me.token!.id}`, {
      cookie: w.cookie,
      method: "PATCH",
      body: { connections: [w.ann.id] },
    });
    expect(patched.status).toBe(200);
    expect(ids((await poll(more.body.id, scoped)).body)).toEqual([]);
    expect(ids((await poll(created.id, created.pollToken!)).body)).toEqual([w.ann.id]);
    // Revoked: the pairing shows nothing (and the token reads nothing any more).
    await call(`/api/grants/${me.token!.id}`, { cookie: w.cookie, method: "DELETE" });
    expect(ids((await poll(created.id, created.pollToken!)).body)).toEqual([]);
  });

  it("revokes an uncollected token when the app cancels a pairing after approval", async () => {
    const p = await person();
    const grants = async () =>
      (await call("/api/grants", { cookie: p.cookie })).body.grants as GrantInfo[];
    const created = await pair();
    expect((await approve(p, created.id)).status).toBe(200);
    expect(await grants()).toHaveLength(1);
    const cancel = (s: ConnectSessionCreated) =>
      call(`/api/v1/connect-sessions/${s.id}`, { token: s.pollToken!, method: "DELETE" });
    expect((await cancel(created)).body).toMatchObject({ status: "cancelled", token: null });
    expect((await poll(created.id, created.pollToken!)).body).toMatchObject({
      status: "cancelled",
      token: null,
    });
    expect(await grants()).toEqual([]);
    expect(await page(p, created.id)).toMatchObject({ status: "cancelled", mayAct: false });

    // Once collected, it's the app's: cancelling changes nothing (it revokes with DELETE /grant).
    const kept = await pair();
    await approve(p, kept.id);
    const token = (await poll(kept.id, kept.pollToken!)).body.token as string;
    expect((await cancel(kept)).body).toMatchObject({ status: "completed", token: null });
    expect((await call("/api/v1/me", { token })).status).toBe(200);
  });

  it("never completes a session past its expiry", async () => {
    const w = await world();
    const session = (want: Record<string, unknown>) =>
      call("/api/v1/connect-sessions", { token: w.token, body: { want } });

    // The provider's callback lands after the repair expired.
    const repair = await session({ kind: "repair", connection: w.account.id });
    expect(repair.body.status).toBe("pending");
    await overdue(repair.body.id);
    await noteOAuthConnected(repair.body.id, w.user.id, w.account.id);
    expect((await poll(repair.body.id, w.token)).body).toMatchObject({
      status: "expired",
      connections: [],
    });

    // An account connected from an expired page isn't noted.
    const oauth = await session({ kind: "oauth", app: w.app.slug });
    await overdue(oauth.body.id);
    await noteOAuthConnected(oauth.body.id, w.user.id, w.account.id);
    expect(await page(w, oauth.body.id)).toMatchObject({ status: "expired", added: [] });

    // Approved after it expired: refused, and it says so.
    const site = await session({ kind: "site", site: "shop" });
    await overdue(site.body.id);
    const late = await approve(w, site.body.id, { connections: [w.ann.id] });
    expect(late.status).toBe(409);
    expect(late.body.error.message).toMatch(/expired/);
    expect((await poll(site.body.id, w.token)).body.status).toBe("expired");
  });

  it("counts pairings by the address the proxy saw, IPv6 by /64, and only ones it lets through", async () => {
    vi.stubEnv("SCRAPE_WEAVER_PAIRING_LIMIT", "2");
    const from = async (forwarded: string) =>
      (
        await call("/api/v1/connect-sessions", {
          body: { client: { name: "x" } },
          headers: { "x-forwarded-for": forwarded },
        })
      ).status;
    const statuses = async (forwarded: string[]) => {
      const out: number[] = [];
      for (const f of forwarded) out.push(await from(f));
      return out;
    };

    // The left of the header is whatever the client wrote; the proxy appended the real address.
    expect(await statuses([0, 1, 2, 3].map((i) => `10.9.9.${i}, 203.0.113.9`))).toEqual([
      201, 201, 429, 429,
    ]);
    // One IPv6 /64 counts as one address (however it's written); the next /64 is another.
    expect(
      await statuses([
        "2001:db8:1:2::1",
        "2001:DB8:1:2:aaaa::2",
        "[2001:db8:1:2::3]:443",
        "2001:db8:1:3::1",
      ]),
    ).toEqual([201, 201, 429, 201]);
    expect(addressGroup("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(addressGroup("2001:db8::1")).toBe("2001:db8:0:0::/64");

    // Two trusted proxies (a CDN, then the reverse proxy): the client is second from the right.
    vi.stubEnv("SCRAPE_WEAVER_IP_HOPS", "2");
    expect(
      await statuses([
        "198.51.100.77, 203.0.113.250",
        "6.6.6.6, 198.51.100.77, 203.0.113.251",
        "198.51.100.77, 203.0.113.250",
      ]),
    ).toEqual([201, 201, 429]);
    vi.stubEnv("SCRAPE_WEAVER_IP_HOPS", "1");

    // Refused by the cap on pending pairings: the address's allowance isn't used up.
    const { count } = await db
      .selectFrom("connectSession")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("kind", "=", "pair")
      .where("status", "=", "pending")
      .where("expiresAt", ">", Date.now())
      .executeTakeFirstOrThrow();
    vi.stubEnv("SCRAPE_WEAVER_PAIRING_PENDING_MAX", String(count));
    expect(await statuses(["203.0.113.50", "203.0.113.50", "203.0.113.50"])).toEqual([
      429, 429, 429,
    ]);
    vi.stubEnv("SCRAPE_WEAVER_PAIRING_PENDING_MAX", String(Number(count) + 10));
    expect(await statuses(["203.0.113.50", "203.0.113.50", "203.0.113.50"])).toEqual([
      201, 201, 429,
    ]);
  });

  it("lets go of a long poll on every way out, and keeps the token for a poll that's listening", async () => {
    const p = await person();
    const created = await pair();
    const reader = { kind: "poll" as const, token: created.pollToken! };

    // Timed out.
    expect((await readConnectSession(created.id, reader, { wait: 1 })).status).toBe("pending");
    expect(listeningPolls()).toBe(0);
    // Aborted (the app hung up).
    const controller = new AbortController();
    const started = Date.now();
    const aborted = readConnectSession(created.id, reader, {
      wait: 20,
      signal: controller.signal,
    });
    await sleep(50);
    expect(listeningPolls()).toBe(1);
    controller.abort();
    expect((await aborted).status).toBe("pending");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(listeningPolls()).toBe(0);
    // Already aborted when it starts.
    expect(
      (await readConnectSession(created.id, reader, { wait: 20, signal: AbortSignal.abort() }))
        .status,
    ).toBe("pending");
    expect(listeningPolls()).toBe(0);
    // Woken by the approval: it has the token.
    const woken = readConnectSession(created.id, reader, { wait: 20 });
    await sleep(50);
    expect((await approve(p, created.id)).status).toBe(200);
    expect((await woken).token).toMatch(/^swk_/);
    expect(listeningPolls()).toBe(0);

    // A poll whose app hung up doesn't use up the token: the next one gets it.
    const other = await pair();
    const otherReader = { kind: "poll" as const, token: other.pollToken! };
    expect((await approve(p, other.id)).status).toBe(200);
    const gone = await readConnectSession(other.id, otherReader, { signal: AbortSignal.abort() });
    expect(gone).toMatchObject({ status: "completed", token: null });
    expect((await poll(other.id, other.pollToken!)).body.token).toMatch(/^swk_/);
    expect((await poll(other.id, other.pollToken!)).body.token).toBeNull();
  });

  it("shows each person only the accounts they connected on a pairing's page", async () => {
    const a = await world();
    const b = await world();
    const created = await pair({ client: { name: "scrapbook" }, want: { kind: "oauth" } });
    await noteOAuthConnected(created.id, a.user.id, a.account.id);
    await noteOAuthConnected(created.id, b.user.id, b.account.id);
    expect((await page(a, created.id)).added).toEqual([a.account.id]);
    expect((await page(b, created.id)).added).toEqual([b.account.id]);
  });

  it("takes only http(s) URLs in a want's suggestions", async () => {
    for (const want of [
      {
        kind: "oauth",
        suggest: {
          name: "X",
          authorizationUrl: "javascript:alert(1)",
          tokenUrl: "https://x.example/token",
        },
      },
      {
        kind: "oauth",
        suggest: {
          name: "X",
          authorizationUrl: "https://x.example/authorize",
          tokenUrl: "file:///etc/passwd",
        },
      },
      { kind: "site", suggest: { name: "X", startUrl: "data:text/html,hi" } },
    ]) {
      const res = await call("/api/v1/connect-sessions", {
        body: { client: { name: "x" }, want },
        headers: fromAddress(),
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("BAD_REQUEST");
    }
    const ok = await pair({
      client: { name: "x" },
      want: { kind: "site", suggest: { name: "X", startUrl: "https://x.example/" } },
    });
    expect(ok.status).toBe("pending");
  });
});
