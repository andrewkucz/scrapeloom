import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { db } from "../server/db/database.ts";
import { oauthRefresher } from "../server/oauth/scheduler.ts";
import { apiToken, call, makeUser, stubFetch } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SCRAPE_WEAVER_RETURN_ORIGINS;
});

const TOKEN_URL = "https://auth.example/token";

async function setup() {
  const user = await makeUser();
  const token = await apiToken(user.id);
  const app = await call("/api/v1/oauth-apps", {
    token,
    body: {
      name: "Example",
      clientId: "client-1",
      clientSecret: "s3cret",
      authorizationUrl: "https://auth.example/authorize",
      tokenUrl: TOKEN_URL,
      scopes: ["read", "write"],
      authParams: { access_type: "offline" },
      apiDomains: ["api.example"],
    },
  });
  return { user, token, app: app.body };
}

/** Starts a connect flow and follows the callback with a stubbed token endpoint. */
async function connect(token: string, tokens: Record<string, unknown>) {
  process.env.SCRAPE_WEAVER_RETURN_ORIGINS = "https://scrapbook.test";
  const started = await call("/api/v1/oauth-apps/example/connect", {
    token,
    body: { label: "Work", returnTo: "https://scrapbook.test/done?x=1", state: "abc" },
  });
  expect(started.status).toBe(200);
  const url = new URL(started.body.url);
  const { seen } = stubFetch({
    [TOKEN_URL]: () =>
      new Response(JSON.stringify(tokens), { headers: { "content-type": "application/json" } }),
  });
  const back = await call(
    `/api/oauth/callback?code=the-code&state=${encodeURIComponent(url.searchParams.get("state")!)}`,
  );
  return { started, url, back, seen };
}

