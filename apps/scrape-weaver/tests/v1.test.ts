import { describe, expect, it } from "vite-plus/test";
import { db } from "../server/db/database.ts";
import { createToken, revokeToken } from "../server/tokens/store.ts";
import { apiToken, call, makeSite, makeUser, sessionCookie } from "./helpers.ts";

describe("v1 auth", () => {
  it("answers who a token acts for", async () => {
    const user = await makeUser();
    const created = await createToken(user.id, { kind: "api", name: "Scrapbook" });
    const res = await call("/api/v1/me", { token: created.token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user: { id: user.id, name: user.name, email: user.email },
      token: { id: created.id, name: "Scrapbook", scope: null },
    });
  });

  it("accepts a signed-in session cookie", async () => {
    const user = await makeUser("cookie-v1@example.com");
    const res = await call("/api/v1/me", { cookie: await sessionCookie(user.email) });
    expect(res.body).toMatchObject({ user: { id: user.id }, token: null });
  });

  it("refuses missing, malformed, unknown, revoked and bridge tokens", async () => {
    const user = await makeUser();
    const created = await createToken(user.id, { kind: "api", name: "x" });
    const bridge = await createToken(user.id, { kind: "bridge", name: "laptop" });
    await revokeToken(user.id, created.id);
    for (const token of [null, created.token, bridge.token, "swk_nope"]) {
      const res = await call("/api/v1/me", { token });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
    const res = await call("/api/v1/me", { token: null, cookie: "" });
    expect(res.body).toEqual({
      error: { code: "UNAUTHENTICATED", message: expect.stringContaining("Bearer") },
    });
  });

  it("refuses users who left the access list: tokens 401 (they won't work again), cookies 403", async () => {
    const user = await makeUser("gone@example.com");
    const token = await apiToken(user.id);
    const cookie = await sessionCookie(user.email);
    const before = process.env.SCRAPE_WEAVER_ALLOWED_EMAILS;
    process.env.SCRAPE_WEAVER_ALLOWED_EMAILS = "other@example.com";
    try {
      const res = await call("/api/v1/me", { token });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
      // Connect sessions authenticate on their own, the same way.
      const created = await call("/api/v1/connect-sessions", {
        token,
        body: { want: { kind: "site" } },
      });
      expect(created.status).toBe(401);
      expect(created.body.error.code).toBe("UNAUTHENTICATED");
      const read = await call("/api/v1/connect-sessions/whatever", { token });
      expect(read.status).toBe(401);
      const browser = await call("/api/v1/me", { cookie });
      expect(browser.status).toBe(403);
      expect(browser.body.error.code).toBe("NOT_ALLOWED");
    } finally {
      process.env.SCRAPE_WEAVER_ALLOWED_EMAILS = before;
    }
  });

  it("answers unknown paths with a v1 404", async () => {
    const user = await makeUser();
    const res = await call("/api/v1/nope", { token: await apiToken(user.id) });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: "NOT_FOUND", message: "No such endpoint" } });
  });
});

