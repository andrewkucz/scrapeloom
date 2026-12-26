import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { JobQueue, QueueError, type QueueLimits } from "../server/jobs/queue.ts";
import { KeyedSemaphore, Semaphore } from "../server/jobs/semaphore.ts";
import type { JobEvent } from "../server/types.ts";

const LIMITS: QueueLimits = {
  pools: { fetch: 2, browser: 1, llm: 1 },
  perUserRunning: 2,
  perUserQueued: 5,
  maxQueued: 50,
  backgroundRunning: 1,
  orphanGraceMs: 1_000,
  retainMs: 60_000,
};

/** A handler whose runs finish only when the test says so. */
function gate() {
  const runs: { input: unknown; signal: AbortSignal; finish: (value?: object) => void }[] = [];
  const handler = {
    pool: "fetch" as const,
    timeoutMs: 10_000,
    run: (input: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise<object>((resolve, reject) => {
        runs.push({ input, signal, finish: (value = { value: input }) => resolve(value) });
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  };
  return { handler, runs };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let queue: JobQueue;
afterEach(() => {
  queue?.close();
  vi.useRealTimers();
});

function watch(id: string, userId: string) {
  const events: JobEvent[] = [];
  queue.subscribe(id, userId, (event) => events.push(event));
  return events;
}

describe("JobQueue", () => {
  it("runs at most `pool` jobs at once and starts the next when one finishes", async () => {
    queue = new JobQueue(LIMITS);
    const { handler, runs } = gate();
    queue.register("run", handler);
    const a = queue.submit("run", "a", { userId: "u1" });
    const b = queue.submit("run", "b", { userId: "u2" });
    const c = queue.submit("run", "c", { userId: "u3" });
    watch(a.id, "u1");
    const cEvents = watch(c.id, "u3");
    await tick();
    expect(runs.map((r) => r.input)).toEqual(["a", "b"]);
    expect(queue.get(c.id, "u3")).toMatchObject({ state: "queued", position: 0 });

    runs[0]!.finish();
    await tick();
    expect(runs.map((r) => r.input)).toEqual(["a", "b", "c"]);
    runs[2]!.finish({ answer: 42 });
    await tick();
    const done = cEvents.find((e) => e.type === "done");
    expect(done).toMatchObject({ type: "done", outcome: { ok: true, answer: 42 } });
    expect(queue.get(b.id, "u2")?.state).toBe("running");
  });

  it("caps running jobs per user and gives free slots to the user with fewest running", async () => {
    queue = new JobQueue({ ...LIMITS, pools: { ...LIMITS.pools, fetch: 3 }, perUserRunning: 2 });
    const { handler, runs } = gate();
    queue.register("run", handler);
    for (const input of ["a1", "a2", "a3", "a4"]) queue.submit("run", input, { userId: "a" });
    queue.submit("run", "b1", { userId: "b" });
    await tick();
    // a is capped at 2; the third slot goes to b even though a's jobs came first.
    expect(runs.map((r) => r.input)).toEqual(["a1", "a2", "b1"]);
    runs[2]!.finish();
    await tick();
    expect(runs.map((r) => r.input)).toEqual(["a1", "a2", "b1"]);
    runs[0]!.finish();
    await tick();
    expect(runs.map((r) => r.input)).toEqual(["a1", "a2", "b1", "a3"]);
  });

  it("turns jobs away past the per-user and global limits", () => {
    queue = new JobQueue({ ...LIMITS, perUserQueued: 2, maxQueued: 3 });
    queue.register("run", gate().handler);
    queue.submit("run", 1, { userId: "u" });
    queue.submit("run", 2, { userId: "u" });
    expect(() => queue.submit("run", 3, { userId: "u" })).toThrow(
      expect.objectContaining({ code: "QUEUE_FULL", status: 429 }),
    );
    // Two run (fetch pool is 2), the rest wait: 3 waiting fills the queue.
    for (const user of ["v", "w", "x"]) queue.submit("run", 0, { userId: user });
    expect(() => queue.submit("run", 0, { userId: "y" })).toThrow(QueueError);
  });

  it("cancels waiting and running jobs", async () => {
    queue = new JobQueue({ ...LIMITS, pools: { ...LIMITS.pools, fetch: 1 } });
    const { handler, runs } = gate();
    queue.register("run", handler);
    const a = queue.submit("run", "a", { userId: "u" });
    const b = queue.submit("run", "b", { userId: "v" });
    const aEvents = watch(a.id, "u");
    const bEvents = watch(b.id, "v");
    await tick();

    expect(queue.cancel(b.id, "someone-else")).toBe(false);
    expect(queue.cancel(b.id, "v")).toBe(true);
    expect(bEvents.at(-1)).toMatchObject({
      type: "done",
      outcome: { ok: false, error: { code: "CANCELLED" } },
    });

    queue.cancel(a.id, "u");
    await tick();
    expect(runs[0]!.signal.aborted).toBe(true);
    expect(aEvents.at(-1)).toMatchObject({ type: "done", job: { state: "cancelled" } });
  });

  it("cancels an interactive job nobody watches, but not a background one", async () => {
    vi.useFakeTimers();
    queue = new JobQueue(LIMITS);
    const { handler } = gate();
    queue.register("run", handler);
    const lonely = queue.submit("run", "x", { userId: "u" });
    const background = queue.submit("run", "y", { userId: "u", background: true });
    const watched = queue.submit("run", "z", { userId: "v" });
    const unsubscribe = queue.subscribe(watched.id, "v", () => {})!;
    await vi.advanceTimersByTimeAsync(1_500);
    expect(queue.get(lonely.id, "u")?.state).toBe("cancelled");
    expect(queue.get(watched.id, "v")?.state).not.toBe("cancelled");
    expect(queue.get(background.id, "u")?.state).not.toBe("cancelled");

    unsubscribe();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(queue.get(watched.id, "v")?.state).toBe("cancelled");
  });

  it("fails a job that runs past its time limit", async () => {
    queue = new JobQueue(LIMITS);
    queue.register("run", {
      pool: "fetch",
      timeoutMs: 20,
      run: (_input, { signal }) =>
        new Promise<object>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        ),
    });
    const job = queue.submit("run", null, { userId: "u" });
    const outcome = await queue.wait(job.id);
    expect(outcome).toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
  });

  it("replays progress to late subscribers and reports failures as errors", async () => {
    queue = new JobQueue(LIMITS);
    queue.register("run", {
      pool: "fetch",
      timeoutMs: 1_000,
      run: async (_input, { progress }) => {
        progress("Step one");
        progress("Step two", { n: 2 });
        throw new Error("nope");
      },
    });
    const job = queue.submit("run", null, { userId: "u" });
    await queue.wait(job.id);
    const events = watch(job.id, "u");
    expect(events.map((e) => e.type)).toEqual(["job", "progress", "progress", "done"]);
    expect(events[2]).toMatchObject({ message: "Step two", data: { n: 2 } });
    expect(events[3]).toMatchObject({ outcome: { ok: false, error: { message: "nope" } } });
  });

  it("lets a running job borrow another pool's slot ahead of new jobs", async () => {
    queue = new JobQueue(LIMITS);
    const browser = gate();
    queue.register("network", { ...browser.handler, pool: "browser" });
    let borrowed = false;
    queue.register("generate", {
      pool: "llm",
      timeoutMs: 5_000,
      run: async (_input, { use }) => {
        await use("browser", async () => {
          borrowed = true;
          return null;
        });
        return {};
      },
    });
    const first = queue.submit("network", "first", { userId: "u" });
    await tick();
    const ai = queue.submit("generate", null, { userId: "v" });
    queue.submit("network", "second", { userId: "w" });
    await tick();
    expect(borrowed).toBe(false);
    browser.runs[0]!.finish();
    await queue.wait(first.id);
    await queue.wait(ai.id);
    expect(borrowed).toBe(true);
    // The waiting network job starts only after the AI job's sub-step.
    await tick();
    expect(browser.runs.map((r) => r.input)).toEqual(["first", "second"]);
  });
});

describe("semaphores", () => {
  it("serves waiters in order and honours abort", async () => {
    const semaphore = new Semaphore(1);
    expect(semaphore.tryAcquire()).toBe(true);
    const order: string[] = [];
    const controller = new AbortController();
    const a = semaphore.acquire().then(() => order.push("a"));
    const b = semaphore.acquire(controller.signal).catch(() => order.push("b aborted"));
    const c = semaphore.acquire().then(() => order.push("c"));
    controller.abort();
    semaphore.release();
    await a;
    semaphore.release();
    await Promise.all([b, c]);
    expect(order).toEqual(["b aborted", "a", "c"]);
  });

  it("limits per key and forgets idle keys", async () => {
    const perHost = new KeyedSemaphore(1);
    const releaseA = await perHost.acquire("a.example");
    const releaseB = await perHost.acquire("b.example");
    let second = false;
    const waiting = perHost.acquire("a.example").then((release) => {
      second = true;
      return release;
    });
    await tick();
    expect(second).toBe(false);
    releaseA();
    (await waiting)();
    releaseB();
    expect(perHost.busy).toEqual([]);
  });
});
