/**
 * A bridge in memory: connects to the process's registry for a user and answers commands with
 * a handler, the way `@scrapeloom/bridge` would over the WebSocket.
 */
import { BRIDGE_PROTOCOL, type PageSnapshot } from "@scrapeloom/sites";
import { bridges } from "../server/bridge/registry.ts";

export type Command = { op: string; session?: string } & Record<string, unknown>;

/** A failure the handler throws: answered as `{ok: false, error, code}`. */
export class FakeBridgeError extends Error {
  readonly code: string;

  constructor(message: string, code = "failed") {
    super(message);
    this.code = code;
  }
}

export function fakeBridge(
  userId: string,
  handler: (cmd: Command) => unknown,
): { commands: Command[]; disconnect: () => void } {
  const commands: Command[] = [];
  const conn = bridges.connect(
    { userId, userName: "Test", tokenId: `t-${userId}`, tokenName: "Test bridge" },
    {
      send: (text) => {
        const message = JSON.parse(text) as { t: string; id?: string; cmd?: Command };
        if (message.t !== "cmd" || !message.cmd) return;
        const { id, cmd } = message;
        commands.push(cmd);
        void (async () => {
          try {
            const data = (await handler(cmd)) ?? {};
            conn.receive(JSON.stringify({ t: "result", id, ok: true, data }));
          } catch (error) {
            const code = error instanceof FakeBridgeError ? error.code : "failed";
            conn.receive(
              JSON.stringify({ t: "result", id, ok: false, error: (error as Error).message, code }),
            );
          }
        })();
      },
      close: () => {},
    },
    { heartbeatMs: 0 },
  );
  conn.receive(
    JSON.stringify({
      t: "hello",
      protocol: BRIDGE_PROTOCOL,
      version: "1.4.0",
      browser: "chromium",
      headless: true,
      platform: "test",
    }),
  );
  return { commands, disconnect: () => bridges.disconnect(conn) };
}

/** A page snapshot with nothing on it but what's given. */
export function snapshot(over: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    url: "https://shop.example/",
    title: "Shop",
    forms: [],
    inputs: [],
    buttons: [],
    links: [],
    headings: [],
    alerts: [],
    frames: [],
    captcha: [],
    ...over,
  };
}
