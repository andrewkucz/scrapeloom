/**
 * Refreshes OAuth tokens before they expire, so an account that's used rarely still works
 * (and a refresh token that's about to lapse gets exchanged in time). Every 10 minutes:
 * tokens expiring within the next 15 that have a refresh token and no refresh error.
 */
import { db } from "../db/database.ts";
import { secrets } from "../secrets.ts";
import type { OAuthCredential } from "../connections/store.ts";
import { oauthCredentialFor } from "./flow.ts";

const LOOKAHEAD_MS = 15 * 60 * 1000;

export class OAuthRefreshScheduler {
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false;

  start(intervalMs = 10 * 60 * 1000): void {
    this.stop();
    this.#timer = setInterval(() => void this.tick(), intervalMs);
    this.#timer.unref();
    void this.tick();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** One pass; returns how many tokens were refreshed and how many failed. */
  async tick(now = Date.now()): Promise<{ refreshed: number; failed: number }> {
    if (this.#ticking) return { refreshed: 0, failed: 0 };
    this.#ticking = true;
    let refreshed = 0;
    let failed = 0;
    try {
      const rows = await db
        .selectFrom("connection")
        .selectAll()
        .where("kind", "=", "oauth")
        .where("oauthError", "is", null)
        .where("expiresAt", "is not", null)
        .where("expiresAt", "<", now + LOOKAHEAD_MS)
        .limit(100)
        .execute();
      for (const row of rows) {
        const credential = secrets().tryOpen<OAuthCredential>(row.credentials);
        if (!credential?.refreshToken) continue;
        try {
          await oauthCredentialFor(row, { force: true });
          refreshed++;
        } catch (error) {
          failed++;
          console.warn(
            `[oauth] Couldn't refresh "${row.label}":`,
            error instanceof Error ? error.message : error,
          );
        }
      }
    } catch (error) {
      console.error("[oauth] Refresh pass failed", error);
    } finally {
      this.#ticking = false;
    }
    return { refreshed, failed };
  }
}

export const oauthRefresher = new OAuthRefreshScheduler();

// The dev server re-evaluates this module when its code changes: stop the previous scheduler.
const previous = globalThis as { __scrapeWeaverOAuthRefresher?: OAuthRefreshScheduler };
previous.__scrapeWeaverOAuthRefresher?.stop();
previous.__scrapeWeaverOAuthRefresher = oauthRefresher;
