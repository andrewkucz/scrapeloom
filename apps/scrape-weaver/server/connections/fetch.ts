/**
 * The fetch connections use: through egress (per-host limits), refusing loopback, private and
 * link-local hosts so a connection can't be pointed at Scrape Weaver's own network.
 * `SCRAPE_WEAVER_ALLOW_PRIVATE_HOSTS=1` lifts that, for trying sites on your own machine.
 *
 * Host names are checked as written; a public name that resolves to a private address isn't
 * caught here (put Scrape Weaver on a network that can't reach anything private if that matters).
 */
import type { FetchLike } from "@scrapeloom/sites";
import { isPrivateHost } from "@scrapeloom/sites";
import { ApiError } from "../api-error.ts";
import { egressFetch } from "../egress.ts";

export function privateHostsAllowed(): boolean {
  return process.env.SCRAPE_WEAVER_ALLOW_PRIVATE_HOSTS === "1";
}

/** Why `url` can't be fetched for a connection, or null. */
export function hostRefusal(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Not a URL";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "Only http and https URLs can be fetched";
  }
  if (!privateHostsAllowed() && isPrivateHost(parsed.hostname)) {
    return `${parsed.hostname} is a private or local address`;
  }
  return null;
}

/** `fetch` through egress that refuses private hosts (redirect hops included). */
export function guardedFetch(context: { signal?: AbortSignal } = {}): FetchLike {
  const base = egressFetch(context);
  return (input, init) => {
    const refused = hostRefusal(input);
    if (refused) return Promise.reject(new ApiError(400, "OUTSIDE_DOMAINS", refused));
    return base(input, init);
  };
}
