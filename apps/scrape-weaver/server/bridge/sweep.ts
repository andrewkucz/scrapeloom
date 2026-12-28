/**
 * Closes live bridges that shouldn't be connected any more: their token was revoked or expired,
 * or their user was deleted or taken off the access list. Revoking a token disconnects its
 * bridge at once; this catches the rest (expiry, the access list, a revoke on another server
 * process) within a minute.
 */
import { isEmailAllowed } from "../allowlist.ts";
import { auth } from "../auth.ts";
import { db } from "../db/database.ts";
import { type BridgeRegistry, bridges, CLOSE_REVOKED } from "./registry.ts";

export class BridgeSweeper {
  readonly registry: BridgeRegistry;
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false;

  constructor(registry: BridgeRegistry = bridges) {
    this.registry = registry;
  }

  start(intervalMs = 60_000): void {
    this.stop();
    this.#timer = setInterval(() => void this.tick(), intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** One pass; returns how many bridges it closed. */
  async tick(now = Date.now()): Promise<number> {
    if (this.#ticking) return 0;
    this.#ticking = true;
    let closed = 0;
    try {
      const context = await auth.$context;
      for (const conn of this.registry.all()) {
        const row = await db
          .selectFrom("token")
          .select(["userId", "expiresAt"])
          .where("id", "=", conn.identity.tokenId)
          .where("kind", "=", "bridge")
          .executeTakeFirst();
        let reason: string | null = null;
        if (!row || row.userId !== conn.identity.userId) {
          reason = "The bridge token was revoked";
        } else if (row.expiresAt !== null && row.expiresAt <= now) {
          reason = "The bridge token expired";
        } else {
          const user = await context.internalAdapter.findUserById(row.userId);
          if (!user || !isEmailAllowed(user.email)) {
            reason = "This account isn't on the Scrape Weaver access list any more";
          }
        }
        if (reason) {
          this.registry.disconnect(conn, reason, CLOSE_REVOKED);
          closed++;
        }
      }
    } catch (error) {
      console.error("[bridge] Sweep failed", error);
    } finally {
      this.#ticking = false;
    }
    return closed;
  }
}

export const bridgeSweeper = new BridgeSweeper();

// The dev server re-evaluates this module when its code changes: stop the previous sweeper.
const previous = globalThis as { __scrapeWeaverBridgeSweeper?: BridgeSweeper };
previous.__scrapeWeaverBridgeSweeper?.stop();
previous.__scrapeWeaverBridgeSweeper = bridgeSweeper;
