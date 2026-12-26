/**
 * Egress: every request Scrape Weaver makes to other sites goes through here,
 * whether it is a plain fetch (inspect, runs, checks) or a browser page
 * (network capture, previews).
 *
 * Today it limits how many requests run at once per host, so one user's
 * "check all", or an AI job trying definitions, can't hammer a single site.
 * It is also where outbound proxies plug in (see `ProxyProvider`).
 *
 * Proxies (not implemented yet), planned:
 * - A `ProxyProvider` picks a route per request: direct, one fixed proxy, or
 *   a pool that rotates. It sees the target host, the job, and the attempt,
 *   so it can keep one exit IP for a whole job (sessions stay consistent) and
 *   switch after a block.
 * - Fetches get the route as an undici `ProxyAgent` dispatcher (pooled per
 *   route); browser pages get it as Playwright's per-context `proxy` option.
 * - Rotation on failure: when a response looks blocked (`BOT_PROTECTION`,
 *   403, 429), the job retries a bounded number of times on another route.
 * - Per-route concurrency uses the same keyed semaphore as per-host limits.
 * - Job inputs would carry `network: { proxy: "none" | "auto" | "<pool>" }`.
 */
import type { FetchLike } from "@scrapeloom/core";
import type { BrowserContextOptions } from "playwright";
import { envInt } from "./env.ts";
import { KeyedSemaphore } from "./jobs/semaphore.ts";

/** Where a request leaves from. Only `direct` exists for now. */
export interface EgressRoute {
  id: "direct" | (string & {});
}

/** Chooses the route for a request: the seam for proxy pools (today every request is direct). */
export interface ProxyProvider {
  route(target: URL, context: { jobId?: string; attempt: number }): EgressRoute;
}

/** Requests in flight to one host, across every job. */
const perHost = new KeyedSemaphore(envInt("SCRAPE_WEAVER_PER_HOST_CONCURRENCY", 4));

const hostOf = (input: string) => {
  try {
    return new URL(input).host.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * A `fetch` for ScrapeLoom that waits its turn per host. The slot is held
 * until the response headers arrive, which is when a polite crawler would
 * open the next connection.
 */
export function egressFetch(context: { signal?: AbortSignal } = {}): FetchLike {
  return async (input, init) => {
    const signal = init?.signal ?? context.signal;
    const host = hostOf(input);
    const release = host ? await perHost.acquire(host, signal ?? undefined) : () => {};
    try {
      return await globalThis.fetch(input, init);
    } finally {
      release();
    }
  };
}

/** Holds a per-host slot while a browser loads a page from `url`. */
export async function withHostSlot<T>(
  url: string,
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const host = hostOf(url);
  const release = host ? await perHost.acquire(host, signal) : () => {};
  try {
    return await fn();
  } finally {
    release();
  }
}

/** Browser-context options for loading `url` (a proxy, once routes exist). */
export function browserContextOptions(_url: string): Pick<BrowserContextOptions, "proxy"> {
  return {};
}

/** Hosts with requests in flight or waiting, for the status view. */
export function egressStatus() {
  return { perHostLimit: perHost.capacity, hosts: perHost.busy };
}
