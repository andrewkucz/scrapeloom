/**
 * The bridge's side of the protocol without a browser: command validation and description, and
 * the WebSocket client against a local server (authentication, hello, commands, close codes).
 */
import type { AddressInfo } from "node:net";

import {
  BRIDGE_CLOSE,
  BRIDGE_PATH,
  BRIDGE_PROTOCOL,
  type BridgeMessage,
  type Command,
  parseBridgeMessage,
} from "@scrapeloom/sites";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { type WebSocket as ServerSocket, WebSocketServer } from "ws";

import {
  answerCommand,
  BRIDGE_VERSION,
  type BrowserController,
  describeCommand,
  runClient,
  silentLogger,
  socketUrl,
} from "../src/index.ts";

/** A controller that answers without a browser and records what it was asked. */
function fakeController(secret = "") {
  const ran: Command[] = [];
  const controller = {
    async run(cmd: Command) {
      ran.push(cmd);
      if (cmd.op === "list") return { sessions: [] };
      if (cmd.op === "storageState") {
        return { state: { cookies: [], origins: [] }, userAgent: `ua ${secret}` };
      }
      return { url: "https://shop.example/", title: `Hello ${secret}` };
    },
    scrub(_session: string | null, value: unknown) {
      return secret ? JSON.parse(JSON.stringify(value).replaceAll(secret, "••••")) : value;
    },
    onEvent: () => () => {},
    browserVersion: async () => "chromium test",
  };
  return { controller: controller as unknown as BrowserController, ran };
}

describe("commands", () => {
  it("derives the socket URL from the Scrape Weaver URL", () => {
    expect(socketUrl("https://weaver.example.com")).toBe(`wss://weaver.example.com${BRIDGE_PATH}`);
    expect(socketUrl("http://localhost:5173/some/page?x=1#y")).toBe(
      `ws://localhost:5173${BRIDGE_PATH}`,
    );
  });

  it("describes commands without the values they type", () => {
    const target = { label: "Password" };
    const fill = describeCommand({ op: "fill", session: "s", target, value: "visible-value" });
    const secret = describeCommand({
      op: "fillSecret",
      session: "s",
      target,
      value: "hunter2",
      domains: ["shop.example"],
    });
    expect(fill).not.toContain("visible-value");
    expect(secret).toContain("credential");
    expect(secret).not.toContain("hunter2");
  });

  it("refuses commands outside the closed set without running them", async () => {
    const { controller, ran } = fakeController();
    for (const raw of [
      { op: "evaluate", session: "s", script: "document.cookie" },
      { op: "navigate", session: "s", url: "javascript:alert(1)" },
      { op: "extract", session: "s", fields: [{ name: "pw", css: "input", attribute: "value" }] },
      { op: "open", session: "s", domains: [] },
    ]) {
      const reply = await answerCommand(controller, silentLogger, "1", raw);
      expect(reply).toMatchObject({ t: "result", id: "1", ok: false, code: "invalid" });
    }
    expect(ran).toEqual([]);
  });

  it("scrubs typed secrets from results, but hands browser state over as it is", async () => {
    const { controller } = fakeController("hunter2");
    const click = await answerCommand(controller, silentLogger, "1", {
      op: "click",
      session: "s",
      target: { text: "Go" },
    });
    expect(JSON.stringify(click)).not.toContain("hunter2");
    const state = await answerCommand(controller, silentLogger, "2", {
      op: "storageState",
      session: "s",
    });
    expect(state).toMatchObject({ ok: true, data: { userAgent: "ua hunter2" } });
  });
});

describe("client", () => {
  let wss: WebSocketServer | null = null;
  afterEach(async () => {
    for (const client of wss?.clients ?? []) client.terminate();
    await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
    wss = null;
  });

  /** A local server that accepts one token and hands each connection to `onConnection`. */
  async function server(onConnection: (socket: ServerSocket, headers: Headers) => void) {
    wss = new WebSocketServer({
      port: 0,
      path: BRIDGE_PATH,
      verifyClient: ({ req }, done) =>
        done(req.headers.authorization === "Bearer swb_test", 401, "Not authenticated"),
    });
    wss.on("connection", (socket, req) => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === "string") headers.set(k, v);
      onConnection(socket, headers);
    });
    await new Promise<void>((r) => wss!.once("listening", () => r()));
    return `http://localhost:${(wss.address() as AddressInfo).port}`;
  }

  const next = (socket: ServerSocket) =>
    new Promise<BridgeMessage>((resolve) =>
      socket.once("message", (data: Buffer) => resolve(parseBridgeMessage(data.toString("utf8"))!)),
    );

  it("says hello, answers pings and commands", async () => {
    const { controller } = fakeController();
    const seen: { headers?: Headers; messages: BridgeMessage[] } = { messages: [] };
    const url = await server(async (socket, headers) => {
      seen.headers = headers;
      seen.messages.push(await next(socket));
      socket.send(
        JSON.stringify({ t: "welcome", protocol: BRIDGE_PROTOCOL, user: "a", name: "b" }),
      );
      socket.send(JSON.stringify({ t: "ping", at: 42 }));
      seen.messages.push(await next(socket));
      socket.send(JSON.stringify({ t: "cmd", id: "c1", cmd: { op: "list" } }));
      seen.messages.push(await next(socket));
      socket.close(1000, "done");
    });
    const client = runClient({
      server: url,
      token: "swb_test",
      controller,
      log: silentLogger,
      headless: true,
      once: true,
    });
    expect(await client.done).toBe("closed");
    expect(seen.headers?.get("user-agent")).toBe(`scrapeloom-bridge/${BRIDGE_VERSION}`);
    expect(seen.messages).toEqual([
      {
        t: "hello",
        protocol: BRIDGE_PROTOCOL,
        version: BRIDGE_VERSION,
        browser: "chromium test",
        headless: true,
        platform: `${process.platform}-${process.arch}`,
      },
      { t: "pong", at: 42 },
      { t: "result", id: "c1", ok: true, data: { sessions: [] } },
    ]);
  });

  it("stops instead of reconnecting when another bridge replaces it", async () => {
    const { controller } = fakeController();
    let connections = 0;
    const url = await server((socket) => {
      connections++;
      socket.close(BRIDGE_CLOSE.replaced, "Another bridge connected");
    });
    const errors: string[] = [];
    const client = runClient({
      server: url,
      token: "swb_test",
      controller,
      log: { ...silentLogger, error: (m) => errors.push(m) },
      headless: true,
    });
    expect(await client.done).toBe("replaced");
    expect(connections).toBe(1);
    expect(errors.join("\n")).toMatch(/Another bridge connected/);
  });

  it("reports a refused token and stops when asked", async () => {
    const { controller } = fakeController();
    const url = await server(() => {});
    const warnings: string[] = [];
    const client = runClient({
      server: url,
      token: "swb_wrong",
      controller,
      log: { ...silentLogger, warn: (m) => warnings.push(m) },
      headless: true,
      once: true,
    });
    expect(await client.done).toBe("closed");
    expect(warnings.join("\n")).toMatch(/Couldn't connect.*revoked/);

    const stopped = runClient({
      server: url,
      token: "swb_wrong",
      controller,
      log: silentLogger,
      headless: true,
    });
    stopped.stop();
    expect(await stopped.done).toBe("stopped");
  });
});
