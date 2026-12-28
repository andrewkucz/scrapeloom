/**
 * The bridge: a process on the owner's computer (`@scrapeloom/bridge`) that drives a local
 * browser for Scrape Weaver. It connects out to `BRIDGE_PATH` with a bridge token; Scrape
 * Weaver keeps one live connection per user here and sends it commands from the bridge
 * protocol in `@scrapeloom/sites`. Commands are a closed set: none runs code, and the bridge
 * re-checks every one (domains, private hosts) on its side.
 *
 * Connections live in this process. Work that needs a browser looks the user's bridge up and
 * fails fast (`NO_BRIDGE`) when none is connected.
 */
import {
  BRIDGE_CLOSE,
  BRIDGE_PROTOCOL,
  BridgeError,
  type BridgeEvent,
  type BridgeHello,
  type CommandOf,
  type CommandOp,
  type CommandResults,
  parseBridgeMessage,
  type ServerMessage,
} from "@scrapeloom/sites";
import { ApiError } from "../api-error.ts";
import type { BridgeHelloInfo, BridgeStatus } from "../types.ts";

export interface BridgeIdentity {
  userId: string;
  /** Who the bridge works for, as its welcome names them. */
  userName: string;
  tokenId: string;
  tokenName: string;
}

/** How messages reach a bridge: the WebSocket in the server, an in-memory pair in tests. */
export interface BridgeTransport {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export interface BridgeConnectionOptions {
  /** Ping interval; 0 turns heartbeats off (tests). Default 25 s. */
  heartbeatMs?: number;
  /** Called once with an accepted hello. */
  onHello?: (hello: BridgeHello) => void;
}

const DEFAULT_TIMEOUTS: Partial<Record<CommandOp, number>> = {
  open: 30_000,
  navigate: 60_000,
  screenshot: 20_000,
  storageState: 20_000,
};
/** How long a bridge has to say hello before it's dropped. */
const HELLO_TIMEOUT_MS = 15_000;

/** WebSocket close codes the bridge understands (it stops instead of reconnecting). */
export const CLOSE_PROTOCOL = BRIDGE_CLOSE.protocol;
export const CLOSE_REPLACED = BRIDGE_CLOSE.replaced;
export const CLOSE_REVOKED = BRIDGE_CLOSE.unauthorized;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

export interface CommandOptions {
  /** How long to wait for the answer. Default: the command's own `timeoutMs` plus 5 s, or per op. */
  timeoutMs?: number;
  /** Stops waiting (the bridge may still finish the command). */
  signal?: AbortSignal;
}

function helloInfo(hello: BridgeHello): BridgeHelloInfo {
  return {
    protocol: hello.protocol,
    version: hello.version,
    browser: hello.browser,
    platform: hello.platform,
    headless: hello.headless,
  };
}

/** One connected bridge. `command` sends a command and resolves with the bridge's result. */
export class BridgeConnection {
  readonly identity: BridgeIdentity;
  private readonly transport: BridgeTransport;
  readonly connectedAt = Date.now();
  hello: BridgeHello | null = null;
  /** Latest page per browser session, from the bridge's events. */
  readonly pages = new Map<string, { url: string; title: string }>();
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Set<(event: BridgeEvent) => void>();
  readonly #closeListeners = new Set<(reason: string) => void>();
  #seq = 0;
  #closed = false;
  #lastPong = Date.now();
  #heartbeat: ReturnType<typeof setInterval> | null = null;
  #helloTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #onHello?: (hello: BridgeHello) => void;

