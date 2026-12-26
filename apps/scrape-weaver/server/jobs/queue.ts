/**
 * The job queue. Every scrape the server makes (inspect, run, health check,
 * browser capture, AI generation) is a job: the API admits it, the queue
 * starts it when its pool has a free slot, and the client follows it over
 * server-sent events until it settles.
 *
 * - **Pools** bound the expensive resources: plain fetches, browser pages,
 *   and LLM conversations each have their own number of slots.
 * - **Fairness**: each user has a cap on running and on waiting jobs, and a
 *   free slot goes to the waiting job whose owner has the fewest running.
 * - **Background jobs** (scheduled health checks) run at a lower priority
 *   under their own cap, outside the per-user limits.
 * - **Orphans**: an interactive job nobody is watching (the tab closed) is
 *   cancelled after a short grace period, so it stops holding a slot.
 *
 * State lives in this process. That is enough for one server; with several,
 * the queue would move behind the same interface to Postgres (`SKIP LOCKED`)
 * or Redis, with workers in their own processes and events over pub/sub. Job
 * inputs and results are plain JSON for that reason.
 */
import { serializeError } from "../errors.ts";
import type { JobEvent, JobKind, JobSnapshot, JobState, Pool, QueueStats } from "../types.ts";
import { newId } from "../ids.ts";
import { envInt } from "../env.ts";
import { Semaphore } from "./semaphore.ts";

export interface JobContext {
  id: string;
  userId: string;
  /** Aborts on cancel, on the job's time limit, and on shutdown. */
  signal: AbortSignal;
  /** Reports a step, shown live to whoever follows the job. */
  progress: (message: string, data?: unknown) => void;
  /**
   * Runs a sub-step in another pool's slot (an AI job loading a page in the
   * browser, say). Sub-steps wait ahead of new jobs, so started work finishes first.
   */
  use: <T>(pool: Pool, fn: () => Promise<T>) => Promise<T>;
}

export interface JobHandler<I = any, O extends object = object> {
  pool: Pool;
  /** The longest the job may run once started. */
  timeoutMs: number;
  /**
   * Turns a submission away before it is queued (a feature switched off, a
   * daily limit), by throwing a `QueueError`.
   */
  admit?: (input: I, userId: string) => void | Promise<void>;
  run: (input: I, context: JobContext) => Promise<O>;
}

export interface QueueLimits {
  pools: Record<Pool, number>;
  /** Interactive jobs one user may have running at once. */
  perUserRunning: number;
  /** Interactive jobs one user may have waiting or running. */
  perUserQueued: number;
  /** Waiting jobs across everyone, before new ones are turned away. */
  maxQueued: number;
  /** Background jobs running at once, across everyone. */
  backgroundRunning: number;
  /** How long an interactive job may go unwatched before it is cancelled. */
  orphanGraceMs: number;
  /** How long a settled job (and its result) stays readable. */
  retainMs: number;
}

const QUEUE_ERROR_STATUS = {
  QUEUE_FULL: 429,
  LIMIT_REACHED: 429,
  BUSY: 503,
  NOT_CONFIGURED: 503,
  NOT_FOUND: 404,
  UNKNOWN_JOB_KIND: 400,
} as const;

export class QueueError extends Error {
  readonly code: keyof typeof QUEUE_ERROR_STATUS;
  readonly status: (typeof QUEUE_ERROR_STATUS)[QueueError["code"]];
  constructor(code: QueueError["code"], message: string) {
    super(message);
    this.name = "QueueError";
    this.code = code;
    this.status = QUEUE_ERROR_STATUS[code];
  }
}

interface Job {
  id: string;
  kind: JobKind;
  userId: string;
  input: unknown;
  label: string;
  pool: Pool;
  background: boolean;
  priority: number;
  state: JobState;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  controller: AbortController;
  log: { message: string; at: number; data?: unknown }[];
  outcome: ({ ok: true } & object) | { ok: false; error: ReturnType<typeof serializeError> } | null;
  listeners: Set<(event: JobEvent) => void>;
  orphanTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set once a listener has received the outcome. */
  delivered: boolean;
  /** Last position sent, to only notify on change. */
  sentPosition: number | null;
}

const MAX_LOG = 200;

export class JobQueue {
  readonly #handlers: Partial<Record<JobKind, JobHandler>> = {};
  readonly #jobs = new Map<string, Job>();
  readonly #waiting: Job[] = [];
  readonly #pools: Record<Pool, Semaphore>;
  readonly #runningByUser = new Map<string, number>();
  #backgroundRunning = 0;
  readonly limits: QueueLimits;
  readonly #sweeper: ReturnType<typeof setInterval>;
  #closed = false;