describe("connecting OAuth accounts", () => {
  it("runs authorization code + PKCE and stores the account", async () => {
    const { token } = await setup();
    const { started, url, back, seen } = await connect(token, {
      access_token: "at-1",
      refresh_token: "rt-1",
      token_type: "bearer",
      expires_in: 3600,
      scope: "read write",
    });
    expect(started.body.expiresAt).toEqual(expect.any(String));
    expect(url.origin + url.pathname).toBe("https://auth.example/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "client-1",
      redirect_uri: "https://weaver.test/api/oauth/callback",
      scope: "read write",
      code_challenge_method: "S256",
      access_type: "offline",
    });
    // The state is sealed: nothing about the flow can be read from it.
    expect(url.searchParams.get("state")).toMatch(/^v1\./);

    expect(back.status).toBe(302);
    expect(back.headers.get("referrer-policy")).toBe("no-referrer");
    const location = new URL(back.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://scrapbook.test/done");
    expect(location.searchParams.get("x")).toBe("1");
    expect(location.searchParams.get("state")).toBe("abc");
    const id = location.searchParams.get("connection")!;

    // The code went to the token endpoint with the PKCE verifier and the client's credentials.
    const body = new URLSearchParams(seen[0]!.body!);
    expect(body.get("code")).toBe("the-code");
    expect(body.get("code_verifier")).toMatch(/^[\w-]{43,}$/);
    expect(seen[0]!.headers.get("authorization")).toBe(
      `Basic ${Buffer.from("client-1:s3cret").toString("base64")}`,
    );

    const connection = await call(`/api/v1/connections/${id}`, { token });
    expect(connection.body).toMatchObject({
      kind: "oauth",
      label: "Work",
      app: { slug: "example" },
      status: "ready",
      scopes: ["read", "write"],
      hint: "OAuth (read write)",
      domains: ["api.example"],
    });
    expect(JSON.stringify(connection.body)).not.toContain("at-1");
    expect(JSON.stringify(connection.body)).not.toContain("rt-1");

    const access = await call(`/api/v1/connections/${id}/token`, { token, method: "POST" });
    expect(access.body).toMatchObject({
      accessToken: "at-1",
      tokenType: "bearer",
      scopes: ["read", "write"],
    });
    expect(access.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses returnTo origins that aren't allowed", async () => {
    const { token } = await setup();
    const res = await call("/api/v1/oauth-apps/example/connect", {
      token,
      body: { label: "x", returnTo: "https://evil.example/" },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("SCRAPE_WEAVER_RETURN_ORIGINS");
    // Paths on Scrape Weaver itself are fine.
    const own = await call("/api/v1/oauth-apps/example/connect", {
      token,
      body: { label: "x", returnTo: "/app/connections" },
    });
    expect(own.status).toBe(200);
  });

  it("sends the browser back with an error when the provider refuses", async () => {
    const { token } = await setup();
    process.env.SCRAPE_WEAVER_RETURN_ORIGINS = "https://scrapbook.test";
    const started = await call("/api/v1/oauth-apps/example/connect", {
      token,
      body: { label: "x", returnTo: "https://scrapbook.test/done", state: "s1" },
    });
    const state = new URL(started.body.url).searchParams.get("state")!;
    const back = await call(
      `/api/oauth/callback?error=access_denied&error_description=Nope&state=${encodeURIComponent(state)}`,
    );
    const location = new URL(back.headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("Nope");
    expect(location.searchParams.get("state")).toBe("s1");

    const forged = await call("/api/oauth/callback?code=x&state=v1.forged.state.value");
    expect(new URL(forged.headers.get("location")!).pathname).toBe("/app/connections");
  });

  it("refreshes expiring tokens, and marks refusals needs_reauth", async () => {
    const { token } = await setup();
    const { back } = await connect(token, {
      access_token: "at-1",
      refresh_token: "rt-1",
      token_type: "bearer",
      expires_in: 30,
    });
    const id = new URL(back.headers.get("location")!).searchParams.get("connection")!;

    const { seen } = stubFetch({
      [TOKEN_URL]: () =>
        new Response(
          JSON.stringify({ access_token: "at-2", token_type: "bearer", expires_in: 3600 }),
          { headers: { "content-type": "application/json" } },
        ),
    });
    // Expiring within a minute: refreshed before it's handed out.
    const access = await call(`/api/v1/connections/${id}/token`, { token, method: "POST" });
    expect(access.body.accessToken).toBe("at-2");
    const body = new URLSearchParams(seen[0]!.body!);
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("rt-1");

    // The scheduler refreshes what expires soon; a refused refresh needs a new connect.
    await db
      .updateTable("connection")
      .set({ expiresAt: Date.now() + 60_000 })
      .where("id", "=", id)
      .execute();
    stubFetch({
      [TOKEN_URL]: () =>
        new Response(JSON.stringify({ error: "invalid_grant", error_description: "revoked" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(await oauthRefresher.tick()).toEqual({ refreshed: 0, failed: 1 });
    const after = await call(`/api/v1/connections/${id}`, { token });
    expect(after.body).toMatchObject({
      status: "needs_reauth",
      statusDetail: expect.stringContaining("revoked"),
    });
    const refused = await call(`/api/v1/connections/${id}/token`, { token, method: "POST" });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("UPSTREAM_FAILED");

    // Connecting again replaces the tokens of the same connection and clears the error.
    const again = await call("/api/v1/oauth-apps/example/connect", {
      token,
      body: { connection: id },
    });
    expect(again.status).toBe(200);
    stubFetch({
      [TOKEN_URL]: () =>
        new Response(
          JSON.stringify({ access_token: "at-3", refresh_token: "rt-3", expires_in: 3600 }),
          { headers: { "content-type": "application/json" } },
        ),
    });
    const state = new URL(again.body.url).searchParams.get("state")!;
    const back2 = await call(`/api/oauth/callback?code=c2&state=${encodeURIComponent(state)}`);
    expect(new URL(back2.headers.get("location")!).searchParams.get("connection")).toBe(id);
    const fixed = await call(`/api/v1/connections/${id}`, { token });
    expect(fixed.body).toMatchObject({ status: "ready", label: "Work" });
    const fresh = await call(`/api/v1/connections/${id}/token`, { token, method: "POST" });
    expect(fresh.body.accessToken).toBe("at-3");
    const list = await call("/api/v1/connections?kind=oauth", { token });
    expect(list.body.connections).toHaveLength(1);
  });

  it("makes accounts connect again when the token URL or client ID changes", async () => {
    const { token } = await setup();
    const { back } = await connect(token, {
      access_token: "at-1",
      refresh_token: "rt-1",
      expires_in: 30,
    });
    const id = new URL(back.headers.get("location")!).searchParams.get("connection")!;

    // Unchanged values (a form that sends everything) change nothing.
    const same = await call("/api/v1/oauth-apps/example", {
      token,
      method: "PATCH",
      body: { tokenUrl: TOKEN_URL, clientId: "client-1", name: "Example 2" },
    });
    expect(same.body).toMatchObject({ hasClientSecret: true, name: "Example 2" });
    expect((await call(`/api/v1/connections/${id}`, { token })).body.status).toBe("ready");

    // A new token URL: the secret is dropped and the account must connect again, so neither
    // the refresh token nor the secret ever reaches the new endpoint.
    const moved = await call("/api/v1/oauth-apps/example", {
      token,
      method: "PATCH",
      body: { tokenUrl: "https://elsewhere.example/token" },
    });
    expect(moved.status).toBe(200);
    expect(moved.body.hasClientSecret).toBe(false);
    const after = await call(`/api/v1/connections/${id}`, { token });
    expect(after.body).toMatchObject({
      status: "needs_reauth",
      statusDetail: expect.stringContaining("token URL"),
    });
    const { seen } = stubFetch({ "https://elsewhere.example/*": () => Response.json({}) });
    const refused = await call(`/api/v1/connections/${id}/token`, { token, method: "POST" });
    expect(refused.status).toBe(409);
    expect(seen).toHaveLength(0);

    // With a new secret in the same request, the new secret is kept.
    const withSecret = await call("/api/v1/oauth-apps/example", {
      token,
      method: "PATCH",
      body: { clientId: "client-2", clientSecret: "new-secret" },
    });
    expect(withSecret.body.hasClientSecret).toBe(true);

    // Even if the endpoint changed some other way, a refresh only goes where the token came from.
    await db.updateTable("connection").set({ oauthError: null }).where("id", "=", id).execute();
    const stray = stubFetch({ "https://elsewhere.example/*": () => Response.json({}) });
    const again = await call(`/api/v1/connections/${id}/token`, { token, method: "POST" });
    expect(again.status).toBe(409);
    expect(stray.seen).toHaveLength(0);
  });

  it("sends refusals back to returnTo with the caller's state, and normalizes slugs", async () => {
    const { token } = await setup();
    process.env.SCRAPE_WEAVER_RETURN_ORIGINS = "https://scrapbook.test";
    const started = await call("/api/v1/oauth-apps/example/connect", {
      token,
      body: { label: "Work", returnTo: "https://scrapbook.test/back", state: "s-1" },
    });
    const state = new URL(started.body.url).searchParams.get("state")!;
    const back = await call(
      `/api/oauth/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    );
    const location = new URL(back.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://scrapbook.test/back");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe("s-1");
    expect(location.searchParams.get("connection")).toBeNull();

    const app = await call("/api/v1/oauth-apps", {
      token,
      body: {
        name: "From scrapbook",
        slug: "scrapbook-google--Ab_1",
        clientId: "c",
        authorizationUrl: "https://auth.example/authorize",
        tokenUrl: TOKEN_URL,
      },
    });
    expect(app.status).toBe(201);
    expect(app.body).toMatchObject({
      slug: "scrapbook-google-ab-1",
      redirectUri: "https://weaver.test/api/oauth/callback",
    });
    expect((await call("/api/v1/oauth-apps/scrapbook-google-ab-1", { token })).status).toBe(200);
  });

  it("only connects again into an account of the same app", async () => {
    const { token } = await setup();
    const other = await call("/api/v1/oauth-apps", {
      token,
      body: {
        name: "Other",
        clientId: "client-2",
        authorizationUrl: "https://auth.example/authorize",
        tokenUrl: TOKEN_URL,
      },
    });
    const { back } = await connect(token, { access_token: "at-1", expires_in: 3600 });
    const id = new URL(back.headers.get("location")!).searchParams.get("connection")!;
    const wrong = await call(`/api/v1/oauth-apps/${other.body.id}/connect`, {
      token,
      body: { connection: id },
    });
    expect(wrong.status).toBe(400);
    const missing = await call("/api/v1/oauth-apps/example/connect", {
      token,
      body: { connection: "nope" },
    });
    expect(missing.status).toBe(404);
  });

  it("proxies with the bearer token to the API domains only", async () => {
    const { token } = await setup();
    const { back } = await connect(token, {
      access_token: "at-1",
      refresh_token: "rt-1",
      token_type: "bearer",
      expires_in: 3600,
    });
    const id = new URL(back.headers.get("location")!).searchParams.get("connection")!;
    const { seen } = stubFetch({
      "https://api.example/me": () =>
        new Response(null, { status: 302, headers: { location: "https://cdn.example/me.json" } }),
    });
    const res = await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: { url: "https://api.example/me", headers: { authorization: "Bearer injected" } },
    });
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer at-1");
    // The redirect off the API domains is handed back, not followed with the token.
    expect(res.body).toMatchObject({ status: 302 });
    expect(seen).toHaveLength(1);

    const outside = await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: { url: "https://cdn.example/me.json" },
    });
    expect(outside.body.error.code).toBe("OUTSIDE_DOMAINS");
  });
});
