/**
 * Health checks of saved scrapers: a background job that runs
 * `checkScraper()` on the current revision and records the outcome, and the
 * scheduler that submits those jobs when checks fall due.
 */
import { checkScraper, type ScraperCheckResult, type ScraperDefinition } from "@scrapeloom/core";
import { db } from "../db/database.ts";
import type { CheckStatus, CheckTrigger } from "../db/schema.ts";
import { egressFetch } from "../egress.ts";
import { newId } from "../ids.ts";
import type { JobHandler, JobQueue } from "../jobs/queue.ts";

export interface ScraperCheckInput {
  scraperId: string;
  trigger: CheckTrigger;
}

export interface ScraperCheckOutput {
  checkId: string;
  result: ScraperCheckResult;
}

/** Runs and records one check. Skips quietly when the scraper was deleted meanwhile. */
export const scraperCheckJob: JobHandler<
  ScraperCheckInput,
  ScraperCheckOutput | { skipped: true }
> = {
  pool: "fetch",
  timeoutMs: 60_000,
  async run({ scraperId, trigger }, { signal }) {
    const scraper = await db
      .selectFrom("scraper")
      .select(["id", "definition", "revision", "checkMode", "minCoverage"])
      .where("id", "=", scraperId)
      .executeTakeFirst();
    if (!scraper) return { skipped: true };

    const definition = JSON.parse(scraper.definition) as ScraperDefinition;
    const result = await checkScraper(definition, {
      mode: scraper.checkMode,
      ...(scraper.minCoverage !== null ? { minCoverage: scraper.minCoverage } : {}),
      timeout: 45_000,
      signal,
      fetch: egressFetch({ signal }),
    });
    signal.throwIfAborted();

    const checkId = newId();
    const now = Date.now();
    const { data: _data, ...stored } = result as ScraperCheckResult & { data?: unknown };
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto("checkRun")
        .values({
          id: checkId,
          scraperId,
          revision: scraper.revision,
          trigger,
          status: result.status as CheckStatus,
          message: result.message,
          mode: result.mode,
          coverage: result.coverage?.overall ?? null,
          durationMs: Math.round(result.durationMs),
          result: JSON.stringify(stored),
          checkedAt: now,
        })
        .execute();
      await trx
        .updateTable("scraper")
        .set({
          lastCheckId: checkId,
          lastCheckStatus: result.status as CheckStatus,
          lastCheckedAt: now,
        })
        .where("id", "=", scraperId)
        .execute();
    });
    await pruneChecks(scraperId);
    return { checkId, result };
  },
};

/** Keeps the newest checks of each scraper; older ones are deleted. */
const KEEP_CHECKS = 200;

async function pruneChecks(scraperId: string) {
  const cutoff = await db
    .selectFrom("checkRun")
    .select("checkedAt")
    .where("scraperId", "=", scraperId)
    .orderBy("checkedAt", "desc")
    .offset(KEEP_CHECKS)
    .limit(1)
    .executeTakeFirst();
  if (cutoff) {
    await db
      .deleteFrom("checkRun")
      .where("scraperId", "=", scraperId)
      .where("checkedAt", "<=", cutoff.checkedAt)
      .execute();
  }
}

/** Scrapers with a check waiting or running, and which. */
export function activeChecks(queue: JobQueue): Map<string, "queued" | "running"> {
  const active = new Map<string, "queued" | "running">();
  for (const { input, state } of queue.activeBackground("scraper-check")) {
    active.set((input as ScraperCheckInput).scraperId, state as "queued" | "running");
  }
  return active;
}

/** Submits a check now (from "Check now"), ahead of scheduled ones. */
export function submitCheck(queue: JobQueue, scraperId: string, ownerId: string, label: string) {
  if (activeChecks(queue).has(scraperId)) return null;
  return queue.submit(
    "scraper-check",
    { scraperId, trigger: "manual" } satisfies ScraperCheckInput,
    {
      userId: ownerId,
      label,
      background: true,
      priority: 1,
    },
  );
}

/**
 * The scheduler: every tick, claims scrapers whose `nextCheckAt` has passed
 * (oldest first) and submits a background check for each, keeping only a
 * few waiting at a time so the queue stays short. A claim is a conditional
 * update, so several server processes could share the same database.
 */
export class CheckScheduler {
  readonly #queue: JobQueue;
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false;

  constructor(queue: JobQueue) {
    this.#queue = queue;
  }

  start(intervalMs = 5_000) {
    this.stop();
    this.#timer = setInterval(() => void this.tick(), intervalMs);
    this.#timer.unref();
    void this.tick();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      const active = activeChecks(this.#queue);
      const room = this.#queue.limits.backgroundRunning * 2 - active.size;
      if (room <= 0) return;
      const now = Date.now();
      const due = await db
        .selectFrom("scraper")
        .select(["id", "ownerId", "slug", "checkInterval", "nextCheckAt"])
        .where("nextCheckAt", "is not", null)
        .where("nextCheckAt", "<=", now)
        .orderBy("nextCheckAt", "asc")
        .limit(room + active.size)
        .execute();
      let submitted = 0;
      for (const scraper of due) {
        if (submitted >= room) break;
        if (active.has(scraper.id)) continue;
        // Up to a minute of jitter spreads schedules that were all set at once.
        const next =
          scraper.checkInterval !== null
            ? now + scraper.checkInterval * 60_000 + Math.floor(Math.random() * 60_000)
            : null;
        const claimed = await db
          .updateTable("scraper")
          .set({ nextCheckAt: next })
          .where("id", "=", scraper.id)
          .where("nextCheckAt", "=", scraper.nextCheckAt)
          .executeTakeFirst();
        if (Number(claimed.numUpdatedRows) !== 1) continue;
        try {
          this.#queue.submit(
            "scraper-check",
            { scraperId: scraper.id, trigger: "schedule" } satisfies ScraperCheckInput,
            { userId: scraper.ownerId, label: scraper.slug, background: true },
          );
          submitted++;
        } catch {
          // The queue is full: put the claim back for the next tick.
          await db
            .updateTable("scraper")
            .set({ nextCheckAt: scraper.nextCheckAt })
            .where("id", "=", scraper.id)
            .execute();
          break;
        }
      }
    } catch (error) {
      console.error("[scrape-weaver] Check scheduler tick failed:", error);
    } finally {
      this.#ticking = false;
    }
  }
}

/** Marks every scraper of `ownerId` due now (Check all); the scheduler works through them. */
export async function checkAllNow(ownerId: string): Promise<number> {
  const result = await db
    .updateTable("scraper")
    .set({ nextCheckAt: Date.now() })
    .where("ownerId", "=", ownerId)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}
