/**
 * Session checks that need more than `sessions.ts`: browser checks run in the owner's bridge
 * (for apps that render signed-in state client-side), and the scheduler that re-checks
 * signed-in sessions over HTTP every few hours, so an expired session shows up before a run
 * fails with it.
 */
import {
  BridgeError,
  type CheckOutcome,
  hostInDomains,
  type SessionState,
  type SignInDefinition,
} from "@scrapeloom/sites";
import type { BridgeConnection } from "../bridge/registry.ts";
import { bridges } from "../bridge/registry.ts";
import { db } from "../db/database.ts";
import { checkSiteSession, dueSessionChecks, setBrowserSessionCheck } from "./sessions.ts";

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/**
 * Runs a definition's check in the bridge's browser with the session restored, and captures
 * the state after it (the site may have rotated cookies). Closes the window either way.
 */
export async function browserSessionCheck(
  bridge: BridgeConnection,
  input: { session: string; def: SignInDefinition; state: SessionState; domains: string[] },
): Promise<CheckOutcome & { state: SessionState }> {
  const { def, domains, session } = input;
  await bridge.command({
    op: "open",
    session,
    domains,
    storageState: input.state.storageState,
    userAgent: input.state.userAgent,
  });
  try {
    const nav = await bridge.command({ op: "navigate", session, url: def.check.url });
    const result = await bridge.command({
      op: "check",
      session,
      check: {
        urlExcludes: def.check.urlExcludes,
        urlIncludes: def.check.urlIncludes,
        selector: def.check.selector,
        pattern: def.check.pattern,
        cookie: def.check.cookie,
      },
    });
    const captured = await bridge.command({
      op: "storageState",
      session,
      indexedDB: def.indexedDB,
    });
    const state: SessionState = {
      storageState: captured.state,
      userAgent: captured.userAgent || input.state.userAgent,
    };
    const offSite = !hostInDomains(hostOf(result.url), domains);
    const ok = result.ok && !offSite;
    return {
      outcome: ok ? "authenticated" : "expired",
      detail: ok
        ? "Signed in"
        : `Not signed in: ${offSite ? `ended on ${hostOf(result.url)}` : result.failures.join("; ")}`,
      url: result.url,
      status: nav.status,
      cookies: captured.state.cookies,
      cookiesChanged: true,
      state,
    };
  } finally {
    await bridge.command({ op: "close", session }).catch(() => {});
  }
}

// Browser checks of stored sessions (`checkSiteSession`) go through the owner's bridge. Without
// one, or when the bridge fails, the check is inconclusive: the session keeps its status.
setBrowserSessionCheck(async ({ connection, signIn, state, domains }) => {
  const bridge = bridges.get(connection.ownerId);
  if (!bridge) {
    return {
      outcome: "inconclusive",
      detail: "This site checks sessions in a browser: connect your bridge (Settings › Bridge)",
    };
  }
  try {
    const result = await browserSessionCheck(bridge, {
      session: `check-${connection.id}`,
      def: signIn.definition,
      state,
      domains,
    });
    return { outcome: result.outcome, detail: result.detail, state: result.state };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      outcome: "inconclusive",
      detail: error instanceof BridgeError ? `The bridge couldn't check: ${message}` : message,
    };
  }
});

/** Re-checks HTTP-checked sessions when they're due (`siteSession.nextCheckAt`). */
export class SessionCheckScheduler {
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false;

  start(intervalMs = 60_000): void {
    this.stop();
    this.#timer = setInterval(() => void this.tick(), intervalMs);
    this.#timer.unref();
    void this.tick();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Checks the sessions that are due, one at a time. Returns how many it checked. */
  async tick(now = Date.now()): Promise<number> {
    if (this.#ticking) return 0;
    this.#ticking = true;
    let checked = 0;
    try {
      for (const connection of await dueSessionChecks(now, 10)) {
        try {
          await checkSiteSession(connection, { signal: AbortSignal.timeout(60_000) });
          checked++;
        } catch (error) {
          // A site without an active definition any more, a session that can't be read: say
          // so once and stop scheduling it.
          console.error(
            `[sites] Couldn't check the session of connection ${connection.id}:`,
            error instanceof Error ? error.message : error,
          );
          await db
            .updateTable("siteSession")
            .set({ nextCheckAt: null })
            .where("connectionId", "=", connection.id)
            .execute();
        }
      }
    } finally {
      this.#ticking = false;
    }
    return checked;
  }
}
