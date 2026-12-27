/**
 * Site runs tell connect sessions when they change (a repair's sign-in: working → waiting →
 * completed), without the runner importing the connect-session store. In-process only; a
 * session also catches up with its run whenever it's read.
 */

type Listener = (runId: string) => void;

const store = globalThis as { __scrapeWeaverRunListener?: Listener };

/** Sets the one listener (the connect-session store). A dev reload replaces it. */
export function onRunChange(listener: Listener): void {
  store.__scrapeWeaverRunListener = listener;
}

/** Called by the runner after it writes a run's status or what it's waiting for. */
export function emitRunChange(runId: string): void {
  try {
    store.__scrapeWeaverRunListener?.(runId);
  } catch (error) {
    console.error("[connect] Run listener failed", error);
  }
}
