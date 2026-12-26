/**
 * Counting semaphores: a fixed number of slots, and a FIFO line of waiters.
 * Waiters always go before `tryAcquire()`, so work that is already running
 * (an AI job's sub-steps, say) finishes before new work starts.
 */
export class Semaphore {
  #inUse = 0;
  #waiters: { resolve: () => void; reject: (reason: unknown) => void }[] = [];
  readonly capacity: number;
  /** Called whenever a slot frees up without a waiter taking it. */
  onFree: (() => void) | undefined;

  constructor(capacity: number) {
    this.capacity = Math.max(1, Math.floor(capacity));
  }

  get inUse(): number {
    return this.#inUse;
  }
  get waiting(): number {
    return this.#waiters.length;
  }
  get idle(): boolean {
    return this.#inUse === 0 && this.#waiters.length === 0;
  }

  /** Takes a slot if one is free and nobody is waiting. */
  tryAcquire(): boolean {
    if (this.#waiters.length > 0 || this.#inUse >= this.capacity) return false;
    this.#inUse++;
    return true;
  }

  /** Waits for a slot. Rejects with the signal's reason if it aborts first. */
  acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.tryAcquire()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        reject,
      };
      const onAbort = () => {
        const index = this.#waiters.indexOf(waiter);
        if (index !== -1) this.#waiters.splice(index, 1);
        reject(signal!.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#waiters.push(waiter);
    });
  }

  /** Hands the slot to the next waiter, or frees it. */
  release(): void {
    const next = this.#waiters.shift();
    if (next) {
      next.resolve();
      return;
    }
    this.#inUse = Math.max(0, this.#inUse - 1);
    this.onFree?.();
  }

  /** Runs `fn` while holding a slot. */
  async use<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

/** One semaphore per key (a host, a proxy, ...), created on demand and dropped when idle. */
export class KeyedSemaphore {
  readonly #byKey = new Map<string, Semaphore>();
  readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  async acquire(key: string, signal?: AbortSignal): Promise<() => void> {
    let semaphore = this.#byKey.get(key);
    if (!semaphore) {
      semaphore = new Semaphore(this.capacity);
      this.#byKey.set(key, semaphore);
    }
    await semaphore.acquire(signal);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      semaphore.release();
      if (semaphore.idle && this.#byKey.get(key) === semaphore) this.#byKey.delete(key);
    };
  }

  /** Keys with requests in flight or waiting, for the status page. */
  get busy(): { key: string; inUse: number; waiting: number }[] {
    return [...this.#byKey].map(([key, s]) => ({ key, inUse: s.inUse, waiting: s.waiting }));
  }
}
