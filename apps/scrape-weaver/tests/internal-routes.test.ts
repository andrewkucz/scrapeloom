import { describe, expect, it } from "vite-plus/test";
import { call, makeSite, makeUser, sessionCookie } from "./helpers.ts";

describe("internal API (signed in)", () => {
  it("manages connections and OAuth apps in the {ok} envelope", async () => {
    const user = await makeUser("internal@example.com");
    const cookie = await sessionCookie(user.email);
    await makeSite(user.id);

    const created = await call("/api/connections", {
      cookie,
      body: { site: "shop", label: "Ann", username: "ann", password: "pw-123" },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      ok: true,
      connection: { label: "Ann", status: "signed_out" },
    });
    expect(JSON.stringify(created.body)).not.toContain("pw-123");
    const id = created.body.connection.id;

    expect((await call("/api/connections", { cookie })).body).toMatchObject({
      ok: true,
      connections: [{ id }],
    });
    const missing = await call("/api/connections/nope", { cookie });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

    const out = await call(`/api/connections/${id}/sign-out`, { cookie, method: "POST" });
    expect(out.body).toMatchObject({ ok: true, connection: { status: "signed_out" } });

    const check = await call(`/api/connections/${id}/check`, { cookie, method: "POST" });
    expect(check.status).toBe(409);
    expect(check.body.error.code).toBe("SIGN_IN_REQUIRED");

    const app = await call("/api/oauth-apps", {
      cookie,
      body: {
        name: "Example",
        clientId: "c",
        authorizationUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
      },
    });
    expect(app.body).toMatchObject({ ok: true, app: { slug: "example", hasClientSecret: false } });
    const started = await call("/api/oauth-apps/example/connect", {
      cookie,
      body: { label: "Me" },
    });
    expect(started.body).toMatchObject({ ok: true, url: expect.stringContaining("auth.example") });

    const bridge = await call("/api/bridge", { cookie });
    expect(bridge.body).toMatchObject({ ok: true, connected: false });
    const tryIt = await call("/api/bridge/try", { cookie, body: { url: "https://example.com/" } });
    expect(tryIt.status).toBe(409);
    expect(tryIt.body.error.code).toBe("NO_BRIDGE");
  });
});
