/** The client against a fake server: auth, paths, errors, and the proxy as a fetch. */
import { describe, expect, it } from "vite-plus/test";

import { WeaverError, connectionFetch, createWeaverClient } from "../src/index.ts";

function fakeServer(handler: (req: Request) => Response | Promise<Response>) {
  const seen: Request[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const req = new Request(url, init);
    seen.push(req.clone());
    return handler(req);
  };
  return { fetch, seen };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("createWeaverClient", () => {
  it("sends the token to /api/v1 and unwraps lists", async () => {
    const server = fakeServer(() => json({ sites: [{ id: "s1", slug: "shop" }] }));
    const weaver = createWeaverClient({
      url: "https://weaver.test/",
      token: "swk_abc",
      fetch: server.fetch,
    });
    expect(await weaver.sites.list()).toEqual([{ id: "s1", slug: "shop" }]);
    expect(server.seen[0]!.url).toBe("https://weaver.test/api/v1/sites");
    expect(server.seen[0]!.headers.get("authorization")).toBe("Bearer swk_abc");
  });

  it("encodes path segments and query filters", async () => {
    const server = fakeServer(() => json({ connections: [] }));
    const weaver = createWeaverClient({
      url: "https://weaver.test",
      token: "t",
      fetch: server.fetch,
    });
    await weaver.connections.list({ site: "my shop" });
    await weaver.capabilities
      .run("shop", "orders.list", { connection: "c1", input: { n: 1 } })
      .catch(() => {});
    expect(server.seen[0]!.url).toBe("https://weaver.test/api/v1/connections?site=my+shop");
    expect(server.seen[1]!.url).toBe(
      "https://weaver.test/api/v1/sites/shop/capabilities/orders.list/run",
    );
    expect(await server.seen[1]!.json()).toEqual({ connection: "c1", input: { n: 1 } });
  });

  it("lists scrapers by page, or all of them", async () => {
    const server = fakeServer((req) =>
      new URL(req.url).searchParams.get("cursor") === "c2"
        ? json({ scrapers: [{ id: "b" }], nextCursor: null })
        : json({ scrapers: [{ id: "a" }], nextCursor: "c2" }),
    );
    const weaver = createWeaverClient({
      url: "https://weaver.test",
      token: "t",
      fetch: server.fetch,
    });
    const page = await weaver.scrapers.list({ limit: 1 });
    expect(page).toEqual({ scrapers: [{ id: "a" }], nextCursor: "c2" });
    const ids: string[] = [];
    for await (const scraper of weaver.scrapers.listAll({ scope: "public" })) ids.push(scraper.id);
    expect(ids).toEqual(["a", "b"]);
    expect(server.seen.map((req) => new URL(req.url).search)).toEqual([
      "?limit=1",
      "?scope=public&limit=100",
      "?scope=public&cursor=c2&limit=100",
    ]);
  });

  it("throws WeaverError with the API's code", async () => {
    const server = fakeServer(() =>
      json(
        {
          error: {
            code: "CAPABILITY_FAILED",
            message: "The site answered 503",
            reason: "status",
            retryable: true,
            status: 503,
          },
        },
        422,
      ),
    );
    const weaver = createWeaverClient({
      url: "https://weaver.test",
      token: "t",
      fetch: server.fetch,
    });
    const error = await weaver.capabilities
      .run("shop", "x", { connection: "c" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WeaverError);
    expect(error).toMatchObject({
      status: 422,
      code: "CAPABILITY_FAILED",
      reason: "status",
      retryable: true,
      upstreamStatus: 503,
    });
    const down = createWeaverClient({
      url: "https://weaver.test",
      token: "t",
      fetch: async () => new Response("<html>Bad gateway</html>", { status: 502 }),
    });
    await expect(down.me()).rejects.toMatchObject({ code: "INTERNAL", retryable: true });
  });
});

describe("connectionFetch", () => {
  it("proxies requests and rebuilds the response", async () => {
    const server = fakeServer(async (req) => {
      const body = (await req.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        method: "POST",
        url: "https://shop.example.com/api",
        headers: { "content-type": "application/json" },
        body: '{"a":1}',
        redirect: "follow",
      });
      return json({
        status: 201,
        statusText: "Created",
        url: "https://shop.example.com/api/1",
        headers: { "content-type": "application/json" },
        body: '{"id":1}',
        bodyEncoding: "utf8",
      });
    });
    const weaver = createWeaverClient({
      url: "https://weaver.test",
      token: "t",
      fetch: server.fetch,
    });
    const fetch = connectionFetch(weaver, "c1");
    const res = await fetch("https://shop.example.com/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(server.seen[0]!.url).toBe("https://weaver.test/api/v1/connections/c1/fetch");
    expect(res.status).toBe(201);
    expect(res.url).toBe("https://shop.example.com/api/1");
    expect(await res.json()).toEqual({ id: 1 });
  });

  it("sends and receives binary bodies as base64", async () => {
    const server = fakeServer(async (req) => {
      const body = (await req.json()) as { body: string; bodyEncoding: string };
      expect(body.bodyEncoding).toBe("base64");
      return json({
        status: 200,
        statusText: "OK",
        url: "https://shop.example.com/img",
        headers: { "content-type": "image/png" },
        body: body.body,
        bodyEncoding: "base64",
      });
    });
    const weaver = createWeaverClient({
      url: "https://weaver.test",
      token: "t",
      fetch: server.fetch,
    });
    const res = await connectionFetch(weaver, "c1")("https://shop.example.com/img", {
      method: "PUT",
      body: new Uint8Array([0, 255, 7]),
    });
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0, 255, 7]);
  });

  it("pairs without a token, then polls with the poll token", async () => {
    const session = {
      id: "cs1",
      kind: "pair",
      status: "pending",
      url: "https://weaver.test/connect/cs1",
      code: "ABCD-1234",
      waitingFor: null,
      error: null,
      connections: [],
      token: null,
      user: null,
      expiresAt: "2026-01-01T00:10:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const server = fakeServer((req) =>
      req.method === "POST"
        ? json({ ...session, pollToken: "swp_poll" }, 201)
        : json({ ...session, status: "completed", token: "swk_scoped" }),
    );
    const weaver = createWeaverClient({ url: "https://weaver.test", fetch: server.fetch });
    const created = await weaver.connectSessions.create({ client: { name: "scrapbook" } });
    expect(created.pollToken).toBe("swp_poll");
    expect(server.seen[0]!.headers.get("authorization")).toBeNull();
    expect(await server.seen[0]!.json()).toEqual({ client: { name: "scrapbook" } });

    const done = await weaver.connectSessions.get("cs1", { wait: 20, pollToken: "swp_poll" });
    expect(done.token).toBe("swk_scoped");
    expect(server.seen[1]!.url).toBe("https://weaver.test/api/v1/connect-sessions/cs1?wait=20");
    expect(server.seen[1]!.headers.get("authorization")).toBe("Bearer swp_poll");

    const scoped = createWeaverClient({
      url: "https://weaver.test",
      token: "swk_scoped",
      fetch: server.fetch,
    });
    await scoped.grant.release("c 1");
    expect(server.seen[2]!.url).toBe("https://weaver.test/api/v1/grant/connections/c%201");
    expect(server.seen[2]!.headers.get("authorization")).toBe("Bearer swk_scoped");
  });
});