  constructor(
    identity: BridgeIdentity,
    transport: BridgeTransport,
    opts: BridgeConnectionOptions = {},
  ) {
    this.identity = identity;
    this.transport = transport;
    this.#onHello = opts.onHello;
    const every = opts.heartbeatMs ?? 25_000;
    if (every > 0) {
      this.#heartbeat = setInterval(() => {
        if (Date.now() - this.#lastPong > every * 3) {
          this.close("The bridge stopped answering");
          return;
        }
        this.#post({ t: "ping", at: Date.now() });
      }, every);
      this.#heartbeat.unref?.();
      this.#helloTimer = setTimeout(() => {
        if (!this.hello) this.close("The bridge didn't say hello");
      }, HELLO_TIMEOUT_MS);
      this.#helloTimer.unref?.();
    }
  }

  /** Open, and its hello was accepted: ready for commands. */
  get isReady(): boolean {
    return !this.#closed && this.hello !== null;
  }

  get isOpen(): boolean {
    return !this.#closed;
  }

  #post(message: ServerMessage) {
    if (!this.#closed) this.transport.send(JSON.stringify(message));
  }

  /** Greets the bridge once it's registered. */
  welcome(): void {
    this.#post({
      t: "welcome",
      protocol: BRIDGE_PROTOCOL,
      user: this.identity.userName,
      name: this.identity.tokenName,
    });
  }

  onEvent(listener: (event: BridgeEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Called once when the connection ends, with why. */
  onClose(listener: (reason: string) => void): () => void {
    if (this.#closed) {
      listener("The bridge disconnected");
      return () => {};
    }
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  command<O extends CommandOp>(
    cmd: CommandOf<O>,
    opts: CommandOptions = {},
  ): Promise<CommandResults[O]> {
    if (this.#closed) {
      return Promise.reject(new BridgeError("The bridge disconnected", "closed"));
    }
    if (!this.hello) {
      return Promise.reject(new BridgeError("The bridge hasn't said hello yet", "closed"));
    }
    if (opts.signal?.aborted) {
      return Promise.reject(new BridgeError("Cancelled", "closed"));
    }
    const id = `c${++this.#seq}`;
    const waitMs =
      opts.timeoutMs ??
      ("timeoutMs" in cmd && typeof cmd.timeoutMs === "number"
        ? cmd.timeoutMs + 5_000
        : undefined) ??
      DEFAULT_TIMEOUTS[cmd.op] ??
      30_000;
    return new Promise<CommandResults[O]>((resolve, reject) => {
      const onAbort = () => {
        const p = this.#pending.get(id);
        if (!p) return;
        this.#pending.delete(id);
        clearTimeout(p.timer);
        reject(new BridgeError("Cancelled", "closed"));
      };
      const timer = setTimeout(() => {
        const p = this.#pending.get(id);
        this.#pending.delete(id);
        p?.cleanup();
        reject(new BridgeError(`The bridge didn't answer "${cmd.op}" in time`, "timeout"));
      }, waitMs);
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        cleanup: () => opts.signal?.removeEventListener("abort", onAbort),
      });
      this.#post({ t: "cmd", id, cmd });
    });
  }

  /** Handles a message from the bridge. */
  receive(text: string): void {
    const message = parseBridgeMessage(text);
    if (!message) return;
    switch (message.t) {
      case "hello": {
        if (this.hello) return;
        if (message.protocol !== BRIDGE_PROTOCOL) {
          this.close(
            `This bridge speaks protocol ${String(message.protocol)}, Scrape Weaver speaks ${BRIDGE_PROTOCOL}: update both to the same release (npx @scrapeloom/bridge@latest)`,
            CLOSE_PROTOCOL,
          );
          return;
        }
        this.hello = message;
        if (this.#helloTimer) clearTimeout(this.#helloTimer);
        this.#onHello?.(message);
        break;
      }
      case "pong":
        this.#lastPong = Date.now();
        break;
      case "result": {
        const p = this.#pending.get(message.id);
        if (!p) return;
        this.#pending.delete(message.id);
        clearTimeout(p.timer);
        p.cleanup();
        if (message.ok) p.resolve(message.data);
        else p.reject(new BridgeError(message.error, message.code));
        break;
      }
      case "event": {
        const e = message.event;
        if (e.kind === "page") this.pages.set(e.session, { url: e.url, title: e.title });
        if (e.kind === "closed") this.pages.delete(e.session);
        for (const listener of this.#listeners) listener(e);
        break;
      }
    }
  }

  /** Ends the connection; pending commands fail. */
  close(reason = "The bridge disconnected", code = 1000): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    if (this.#helloTimer) clearTimeout(this.#helloTimer);
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.cleanup();
      p.reject(new BridgeError(reason, "closed"));
      this.#pending.delete(id);
    }
    for (const listener of this.#closeListeners) {
      try {
        listener(reason);
      } catch (error) {
        console.error("[bridge] close listener failed", error);
      }
    }
    this.#closeListeners.clear();
    try {
      // WebSocket close reasons are limited to 123 bytes.
      this.transport.close(code, Buffer.from(reason).subarray(0, 120).toString());
    } catch {
      // Already closed.
    }
  }
}

/** The live bridge per user. A new connection for a user replaces the old one. */
export class BridgeRegistry {
  readonly #byUser = new Map<string, BridgeConnection>();

  connect(
    identity: BridgeIdentity,
    transport: BridgeTransport,
    opts: BridgeConnectionOptions = {},
  ): BridgeConnection {
    const previous = this.#byUser.get(identity.userId);
    const conn = new BridgeConnection(identity, transport, opts);
    this.#byUser.set(identity.userId, conn);
    previous?.close("Another bridge connected for this account", CLOSE_REPLACED);
    conn.welcome();
    return conn;
  }

  /** Forgets a connection that ended (only if it's still the user's current one). */
  disconnect(conn: BridgeConnection, reason?: string, code?: number): void {
    conn.close(reason, code);
    if (this.#byUser.get(conn.identity.userId) === conn) {
      this.#byUser.delete(conn.identity.userId);
    }
  }

  /** Disconnects the bridge using a revoked token. */
  disconnectToken(tokenId: string, reason = "The token was revoked"): void {
    for (const conn of this.#byUser.values()) {
      if (conn.identity.tokenId === tokenId) this.disconnect(conn, reason, CLOSE_REVOKED);
    }
  }

  /** Every live connection (one per user). */
  all(): BridgeConnection[] {
    return [...this.#byUser.values()];
  }

  /** The user's bridge, when one is connected and has said hello. */
  get(userId: string): BridgeConnection | null {
    const conn = this.#byUser.get(userId);
    return conn?.isReady ? conn : null;
  }

  /** The user's bridge, or a `NO_BRIDGE` error that says how to connect one. */
  require(userId: string): BridgeConnection {
    const conn = this.get(userId);
    if (!conn) {
      throw new ApiError(
        409,
        "NO_BRIDGE",
        "No bridge is connected. Start one on your computer (Settings › Bridge in Scrape Weaver).",
      );
    }
    return conn;
  }

  status(userId: string): Omit<BridgeStatus, "protocol" | "connectUrl"> {
    const conn = this.get(userId);
    if (!conn) {
      return {
        connected: false,
        tokenId: null,
        tokenName: null,
        connectedAt: null,
        hello: null,
        sessions: [],
      };
    }
    return {
      connected: true,
      tokenId: conn.identity.tokenId,
      tokenName: conn.identity.tokenName,
      connectedAt: conn.connectedAt,
      hello: conn.hello ? helloInfo(conn.hello) : null,
      sessions: [...conn.pages].map(([session, p]) => ({ session, url: p.url, title: p.title })),
    };
  }

  /** Closes every connection (shutdown). */
  closeAll(reason = "Scrape Weaver is shutting down"): void {
    for (const conn of this.#byUser.values()) this.disconnect(conn, reason, 1001);
  }
}

/**
 * The process's registry. Kept on `globalThis` so the dev server, which evaluates server
 * modules again after edits, and the WebSocket upgrade handler share one set of connections.
 * (Edits to this file apply to new registries only, so restart `vp dev` after changing it.)
 */
const store = globalThis as { __scrapeWeaverBridges?: BridgeRegistry };
export const bridges: BridgeRegistry = (store.__scrapeWeaverBridges ??= new BridgeRegistry());

/** A command's error as one line for people. */
export function bridgeErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
