/**
 * The client's address, for rate limits.
 *
 * Behind a reverse proxy, set `SCRAPE_WEAVER_IP_HEADER` to the header it adds (for example
 * `x-forwarded-for`). A client can send that header too, and proxies append to it, so the
 * entries on the left are whatever the client wrote. The address is read from the right: the
 * last entry, which the proxy nearest Scrape Weaver appended, or with `SCRAPE_WEAVER_IP_HOPS=N`
 * (N trusted proxies in a row, say a CDN in front of Traefik) the N-th from the right. Without
 * the header (or with fewer entries than hops), the socket's address. better-auth's own rate
 * limits read the same header (`auth.ts`).
 *
 * Limits count IPv6 addresses by /64 (`addressGroup`): one host usually has a whole /64.
 */
import type { Context } from "hono";
import { envInt } from "./env.ts";

function socketAddress(c: Context): string {
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  return incoming?.socket?.remoteAddress ?? "unknown";
}

/** An address as a proxy may write it: without brackets, a port, or an IPv6 zone. */
function bareAddress(value: string): string {
  let v = value.trim().replace(/^"|"$/g, "");
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracketed) v = bracketed[1]!;
  // `1.2.3.4:5678` (some proxies add the port); an IPv6 address has more than one colon.
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) v = v.slice(0, v.lastIndexOf(":"));
  return v.replace(/%.*$/, "").toLowerCase();
}

export function clientIp(c: Context): string {
  const header = process.env.SCRAPE_WEAVER_IP_HEADER?.trim().toLowerCase();
  if (header) {
    const entries = (c.req.header(header) ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const hops = Math.max(1, envInt("SCRAPE_WEAVER_IP_HOPS", 1));
    const value = entries[entries.length - hops];
    if (value) return bareAddress(value).slice(0, 100);
  }
  return bareAddress(socketAddress(c)).slice(0, 100);
}

/** The eight 16-bit groups of an IPv6 address, or null when it isn't one. */
function ipv6Groups(address: string): number[] | null {
  if (!address.includes(":")) return null;
  let text = address;
  // An IPv4 tail (`::ffff:1.2.3.4`) is two groups.
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(":") : []);
  const head = parse(halves[0]!);
  const tail = halves.length === 2 ? parse(halves[1]!) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const numbers = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? Number.parseInt(g, 16) : NaN));
  return numbers.some(Number.isNaN) ? null : numbers;
}

/**
 * The key an address counts under for rate limits: IPv4 addresses as they are (an IPv4-mapped
 * IPv6 address as its IPv4 address), IPv6 addresses by their /64.
 */
export function addressGroup(address: string): string {
  const groups = ipv6Groups(address);
  if (!groups) return address;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}
