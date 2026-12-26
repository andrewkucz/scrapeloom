/**
 * A `fetch` that sends an OAuth access token to an app's API domains only. Redirects are
 * followed by hand so the token never goes along to another host: inside the domains the next
 * hop gets it again; outside them the redirect is either handed back (`offDomain: "return"`,
 * the proxy) or followed without the token (`"follow"`, scraper runs).
 */
import { type FetchLike, urlInDomains } from "@scrapeloom/sites";
import { hostRefusal } from "./fetch.ts";

const MAX_REDIRECTS = 5;

export function bearerFetch(opts: {
  accessToken: string;
  domains: string[];
  base: FetchLike;
  offDomain: "return" | "follow";
}): { fetch: FetchLike; readonly url: string | null } {
  let lastUrl: string | null = null;
  const fetchFn: FetchLike = async (input, init = {}) => {
    let url = typeof input === "string" ? input : String(input);
    let method = (init.method ?? "GET").toUpperCase();
    let body = init.body;
    for (let hop = 0; ; hop++) {
      const inside = urlInDomains(url, opts.domains);
      const headers = new Headers(init.headers);
      if (inside) headers.set("authorization", `Bearer ${opts.accessToken}`);
      else headers.delete("authorization");
      if (body === undefined || body === null) headers.delete("content-type");
      const res = await opts.base(url, { ...init, method, headers, body, redirect: "manual" });
      lastUrl = url;
      const location = res.headers.get("location");
      if (init.redirect === "manual" || res.status < 300 || res.status >= 400 || !location) {
        return res;
      }
      const next = new URL(location, url).toString();
      const leaving = !urlInDomains(next, opts.domains);
      if (hop >= MAX_REDIRECTS || hostRefusal(next) || (leaving && opts.offDomain === "return")) {
        return res;
      }
      await res.body?.cancel().catch(() => {});
      if (
        res.status === 303 ||
        ((res.status === 301 || res.status === 302) && method !== "GET" && method !== "HEAD")
      ) {
        method = "GET";
        body = undefined;
      }
      url = next;
    }
  };
  return {
    fetch: fetchFn,
    /** The URL of the last response, after redirects. */
    get url() {
      return lastUrl;
    },
  };
}
