import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { create } from "../server/scrapers/store.ts";
import { loadSession } from "../server/sites/sessions.ts";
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

const definition = JSON.stringify({
  name: "orders",
  source: { type: "json", url: "https://shop.example/api/orders" },
  extract: { jsonata: "orders" },
  example: [1],
});

describe("POST /api/v1/scrapers/:id/run", () => {
  it("runs a saved scraper, as a site login when asked", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    const scraper = { id: await create(user.id, { text: definition, format: "json" }) };
    const site = await makeSite(user.id);
    await activateSignIn(site.id);
    const created = await call("/api/v1/connections", {
      token,
      body: { site: "shop", label: "A" },
    });
    await signIn(await connectionRow(created.body.id), [cookie("sid", "s1")]);

    const { seen } = stubFetch({
      "https://shop.example/api/orders": (req) =>
        new Response(
          JSON.stringify({ orders: req.headers.get("cookie") === "sid=s1" ? [1, 2] : [] }),
          {
            headers: { "content-type": "application/json", "set-cookie": "sid=s2; Path=/; Secure" },
          },
        ),
    });

    const plain = await call(`/api/v1/scrapers/${scraper.id}/run`, { token, body: {} });
    expect(plain.status).toBe(200);
    expect(seen[0]!.headers.get("cookie")).toBeNull();

    const res = await call(`/api/v1/scrapers/orders/run`, {
      token,
      body: { connection: created.body.id },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      data: [1, 2],
      requests: [{ method: "GET", url: "https://shop.example/api/orders", status: 200 }],
      durationMs: expect.any(Number),
    });
    expect(seen.at(-1)!.headers.get("cookie")).toBe("sid=s1");
    const after = await loadSession(created.body.id);
    expect(after?.state.storageState.cookies[0]?.value).toBe("s2");
  });

  it("fails fast when the connection isn't signed in, and keeps others' scrapers away from it", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const scraper = {
      id: await create(owner.id, { text: definition, format: "json", visibility: "public" }),
    };
    const token = await apiToken(other.id);
    await makeSite(other.id);
    const created = await call("/api/v1/connections", {
      token,
      body: { site: "shop", label: "A" },
    });

    const shared = await call(`/api/v1/scrapers/${scraper.id}/run`, {
      token,
      body: { connection: created.body.id },
    });
    expect(shared.status).toBe(409);
    expect(shared.body.error.message).toContain("fork");

    const mine = { id: await create(other.id, { text: definition, format: "json" }) };
    const notSignedIn = await call(`/api/v1/scrapers/${mine.id}/run`, {
      token,
      body: { connection: created.body.id },
    });
    expect(notSignedIn.body.error.code).toBe("SIGN_IN_REQUIRED");

    expect((await call(`/api/v1/scrapers/nope/run`, { token, body: {} })).status).toBe(404);
  });

  it("reports scraper failures in the v1 error shape", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    const scraper = { id: await create(user.id, { text: definition, format: "json" }) };
    stubFetch({ "https://shop.example/api/orders": () => new Response("down", { status: 503 }) });
    const res = await call(`/api/v1/scrapers/${scraper.id}/run`, { token, body: {} });
    expect(res.status).toBe(502);
    expect(res.body.error).toMatchObject({ code: "UPSTREAM_FAILED", reason: "HTTP_ERROR" });
  });
});
