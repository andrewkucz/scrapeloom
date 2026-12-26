/**
 * The sites module's background work: on start, runs a restart interrupted are marked failed
 * (once per process), and the session-check scheduler starts. Importing it also registers
 * browser session checks (`checks.ts`).
 */
import { SessionCheckScheduler } from "./checks.ts";
import { failInterruptedRuns } from "./store.ts";

export const sessionChecks = new SessionCheckScheduler();

const previous = globalThis as {
  __scrapeWeaverSites?: { sessionChecks: SessionCheckScheduler; recovered: boolean };
};
// The dev server re-evaluates this module after edits: retire the previous scheduler.
previous.__scrapeWeaverSites?.sessionChecks.stop();
const recovered = previous.__scrapeWeaverSites?.recovered ?? false;
previous.__scrapeWeaverSites = { sessionChecks, recovered };

/** Starts the sites module (after the schema exists). */
export async function startSites(): Promise<void> {
  const state = previous.__scrapeWeaverSites!;
  if (!state.recovered) {
    // Only at process start: later, the runs in flight belong to this process.
    state.recovered = true;
    const failed = await failInterruptedRuns();
    if (failed) console.warn(`[sites] Marked ${failed} interrupted site run(s) as failed`);
  }
  sessionChecks.start();
}