describe("v1 connections", () => {
  it("creates, lists, updates and deletes site logins without ever returning secrets", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    const site = await makeSite(user.id);
    const created = await call("/api/v1/connections", {
      token,
      body: {
        site: "shop",
        label: "Ann",
        username: "ann@example.com",
        password: "pa55word!",
        totpSecret: "otpauth://totp/Shop:ann?secret=JBSWY3DPEHPK3PXPJBSW&issuer=Shop",
      },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      kind: "site",
      label: "Ann",
      site: { id: site.id, slug: "shop", name: "Shop" },
      app: null,
      status: "signed_out",
      hint: "ann@example.com · password saved · TOTP",
      domains: ["shop.example"],
      session: null,
      url: `https://weaver.test/app/connections/${created.body.id}`,
    });
    const text = JSON.stringify(created.body);
    expect(text).not.toContain("pa55word");
    expect(text).not.toContain("JBSWY3DP");
    const row = await db
      .selectFrom("connection")
      .select("credentials")
      .where("id", "=", created.body.id)
      .executeTakeFirstOrThrow();
    expect(row.credentials).not.toContain("pa55word");

    const list = await call("/api/v1/connections?site=shop", { token });
    expect(list.body.connections.map((c: { id: string }) => c.id)).toEqual([created.body.id]);
    expect((await call("/api/v1/connections?kind=oauth", { token })).body.connections).toEqual([]);

    const updated = await call(`/api/v1/connections/${created.body.id}`, {
      token,
      method: "PATCH",
      body: { label: "Ann (work)", password: "", totpSecret: "" },
    });
    expect(updated.body).toMatchObject({
      label: "Ann (work)",
      hint: "ann@example.com · signs in by hand",
    });

    const badTotp = await call(`/api/v1/connections/${created.body.id}`, {
      token,
      method: "PATCH",
      body: { totpSecret: "short" },
    });
    expect(badTotp.status).toBe(400);
    expect(badTotp.body.error.issues).toEqual([{ path: "totpSecret", message: "Invalid secret" }]);

    const deleted = await call(`/api/v1/connections/${created.body.id}`, {
      token,
      method: "DELETE",
    });
    expect(deleted.body).toEqual({ ok: true });
    expect((await call(`/api/v1/connections/${created.body.id}`, { token })).status).toBe(404);
  });

  it("keeps users apart", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await makeSite(a.id);
    const created = await call("/api/v1/connections", {
      token: await apiToken(a.id),
      body: { site: "shop", label: "A" },
    });
    const tokenB = await apiToken(b.id);
    expect((await call(`/api/v1/connections/${created.body.id}`, { token: tokenB })).status).toBe(
      404,
    );
    expect(
      (await call("/api/v1/connections", { token: tokenB, body: { site: "shop", label: "B" } }))
        .body.error.code,
    ).toBe("NOT_FOUND");
    expect((await call("/api/v1/connections", { token: tokenB })).body.connections).toEqual([]);
  });

  it("validates bodies", async () => {
    const user = await makeUser();
    const res = await call("/api/v1/connections", {
      token: await apiToken(user.id),
      body: { label: 5 },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "BAD_REQUEST", issues: expect.any(Array) });
    expect(res.body.error.issues.map((i: { path: string }) => i.path)).toEqual(["site", "label"]);
  });

  it("only gives out access tokens for OAuth accounts", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    await makeSite(user.id);
    const created = await call("/api/v1/connections", {
      token,
      body: { site: "shop", label: "A" },
    });
    const res = await call(`/api/v1/connections/${created.body.id}/token`, {
      token,
      method: "POST",
    });
    expect(res.status).toBe(400);
  });
});

describe("OAuth apps", () => {
  it("never returns the client secret, and are only written in Scrape Weaver itself", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    const cookie = await sessionCookie(user.email);
    const created = await call("/api/oauth-apps", {
      cookie,
      body: {
        name: "GitHub",
        clientId: "client-1",
        clientSecret: "very-secret-value",
        authorizationUrl: "https://github.com/login/oauth/authorize",
        tokenUrl: "https://github.com/login/oauth/access_token",
        scopes: ["repo", "repo", "read:user"],
        apiDomains: ["API.github.com"],
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.app).toMatchObject({
      slug: "github",
      hasClientSecret: true,
      scopes: ["repo", "read:user"],
      apiDomains: ["api.github.com"],
      authParams: {},
      redirectUri: "https://weaver.test/api/oauth/callback",
      connectionCount: 0,
    });
    expect(JSON.stringify(created.body)).not.toContain("very-secret-value");

    const patched = await call("/api/oauth-apps/github", {
      cookie,
      method: "PATCH",
      body: { clientSecret: null, authParams: { prompt: "consent" } },
    });
    expect(patched.body.app).toMatchObject({
      hasClientSecret: false,
      authParams: { prompt: "consent" },
    });

    const reserved = await call("/api/oauth-apps/github", {
      cookie,
      method: "PATCH",
      body: { authParams: { redirect_uri: "https://evil.example" } },
    });
    expect(reserved.status).toBe(400);

    const insecure = await call("/api/oauth-apps", {
      cookie,
      body: {
        name: "Local",
        clientId: "x",
        authorizationUrl: "http://127.0.0.1/authorize",
        tokenUrl: "https://ok.example/token",
      },
    });
    expect(insecure.status).toBe(400);

    // Personal tokens read them; nothing writes them over v1.
    const listed = await call("/api/v1/oauth-apps", { token });
    expect(listed.body.apps).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain("very-secret-value");
    expect((await call("/api/v1/oauth-apps/github", { token })).body.slug).toBe("github");
    expect(
      (await call("/api/v1/oauth-apps/github", { token, method: "PATCH", body: { name: "x" } }))
        .status,
    ).toBe(404);
    expect((await call("/api/oauth-apps/github", { cookie, method: "DELETE" })).body).toEqual({
      ok: true,
    });
  });
});
