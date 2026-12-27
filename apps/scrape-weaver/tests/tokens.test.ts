import { describe, expect, it } from "vite-plus/test";
import { db } from "../server/db/database.ts";
import {
  createToken,
  listTokens,
  lookupToken,
  resolveToken,
  revokeToken,
} from "../server/tokens/store.ts";
import { call, makeUser, sessionCookie } from "./helpers.ts";

describe("token store", () => {
  it("creates, resolves and revokes API tokens", async () => {
    const user = await makeUser();
    const created = await createToken(user.id, { kind: "api", name: "CI" });
    expect(created.token).toMatch(/^swk_/);
    expect(created.prefix).toBe(created.token.slice(0, 10));
    const row = await db
      .selectFrom("token")
      .selectAll()
      .where("id", "=", created.id)
      .executeTakeFirstOrThrow();
    // Only the hash is stored.
    expect(JSON.stringify(row)).not.toContain(created.token);

    const found = await resolveToken(created.token, "api");
    expect(found?.user.id).toBe(user.id);
    expect(found?.token).toEqual({ id: created.id, name: "CI", kind: "api", scope: null });
    expect((await listTokens(user.id, "api"))[0]?.lastUsedAt).toEqual(expect.any(Number));
    // A token of one kind doesn't work as the other.
    expect(await resolveToken(created.token, "bridge")).toBeNull();

    await revokeToken(user.id, created.id);
    expect(await resolveToken(created.token, "api")).toBeNull();
    await expect(revokeToken(user.id, created.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("expires tokens", async () => {
    const user = await makeUser();
    const created = await createToken(user.id, { kind: "api", name: "short", expiresInDays: 1 });
    expect(created.expiresAt).toBeGreaterThan(Date.now());
    await db
      .updateTable("token")
      .set({ expiresAt: Date.now() - 1 })
      .where("id", "=", created.id)
      .execute();
    expect(await lookupToken(created.token, "api")).toEqual({ ok: false, reason: "expired" });
  });

  it("locks tokens out when the address leaves the access list", async () => {
    const user = await makeUser("leaver@example.com");
    const { token } = await createToken(user.id, { kind: "api", name: "x" });
    const before = process.env.SCRAPE_WEAVER_ALLOWED_EMAILS;
    process.env.SCRAPE_WEAVER_ALLOWED_EMAILS = "someone-else@example.com";
    try {
      expect(await lookupToken(token, "api")).toEqual({ ok: false, reason: "not_allowed" });
    } finally {
      process.env.SCRAPE_WEAVER_ALLOWED_EMAILS = before;
    }
  });

  it("doesn't touch another user's tokens", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const created = await createToken(a.id, { kind: "bridge", name: "laptop" });
    await expect(revokeToken(b.id, created.id)).rejects.toMatchObject({ status: 404 });
    expect(await listTokens(b.id, "bridge")).toEqual([]);
  });
});

describe("/api/tokens", () => {
  it("lists, creates and revokes with a signed-in session", async () => {
    const user = await makeUser("tokens-route@example.com");
    const cookie = await sessionCookie(user.email);
    const made = await call("/api/tokens", { cookie, body: { kind: "bridge", name: "Laptop" } });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ ok: true, kind: "bridge", name: "Laptop" });
    expect(made.body.token).toMatch(/^swb_/);

    const list = await call("/api/tokens?kind=bridge", { cookie });
    expect(list.body.tokens).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(made.body.token);

    const bad = await call("/api/tokens", { cookie, body: { kind: "nope", name: "" } });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
    expect(bad.body.error.issues.map((i: { path: string }) => i.path)).toEqual(["kind", "name"]);

    const gone = await call(`/api/tokens/${made.body.id}`, { cookie, method: "DELETE" });
    expect(gone.body).toEqual({ ok: true });
    expect((await call("/api/tokens?kind=bridge", { cookie })).body.tokens).toEqual([]);
  });

  it("needs a session (API tokens don't work on the internal API)", async () => {
    const user = await makeUser();
    const { token } = await createToken(user.id, { kind: "api", name: "x" });
    const res = await call("/api/tokens", { token });
    expect(res.status).toBe(401);
  });
});
