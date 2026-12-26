/**
 * Domain rules for sites. A site is a set of domains: each one covers itself and its
 * subdomains, the way a cookie's `Domain` attribute does. Credentials are only typed, sessions
 * only sent and server navigation only allowed inside a site's domains.
 */

/** Lower-cased, without a leading dot or `www.`. */
export function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^\.+/, "")
    .replace(/^www\./, "")
    .replace(/\.+$/, "");
}

/** True when `host` is one of `domains` or a subdomain of one. */
export function hostInDomains(host: string, domains: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.+$/, "");
  return domains.some((d) => {
    const n = normalizeDomain(d);
    return n.length > 0 && (h === n || h.endsWith(`.${n}`));
  });
}

/** True when `url` is http(s) and its host is inside `domains`. */
export function urlInDomains(url: string, domains: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (u.protocol === "https:" || u.protocol === "http:") && hostInDomains(u.hostname, domains);
}

/** The domain a site starts with, from its start URL: the host without `www.`. */
export function domainFromUrl(url: string): string {
  return normalizeDomain(new URL(url).hostname);
}

/** IPv4 ranges that aren't the public internet: [first octets as a number, prefix length]. */
const PRIVATE_V4: [number, number][] = [
  [0x00000000, 8], // "this network"
  [0x0a000000, 8], // private
  [0x64400000, 10], // carrier-grade NAT
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local (cloud metadata)
  [0xac100000, 12], // private
  [0xc0000000, 24], // IETF protocol assignments
  [0xc0000200, 24], // documentation
  [0xc0a80000, 16], // private
  [0xc6120000, 15], // benchmarking
  [0xc6336400, 24], // documentation
  [0xcb007100, 24], // documentation
  [0xe0000000, 4], // multicast
  [0xf0000000, 4], // reserved, broadcast
];

function v4Private(n: number): boolean {
  return PRIVATE_V4.some(([base, bits]) => n >>> (32 - bits) === base >>> (32 - bits));
}

/** A dotted IPv4 address as a number, or null. */
function parseV4(host: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

/** An IPv6 address as eight 16-bit groups, or null. */
function parseV6(host: string): number[] | null {
  let h = host;
  const tail: number[] = [];
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h);
  if (dotted) {
    const v4 = parseV4(dotted[2]!);
    if (v4 === null) return null;
    tail.push(v4 >>> 16, v4 & 0xffff);
    h = dotted[1]!.endsWith("::") ? dotted[1]! : dotted[1]!.slice(0, -1);
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const group = (s: string) => (s ? s.split(":") : []);
  const head = group(halves[0]!);
  const rest = halves.length === 2 ? group(halves[1]!) : [];
  const missing = 8 - tail.length - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const groups = all.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? Number.parseInt(g, 16) : NaN));
  if (groups.some(Number.isNaN)) return null;
  return [...groups, ...tail];
}

function v6Private(g: number[]): boolean {
  const [a, b, c, d, e, f, x, y] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const v4 = ((x << 16) | y) >>> 0;
  const zeroTo = (n: number) => g.slice(0, n).every((v) => v === 0);
  if (zeroTo(8)) return true; // ::
  if (zeroTo(7) && y === 1) return true; // ::1
  if (zeroTo(5) && f === 0xffff) return v4Private(v4); // ::ffff:a.b.c.d (IPv4-mapped)
  if (zeroTo(4) && e === 0xffff && f === 0) return v4Private(v4); // ::ffff:0:a.b.c.d
  if (zeroTo(6)) return true; // ::a.b.c.d (IPv4-compatible, deprecated: never public)
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return v4Private(v4); // NAT64
  if (a === 0x64 && b === 0xff9b && c === 1) return true; // local-use NAT64
  if (a === 0x2002) return v4Private(((b << 16) | c) >>> 0); // 6to4
  if (a === 0x2001 && b === 0) return v4Private(~v4 >>> 0); // Teredo: the client's IPv4, inverted
  if (a === 0x0100 && b === 0 && c === 0 && d === 0) return true; // discard
  if ((a & 0xfe00) === 0xfc00) return true; // unique local
  if ((a & 0xffc0) === 0xfe80 || (a & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((a & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** A host as the URL parser writes it: IPv4 in any notation becomes dotted, IPv6 compressed. */
function canonicalHost(host: string): string {
  const h = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  try {
    return new URL(`http://${h.includes(":") ? `[${h}]` : h}/`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return h;
  }
}

const PRIVATE_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home.arpa",
  ".localdomain",
];

/**
 * Loopback, private, link-local, multicast and reserved addresses (also IPv4 written as IPv6:
 * mapped, NAT64, 6to4, Teredo), and names that only resolve inside a network (`localhost`,
 * `.local`, `.internal`, single-label names like `router`). The bridge refuses to open them for
 * the server by default, and the server refuses to proxy to them, so neither can be used to
 * reach the owner's home network or the server's own. This checks the name as written; a
 * public name that resolves to a private address needs a DNS check too.
 */
export function isPrivateHost(host: string): boolean {
  const h = canonicalHost(host);
  if (!h) return true;
  const v4 = parseV4(h);
  if (v4 !== null) return v4Private(v4);
  if (h.includes(":")) {
    const groups = parseV6(h);
    return groups ? v6Private(groups) : true;
  }
  if (h === "localhost" || PRIVATE_SUFFIXES.some((s) => h.endsWith(s))) return true;
  // A name without a dot resolves through the local network's search domains.
  return !h.includes(".");
}
