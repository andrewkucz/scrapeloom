/**
 * The bridge's WebSocket. A bridge on someone's computer dials out to `BRIDGE_PATH` with
 * `Authorization: Bearer swb_…`; Scrape Weaver then drives its browser with the command
 * protocol. The token names the user, so a bridge only ever acts for one person.
 *
 * Browsers can't set an `Authorization` header on a WebSocket, so a web page can't open this
 * socket with someone's cookies: only a holder of the token can.
 */
import type { IncomingMessage, Server } from "node:http";
import { STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { BRIDGE_CLOSE, BRIDGE_PATH } from "@scrapeloom/sites";
import { type RawData, WebSocketServer } from "ws";
import { ensureSchema } from "../auth.ts";
import { bearerOf, lookupToken, recordHello } from "../tokens/store.ts";
import { type BridgeConnection, bridges } from "./registry.ts";

const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

/** A WebSocket message as text. */
export function messageText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}

/** True for upgrade requests to the bridge's path. */
export function isBridgeUpgrade(req: IncomingMessage): boolean {
  const path = (req.url ?? "").split("?")[0];
  return path === BRIDGE_PATH;
}

function refuse(socket: Duplex, status: number, message: string) {
  if (!socket.writable) return socket.destroy();
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}\r\n` +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(message)}\r\n` +
      "Connection: close\r\n\r\n" +
      message,
  );
}

const REFUSALS = {
  invalid: [
    401,
    "Unknown or revoked bridge token. Make a new one in Scrape Weaver (Settings › Bridge).",
  ],
  expired: [401, "This bridge token expired. Make a new one in Scrape Weaver (Settings › Bridge)."],
  not_allowed: [403, "This account isn't on the Scrape Weaver access list any more."],
} as const;

/** Authenticates a bridge's upgrade request and registers the connection. */
export async function handleBridgeUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): Promise<void> {
  await ensureSchema();
  const found = await lookupToken(bearerOf(req.headers.authorization), "bridge");
  if (!found.ok) {
    const [status, message] = REFUSALS[found.reason];
    refuse(socket, status, message);
    return;
  }
  const { user, token } = found.identity;
  wss.handleUpgrade(req, socket, head, (ws) => {
    let conn: BridgeConnection | null = null;
    // The bridge says hello right away: hold its first messages until it's registered.
    const early: string[] = [];
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const text = messageText(data);
      if (conn) conn.receive(text);
      else if (early.length < 20) early.push(text);
    });
    ws.on("close", (_code, reason) => {
      if (conn) bridges.disconnect(conn, reason.toString() || "The bridge disconnected");
    });
    ws.on("error", (error) => {
      console.error("[bridge] Socket error", error);
      if (conn) bridges.disconnect(conn, "The bridge's connection failed");
    });
    void (async () => {
      // Checked again now that the socket is open: a token revoked during the upgrade must not
      // get in (revoking disconnects only bridges that are already registered).
      const again = await lookupToken(bearerOf(req.headers.authorization), "bridge").catch(
        () => null,
      );
      if (!again?.ok || again.identity.token.id !== token.id) {
        ws.close(BRIDGE_CLOSE.unauthorized, "The bridge token was revoked");
        return;
      }
      if (ws.readyState !== ws.OPEN) return;
      const registered = bridges.connect(
        {
          userId: user.id,
          userName: user.name || user.email,
          tokenId: token.id,
          tokenName: token.name,
        },
        { send: (text) => ws.send(text), close: (code, reason) => ws.close(code, reason) },
        {
          onHello: (hello) => {
            recordHello(token.id, hello).catch((error: unknown) =>
              console.error("[bridge] Couldn't record the hello", error),
            );
          },
        },
      );
      conn = registered;
      for (const text of early.splice(0)) registered.receive(text);
      console.log(`[bridge] "${token.name}" connected`);
    })();
  });
}

/** The `upgrade` listener: bridges only; other upgrades are left to other listeners. */
export function bridgeUpgradeListener(options: { exclusive?: boolean } = {}) {
  return (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!isBridgeUpgrade(req)) {
      // In production nothing else upgrades; in dev, Vite's HMR socket shares the server.
      if (options.exclusive) socket.destroy();
      return;
    }
    handleBridgeUpgrade(req, socket, head).catch((error: unknown) => {
      console.error("[bridge] Upgrade failed", error);
      refuse(socket, 500, "Scrape Weaver couldn't accept the bridge.");
    });
  };
}

/** Accepts bridges on a Node HTTP server (the production server, which has no other sockets). */
export function attachBridgeSocket(server: unknown): void {
  (server as Server).on("upgrade", bridgeUpgradeListener({ exclusive: true }));
}
