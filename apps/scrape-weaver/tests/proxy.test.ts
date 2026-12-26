import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { loadSession, checkSiteSession, sessionFor } from "../server/sites/sessions.ts";
import {
  activateSignIn,
  apiToken,
  call,
  connectionRow,
  cookie,
  makeSite,
  makeUser,
  signIn,
  stubFetch,
} from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function signedInLogin(headers?: { name: string; value: string }[]) {
  const user = await makeUser();
  const token = await apiToken(user.id);
  const site = await makeSite(user.id, ["shop.example"]);
  await activateSignIn(site.id, undefined, headers);
  const created = await call("/api/v1/connections", {
    token,
    body: { site: site.id, label: "Ann", username: "ann" },
  });
  const row = await connectionRow(created.body.id);
  await signIn(row, [cookie("sid", "abc123"), cookie("other", "x", "elsewhere.example")]);
  return { user, token, site, id: created.body.id as string, row };
}

describe("site sessions", () => {
  it("says a login isn't signed in yet", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    await makeSite(user.id);
    const created = await call("/api/v1/connections", {
      token,
      body: { site: "shop", label: "A" },
    });
    const res = await call(`/api/v1/connections/${created.body.id}/fetch`, {
      token,
      body: { url: "https://shop.example/api/orders" },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SIGN_IN_REQUIRED");
  });

  it("binds a session to the site and fills session headers", async () => {
    const { row } = await signedInLogin([{ name: "X-Csrf", value: "{{cookie.sid}}" }]);
    const usable = await sessionFor(row);
    expect(usable.session).toMatchObject({
      domains: ["shop.example"],
      headers: { "X-Csrf": "abc123" },
      userAgent: "TestBrowser/1.0",
    });
  });

  it("checks over HTTP and records the outcome", async () => {
    const { row, token, id } = await signedInLogin();
    stubFetch({
      "https://shop.example/account": (req) =>
        new Response(
          req.headers.get("cookie")?.includes("sid=abc123") ? "<a>Sign out</a>" : "Sign in",
          {
            headers: { "set-cookie": "sid=rotated; Path=/; Secure; HttpOnly" },
          },
        ),
    });
    const ok = await checkSiteSession(row);
    expect(ok).toMatchObject({ outcome: "authenticated", mode: "http", status: "authenticated" });
    // The rotated cookie was kept.
    const after = await loadSession(id);
    expect(after?.state.storageState.cookies.find((c) => c.name === "sid")?.value).toBe("rotated");
    expect(after?.row.nextCheckAt).toBeGreaterThan(Date.now());

    stubFetch({ "https://shop.example/account": () => new Response("busy", { status: 503 }) });
    const unsure = await checkSiteSession(row);
    expect(unsure).toMatchObject({ outcome: "inconclusive", status: "authenticated" });

    stubFetch({
      "https://shop.example/account": () =>
        new Response(null, { status: 302, headers: { location: "https://login.other.example/" } }),
    });
    const res = await call(`/api/v1/connections/${id}/check`, { token, method: "POST" });
    expect(res.body).toMatchObject({
      status: "expired",
      session: { status: "expired", checkError: expect.stringContaining("login.other.example") },
    });
  });
});

describe("the proxy", () => {
  it("sends the session to the site only, and keeps rotated cookies", async () => {
    const { token, id } = await signedInLogin();
    const { seen } = stubFetch({
      "https://shop.example/api/orders": () =>
        new Response(JSON.stringify({ orders: [1] }), {
          headers: {
            "content-type": "application/json",
            "set-cookie": "sid=next; Path=/; Secure",
            "x-request-id": "r1",
          },
        }),
    });
    const res = await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: {
        method: "post",
        url: "https://shop.example/api/orders",
        headers: {
          cookie: "injected=1",
          "content-type": "application/json",
          accept: "application/json",
        },
        body: "{}",
      },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 200,
      statusText: "",
      url: "https://shop.example/api/orders",
      headers: { "content-type": "application/json", "x-request-id": "r1" },
      body: '{"orders":[1]}',
      bodyEncoding: "utf8",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    // The session's cookies for this host only; the caller's cookie header is dropped.
    expect(seen[0]!.headers.get("cookie")).toBe("sid=abc123");
    expect(seen[0]!.headers.get("user-agent")).toBe("TestBrowser/1.0");
    const after = await loadSession(id);
    expect(after?.state.storageState.cookies.find((c) => c.name === "sid")?.value).toBe("next");
  });

  it("refuses URLs outside the site and private hosts", async () => {
    const { token, id } = await signedInLogin();
    const { seen } = stubFetch({});
    for (const url of [
      "https://elsewhere.example/",
      "http://127.0.0.1/admin",
      "file:///etc/passwd",
    ]) {
      const res = await call(`/api/v1/connections/${id}/fetch`, { token, body: { url } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("OUTSIDE_DOMAINS");
    }
    expect(seen).toEqual([]);
  });

  it("doesn't follow redirects off the site", async () => {
    const { token, id } = await signedInLogin();
    const { seen } = stubFetch({
      "https://shop.example/go": () =>
        new Response(null, { status: 302, headers: { location: "https://tracker.example/x" } }),
    });
    const res = await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: { url: "https://shop.example/go" },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SIGN_IN_REQUIRED");
    expect(seen.map((s) => s.url)).toEqual(["https://shop.example/go"]);

    const manual = await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: { url: "https://shop.example/go", redirect: "manual" },
    });
    expect(manual.body).toMatchObject({
      status: 302,
      headers: { location: "https://tracker.example/x" },
    });
  });

  it("returns binary bodies as base64 and leaves a 401 to the caller", async () => {
    const { token, id } = await signedInLogin();
    stubFetch({
      "https://shop.example/logo.png": () =>
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff]), {
          headers: { "content-type": "image/png" },
        }),
      "https://shop.example/api/private": () => new Response("no", { status: 401 }),
    });
    const png = await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: { url: "https://shop.example/logo.png" },
    });
    expect(png.body).toMatchObject({
      bodyEncoding: "base64",
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff]).toString("base64"),
    });

    const denied = await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: { url: "https://shop.example/api/private" },
    });
    expect(denied.body.status).toBe(401);
    // One endpoint refusing doesn't sign the connection out.
    expect((await call(`/api/v1/connections/${id}`, { token })).body.status).toBe("ready");
  });

  it("sends a request body given as base64", async () => {
    const { token, id } = await signedInLogin();
    const { seen } = stubFetch({ "https://shop.example/upload": () => new Response("ok") });
    await call(`/api/v1/connections/${id}/fetch`, {
      token,
      body: {
        method: "PUT",
        url: "https://shop.example/upload",
        body: Buffer.from("hello").toString("base64"),
        bodyEncoding: "base64",
      },
    });
    expect(seen[0]!.body).toBe("hello");
  });
});
