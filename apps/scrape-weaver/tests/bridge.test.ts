import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BRIDGE_PATH, BRIDGE_PROTOCOL } from "@scrapeloom/sites";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import WebSocket from "ws";
import {
  type BridgeIdentity,
  BridgeRegistry,
  CLOSE_PROTOCOL,
  CLOSE_REPLACED,
  CLOSE_REVOKED,
  bridges,
} from "../server/bridge/registry.ts";
import { attachBridgeSocket, messageText } from "../server/bridge/socket.ts";
import { BridgeSweeper } from "../server/bridge/sweep.ts";
import { db } from "../server/db/database.ts";
import { createToken, listTokens, revokeToken } from "../server/tokens/store.ts";
import { call, makeUser, sessionCookie } from "./helpers.ts";

const hello = (protocol = BRIDGE_PROTOCOL) =>
  JSON.stringify({
    t: "hello",
    protocol,
    version: "1.4.0",
    browser: "chromium 140",
    headless: false,
    platform: "darwin",
  });

function fakeTransport() {
  const sent: any[] = [];
  const closed: { code?: number; reason?: string }[] = [];
  return {
    sent,
    closed,
    transport: {
      send: (text: string) => sent.push(JSON.parse(text)),
      close: (code?: number, reason?: string) => closed.push({ code, reason }),
    },
  };
}

const identity = (over: Partial<BridgeIdentity> = {}): BridgeIdentity => ({
  userId: "u1",
  userName: "Ann",
  tokenId: "t1",
  tokenName: "Laptop",
  ...over,
});

describe("the bridge registry", () => {
  it("welcomes, accepts a hello and round-trips commands", async () => {
    const registry = new BridgeRegistry();
    const { sent, transport } = fakeTransport();
    const onHello = vi.fn();
    const conn = registry.connect(identity(), transport, { heartbeatMs: 0, onHello });
    expect(sent[0]).toEqual({
      t: "welcome",
      protocol: BRIDGE_PROTOCOL,
      user: "Ann",
      name: "Laptop",
    });
    // Not usable until it says hello.
    expect(registry.get("u1")).toBeNull();
    conn.receive(hello());
    expect(onHello).toHaveBeenCalledOnce();
    expect(registry.get("u1")).toBe(conn);

    const pending = conn.command({ op: "list" });
    const cmd = sent.at(-1);
    expect(cmd).toMatchObject({ t: "cmd", cmd: { op: "list" } });
    conn.receive(JSON.stringify({ t: "result", id: cmd.id, ok: true, data: { sessions: [] } }));
    await expect(pending).resolves.toEqual({ sessions: [] });

    const failing = conn.command({ op: "close", session: "s1" });
    conn.receive(
      JSON.stringify({
        t: "result",
        id: sent.at(-1).id,
        ok: false,
        error: "No such session",
        code: "no_session",
      }),
    );
    await expect(failing).rejects.toMatchObject({ code: "no_session", message: "No such session" });

    conn.receive(
      JSON.stringify({
        t: "event",
        event: { kind: "page", session: "s2", url: "https://a.example/", title: "A" },
      }),
    );
    expect(registry.status("u1")).toMatchObject({
      connected: true,
      tokenName: "Laptop",
      hello: { version: "1.4.0", browser: "chromium 140", headless: false },
      sessions: [{ session: "s2", url: "https://a.example/", title: "A" }],
    });
  });

  it("times out and aborts commands", async () => {
    const registry = new BridgeRegistry();
    const { transport } = fakeTransport();
    const conn = registry.connect(identity(), transport, { heartbeatMs: 0 });
    conn.receive(hello());
    await expect(conn.command({ op: "list" }, { timeoutMs: 10 })).rejects.toMatchObject({
      code: "timeout",
    });
    const controller = new AbortController();
    const pending = conn.command({ op: "list" }, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ message: "Cancelled" });
  });

  it("refuses a bridge that speaks another protocol", () => {
    const registry = new BridgeRegistry();
    const { closed, transport } = fakeTransport();
    const conn = registry.connect(identity(), transport, { heartbeatMs: 0 });
    conn.receive(hello(BRIDGE_PROTOCOL + 1));
    expect(conn.isOpen).toBe(false);
    expect(closed[0]?.code).toBe(CLOSE_PROTOCOL);
    expect(closed[0]?.reason).toContain("update");
    expect(registry.get("u1")).toBeNull();
  });

  it("replaces the older bridge of a user and fails its pending commands", async () => {
    const registry = new BridgeRegistry();
    const first = fakeTransport();
    const a = registry.connect(identity(), first.transport, { heartbeatMs: 0 });
    a.receive(hello());
    const pending = a.command({ op: "list" });
    const b = registry.connect(identity({ tokenId: "t2" }), fakeTransport().transport, {
      heartbeatMs: 0,
    });
    b.receive(hello());
    await expect(pending).rejects.toMatchObject({ code: "closed" });
    expect(first.closed[0]?.code).toBe(CLOSE_REPLACED);
    expect(registry.get("u1")).toBe(b);
    // The old connection closing later doesn't drop the new one.
    registry.disconnect(a);
    expect(registry.get("u1")).toBe(b);
    registry.disconnectToken("t2");
    expect(registry.get("u1")).toBeNull();
  });

  it("requires a bridge with NO_BRIDGE", () => {
    expect(() => new BridgeRegistry().require("nobody")).toThrow(
      expect.objectContaining({ code: "NO_BRIDGE", status: 409 }),
    );
  });
});