  constructor(limits: QueueLimits) {
    this.limits = limits;
    this.#pools = {
      fetch: new Semaphore(limits.pools.fetch),
      browser: new Semaphore(limits.pools.browser),
      llm: new Semaphore(limits.pools.llm),
    };
    for (const pool of Object.values(this.#pools)) pool.onFree = () => this.#pump();
    this.#sweeper = setInterval(() => this.#sweep(), 15_000);
    this.#sweeper.unref();
  }

  register<I, O extends object>(kind: JobKind, handler: JobHandler<I, O>): void {
    this.#handlers[kind] = handler as JobHandler;
  }

  has(kind: string): kind is JobKind {
    return kind in this.#handlers;
  }

  /** Runs the kind's admission check, if it has one; throws to refuse. */
  async admit(kind: JobKind, input: unknown, userId: string): Promise<void> {
    await this.#handlers[kind]?.admit?.(input, userId);
  }

  submit(
    kind: JobKind,
    input: unknown,
    options: { userId: string; label?: string; background?: boolean; priority?: number },
  ): JobSnapshot {
    const handler = this.#handlers[kind];
    if (!handler) throw new QueueError("UNKNOWN_JOB_KIND", `Unknown job kind "${kind}".`);
    if (this.#closed) throw new QueueError("BUSY", "Scrape Weaver is shutting down.");
    const background = options.background ?? false;
    if (!background) {
      const mine = [...this.#jobs.values()].filter(
        (job) => job.userId === options.userId && !job.background && isActive(job.state),
      ).length;
      if (mine >= this.limits.perUserQueued) {
        throw new QueueError(
          "QUEUE_FULL",
          `You already have ${mine} jobs waiting or running. Wait for one to finish, or cancel one.`,
        );
      }
    }
    if (this.#waiting.length >= this.limits.maxQueued) {
      throw new QueueError("BUSY", "Scrape Weaver is busy right now. Try again in a minute.");
    }

    const job: Job = {
      id: newId(),
      kind,
      userId: options.userId,
      input,
      label: options.label ?? kind,
      pool: handler.pool,
      background,
      priority: options.priority ?? (background ? -1 : 0),
      state: "queued",
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      controller: new AbortController(),
      log: [],
      outcome: null,
      listeners: new Set(),
      orphanTimer: undefined,
      delivered: false,
      sentPosition: null,
    };
    this.#jobs.set(job.id, job);
    this.#waiting.push(job);
    // Interactive jobs must be picked up by a watcher soon, or they are dropped.
    if (!background) this.#armOrphanTimer(job);
    this.#pump();
    return this.#snapshot(job);
  }

  /** A job, if it exists and belongs to `userId` (background jobs are readable by their owner). */
  get(id: string, userId: string): JobSnapshot | null {
    const job = this.#jobs.get(id);
    return job && job.userId === userId ? this.#snapshot(job) : null;
  }

  /**
   * Follows a job: the listener gets its current state (and step log) at once,
   * then every change, and finally `done` with the outcome. Returns the
   * unsubscribe function, or null when there is no such job.
   */
  subscribe(id: string, userId: string, listener: (event: JobEvent) => void): (() => void) | null {
    const job = this.#jobs.get(id);
    if (!job || job.userId !== userId) return null;
    clearTimeout(job.orphanTimer);
    job.orphanTimer = undefined;
    listener({ type: "job", job: this.#snapshot(job) });
    for (const entry of job.log) listener({ type: "progress", ...entry });
    if (job.outcome) {
      job.delivered = true;
      listener({ type: "done", job: this.#snapshot(job), outcome: job.outcome });
      return () => {};
    }
    job.listeners.add(listener);
    return () => {
      job.listeners.delete(listener);
      if (job.listeners.size === 0 && isActive(job.state) && !job.background) {
        this.#armOrphanTimer(job);
      }
    };
  }

  /** Cancels a job of `userId`. Returns false when there is no such job. */
  cancel(id: string, userId: string, reason = "Cancelled."): boolean {
    const job = this.#jobs.get(id);
    if (!job || job.userId !== userId) return false;
    this.#cancel(job, reason);
    return true;
  }

  /** Waits for a job to settle and returns its outcome (for server-side callers). */
  wait(id: string): Promise<NonNullable<Job["outcome"]>> {
    const job = this.#jobs.get(id);
    if (!job) return Promise.reject(new QueueError("NOT_FOUND", "No such job."));
    if (job.outcome) return Promise.resolve(job.outcome);
    return new Promise((resolve) => {
      const listener = (event: JobEvent) => {
        if (event.type === "done") {
          job.listeners.delete(listener);
          resolve(event.outcome as NonNullable<Job["outcome"]>);
        }
      };
      job.listeners.add(listener);
    });
  }

  stats(userId: string): QueueStats {
    const pools = {} as QueueStats["pools"];
    for (const [name, semaphore] of Object.entries(this.#pools) as [Pool, Semaphore][]) {
      pools[name] = {
        capacity: semaphore.capacity,
        running: semaphore.inUse,
        waiting: this.#waiting.filter((job) => job.pool === name).length + semaphore.waiting,
      };
    }
    const mine = [...this.#jobs.values()]
      .filter((job) => job.userId === userId && isActive(job.state))
      .map((job) => this.#snapshot(job));
    return {
      pools,
      mine,
      limits: {
        perUserRunning: this.limits.perUserRunning,
        perUserQueued: this.limits.perUserQueued,
      },
    };
  }

  /** Active background jobs of a kind, e.g. to avoid scheduling the same check twice. */
  activeBackground(kind: JobKind): { input: unknown; state: JobState }[] {
    return [...this.#jobs.values()]
      .filter((job) => job.kind === kind && job.background && isActive(job.state))
      .map((job) => ({ input: job.input, state: job.state }));
  }

  /** Cancels everything (shutdown). */
  close(): void {
    this.#closed = true;
    clearInterval(this.#sweeper);
    for (const job of this.#jobs.values()) this.#cancel(job, "Scrape Weaver is shutting down.");
  }

  // ---------------------------------------------------------------------------

  #armOrphanTimer(job: Job) {
    clearTimeout(job.orphanTimer);
    job.orphanTimer = setTimeout(() => {
      if (job.listeners.size === 0 && isActive(job.state)) {
        this.#cancel(job, "Nobody was waiting for the result any more.");
      }
    }, this.limits.orphanGraceMs);
    job.orphanTimer.unref?.();
  }

  #cancel(job: Job, reason: string) {
    if (!isActive(job.state)) return;
    if (job.state === "queued") {
      this.#removeWaiting(job);
      this.#settle(job, "cancelled", {
        ok: false,
        error: { name: "JobCancelled", code: "CANCELLED", message: reason },
      });
      this.#pump();
      return;
    }
    // Running: the handler sees the abort and settles (as cancelled) shortly.
    job.controller.abort(new JobCancelledError(reason));
  }

  #removeWaiting(job: Job) {
    const index = this.#waiting.indexOf(job);
    if (index !== -1) this.#waiting.splice(index, 1);
  }

  /** Starts every waiting job that can start now, fairest first. */
  #pump() {
    if (this.#closed) return;
    let started = true;
    while (started) {
      started = false;
      let best: Job | undefined;
      let bestKey: [number, number, number] | undefined;
      const full = new Set<Pool>();
      for (const job of this.#waiting) {
        if (full.has(job.pool)) continue;
        const running = this.#runningByUser.get(job.userId) ?? 0;
        if (
          job.background
            ? this.#backgroundRunning >= this.limits.backgroundRunning
            : running >= this.limits.perUserRunning
        ) {
          continue;
        }
        const pool = this.#pools[job.pool];
        if (pool.waiting > 0 || pool.inUse >= pool.capacity) {
          full.add(job.pool);
          continue;
        }
        // Higher priority first, then the owner with the fewest running, then the oldest.
        const key: [number, number, number] = [
          -job.priority,
          job.background ? 0 : running,
          job.createdAt,
        ];
        if (!bestKey || compareKeys(key, bestKey) < 0) {
          best = job;
          bestKey = key;
        }
      }
      if (best && this.#pools[best.pool].tryAcquire()) {
        this.#start(best);
        started = true;
      }
    }
    this.#notifyPositions();
  }

  #start(job: Job) {
    const handler = this.#handlers[job.kind]!;
    this.#removeWaiting(job);
    job.state = "running";
    job.startedAt = Date.now();
    if (job.background) this.#backgroundRunning++;
    else this.#runningByUser.set(job.userId, (this.#runningByUser.get(job.userId) ?? 0) + 1);
    this.#emit(job, { type: "job", job: this.#snapshot(job) });

    const timeout = AbortSignal.timeout(handler.timeoutMs);
    const signal = AbortSignal.any([job.controller.signal, timeout]);
    const context: JobContext = {
      id: job.id,
      userId: job.userId,
      signal,
      progress: (message, data) => {
        const entry = { message, at: Date.now(), ...(data !== undefined ? { data } : {}) };
        job.log.push(entry);
        if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
        this.#emit(job, { type: "progress", ...entry });
      },
      use: (pool, fn) => this.#pools[pool].use(fn, signal),
    };

    let settled = false;
    const finish = (state: JobState, outcome: NonNullable<Job["outcome"]>) => {
      if (settled) return;
      settled = true;
      if (job.background) this.#backgroundRunning--;
      else {
        const left = (this.#runningByUser.get(job.userId) ?? 1) - 1;
        if (left > 0) this.#runningByUser.set(job.userId, left);
        else this.#runningByUser.delete(job.userId);
      }
      this.#settle(job, state, outcome);
      // Releasing the slot pumps the queue (through `onFree`) unless a waiter took it.
      this.#pools[job.pool].release();
      this.#pump();
    };

    Promise.resolve()
      .then(() => handler.run(job.input, context))
      .then((result) => {
        if (job.controller.signal.aborted) throw job.controller.signal.reason;
        finish("succeeded", { ok: true, ...result });
      })
      .catch((error: unknown) => {
        if (job.controller.signal.aborted) {
          const reason = job.controller.signal.reason;
          finish("cancelled", {
            ok: false,
            error: {
              name: "JobCancelled",
              code: "CANCELLED",
              message: reason instanceof Error ? reason.message : "Cancelled.",
            },
          });
        } else if (timeout.aborted) {
          finish("failed", {
            ok: false,
            error: {
              name: "TimeoutError",
              code: "TIMEOUT",
              message: `Stopped after ${Math.round(handler.timeoutMs / 1000)} seconds, the limit for this kind of job.`,
            },
          });
        } else {
          finish("failed", { ok: false, error: serializeError(error) });
        }
      });
  }

  #settle(job: Job, state: JobState, outcome: NonNullable<Job["outcome"]>) {
    clearTimeout(job.orphanTimer);
    job.orphanTimer = undefined;
    job.state = state;
    job.finishedAt = Date.now();
    job.outcome = outcome;
    if (job.listeners.size > 0) job.delivered = true;
    this.#emit(job, { type: "done", job: this.#snapshot(job), outcome });
    job.listeners.clear();
  }

  #emit(job: Job, event: JobEvent) {
    for (const listener of job.listeners) {
      try {
        listener(event);
      } catch {
        // A broken listener (closed stream) must not stop the job.
      }
    }
  }

  #position(job: Job): number | null {
    if (job.state !== "queued") return null;
    let ahead = 0;
    for (const other of this.#waiting) {
      if (other === job || other.pool !== job.pool) continue;
      if (
        other.priority > job.priority ||
        (other.priority === job.priority && other.createdAt <= job.createdAt)
      ) {
        ahead++;
      }
    }
    return ahead;
  }

  #notifyPositions() {
    for (const job of this.#waiting) {
      const position = this.#position(job);
      if (position !== job.sentPosition && job.listeners.size > 0) {
        job.sentPosition = position;
        this.#emit(job, { type: "job", job: this.#snapshot(job) });
      }
    }
  }

  #snapshot(job: Job): JobSnapshot {
    return {
      id: job.id,
      kind: job.kind,
      label: job.label,
      state: job.state,
      pool: job.pool,
      background: job.background,
      position: this.#position(job),
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      lastProgress: job.log.at(-1)?.message ?? null,
    };
  }

  /** Forgets settled jobs once their result has been read, or after `retainMs`. */
  #sweep() {
    const now = Date.now();
    for (const [id, job] of this.#jobs) {
      if (job.finishedAt === null) continue;
      const keep = job.delivered ? 10_000 : this.limits.retainMs;
      if (now - job.finishedAt > keep) this.#jobs.delete(id);
    }
  }
}

export class JobCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobCancelled";
  }
}

const isActive = (state: JobState) => state === "queued" || state === "running";

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** Limits from the environment (see `.env.example`). */
export function limitsFromEnv(): QueueLimits {
  return {
    pools: {
      fetch: envInt("SCRAPE_WEAVER_FETCH_CONCURRENCY", 8),
      browser: envInt("SCRAPE_WEAVER_BROWSER_CONCURRENCY", 2),
      llm: envInt("SCRAPE_WEAVER_AI_CONCURRENCY", 2),
    },
    perUserRunning: envInt("SCRAPE_WEAVER_USER_RUNNING", 3),
    perUserQueued: envInt("SCRAPE_WEAVER_USER_QUEUED", 12),
    maxQueued: envInt("SCRAPE_WEAVER_MAX_QUEUED", 200),
    backgroundRunning: envInt("SCRAPE_WEAVER_BACKGROUND_RUNNING", 2),
    orphanGraceMs: 15_000,
    retainMs: 5 * 60_000,
  };
}