describe("the bridge sweep", () => {
  it("closes bridges whose token was revoked or expired, or whose user lost access", async () => {
    vi.stubEnv("SCRAPE_WEAVER_ALLOWED_EMAILS", "@example.com, @leaving.test");
    try {
      const registry = new BridgeRegistry();
      const sweeper = new BridgeSweeper(registry);
      const connectAs = async (email: string) => {
        const user = await makeUser(email);
        const token = await createToken(user.id, { kind: "bridge", name: email });
        const fake = fakeTransport();
        const conn = registry.connect(
          identity({ userId: user.id, tokenId: token.id, tokenName: email }),
          fake.transport,
          { heartbeatMs: 0 },
        );
        conn.receive(hello());
        return { user, token, fake };
      };
      const kept = await connectAs(`kept-${Date.now()}@example.com`);
      const expired = await connectAs(`expired-${Date.now()}@example.com`);
      const leaving = await connectAs(`gone-${Date.now()}@leaving.test`);
      const revoked = await connectAs(`revoked-${Date.now()}@example.com`);
      await db
        .updateTable("token")
        .set({ expiresAt: Date.now() - 1 })
        .where("id", "=", expired.token.id)
        .execute();
      // Deleted without going through revokeToken (which disconnects the process's own registry).
      await db.deleteFrom("token").where("id", "=", revoked.token.id).execute();
      vi.stubEnv("SCRAPE_WEAVER_ALLOWED_EMAILS", "@example.com");

      expect(await sweeper.tick()).toBe(3);
      for (const gone of [expired, leaving, revoked]) {
        expect(gone.fake.closed[0]?.code).toBe(CLOSE_REVOKED);
        expect(registry.get(gone.user.id)).toBeNull();
      }
      expect(kept.fake.closed).toEqual([]);
      expect(registry.get(kept.user.id)).not.toBeNull();
      expect(await sweeper.tick()).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the bridge socket", () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    server = createServer((_req, res) => res.end());
    attachBridgeSocket(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${BRIDGE_PATH}`;
  });

  afterAll(async () => {
    bridges.closeAll();
    await new Promise((resolve) => server.close(resolve));
  });

  const open = (token: string | null) =>
    new Promise<{ ws: WebSocket; welcome: any } | { status: number; body: string }>(
      (resolve, reject) => {
        const ws = new WebSocket(
          url,
          token ? { headers: { authorization: `Bearer ${token}` } } : {},
        );
        ws.once("message", (data) => resolve({ ws, welcome: JSON.parse(messageText(data)) }));
        ws.once("unexpected-response", (_req, res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        });
        ws.once("error", reject);
      },
    );

  it("accepts a bridge token and drives the bridge", async () => {
    const user = await makeUser("bridge-owner@example.com");
    const created = await createToken(user.id, { kind: "bridge", name: "Laptop" });
    const result = await open(created.token);
    if (!("ws" in result)) throw new Error(`refused: ${result.status}`);
    const { ws, welcome } = result;
    expect(welcome).toEqual({
      t: "welcome",
      protocol: BRIDGE_PROTOCOL,
      user: user.name,
      name: "Laptop",
    });

    ws.on("message", (data) => {
      const msg = JSON.parse(messageText(data));
      if (msg.t === "cmd")
        ws.send(JSON.stringify({ t: "result", id: msg.id, ok: true, data: { sessions: [] } }));
    });
    ws.send(hello());
    await vi.waitFor(() => expect(bridges.get(user.id)).not.toBeNull());
    await expect(bridges.require(user.id).command({ op: "list" })).resolves.toEqual({
      sessions: [],
    });
    await vi.waitFor(async () =>
      expect((await listTokens(user.id, "bridge"))[0]?.lastHello?.version).toBe("1.4.0"),
    );

    const cookie = await sessionCookie(user.email);
    const status = await call("/api/bridge", { cookie });
    expect(status.body).toMatchObject({
      ok: true,
      connected: true,
      tokenName: "Laptop",
      protocol: BRIDGE_PROTOCOL,
      connectUrl: `wss://weaver.test${BRIDGE_PATH}`,
    });

    // Revoking the token disconnects its bridge.
    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
    await call(`/api/tokens/${created.id}`, { cookie, method: "DELETE" });
    expect(await closed).toBe(CLOSE_REVOKED);
    expect(bridges.get(user.id)).toBeNull();
  });

  it("holds a hello sent before the welcome until the bridge is registered", async () => {
    const user = await makeUser();
    const created = await createToken(user.id, { kind: "bridge", name: "Eager" });
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${created.token}` } });
    // Sent the moment the socket opens, before Scrape Weaver has checked the token again.
    ws.once("open", () => ws.send(hello()));
    await vi.waitFor(() => expect(bridges.get(user.id)).not.toBeNull());
    expect(bridges.get(user.id)?.hello?.version).toBe("1.4.0");
    ws.close();
  });

  it("refuses unknown, revoked and API tokens before upgrading", async () => {
    const user = await makeUser();
    const bridge = await createToken(user.id, { kind: "bridge", name: "old" });
    await revokeToken(user.id, bridge.id);
    const api = await createToken(user.id, { kind: "api", name: "api" });
    for (const token of [null, "swb_nope", bridge.token, api.token]) {
      const result = await open(token);
      expect(result).toMatchObject({ status: 401, body: expect.stringContaining("bridge token") });
    }
  });
});
