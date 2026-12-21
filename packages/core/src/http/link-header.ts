/**
 * HTTP `Link` header parsing (RFC 8288, Web Linking), following the
 * algorithm in its Appendix B: several links per header (comma-separated,
 * also when several `Link` headers were combined), parameters as tokens or
 * quoted strings (commas and semicolons inside quotes are data), `rel` with
 * several space-separated relation types, the first occurrence of a
 * parameter winning, `title*` (RFC 8187) decoded, and target and `anchor`
 * URIs resolved against the response URL.
 */

/** A parsed `Link` header link. The shape matches page `<link>` elements (`PageLink`). */
export interface WebLink {
  /** Target URI, resolved against the base URL. */
  href: string;
  /** Relation types, lowercased. Links without a `rel` are dropped (RFC 8288 Appendix B.2). */
  rel: string[];
  type?: string;
  /** `title`, or the decoded `title*` when present (it takes precedence). */
  title?: string;
  hreflang?: string;
  media?: string;
  /** The link context, when it is not the response's own URL (resolved). */
  anchor?: string;
}

/**
 * Parses a `Link` header value. Malformed links are skipped (parsing resumes
 * at the next link); a target that does not resolve against `baseUrl` is
 * dropped. Never throws.
 */
export function parseLinkHeader(header: string | null | undefined, baseUrl?: string): WebLink[] {
  if (!header) return [];
  const value: string = header;
  const links: WebLink[] = [];
  let index = 0;
  const length = value.length;
  const skipWhitespace = () => {
    while (index < length && /[ \t]/.test(value[index]!)) index++;
  };
  /** Skips to just after the next comma outside quotes (a malformed link). */
  const skipLink = () => {
    let quoted = false;
    for (; index < length; index++) {
      const char = value[index]!;
      if (quoted && char === "\\") index++;
      else if (char === '"') quoted = !quoted;
      else if (char === "," && !quoted) {
        index++;
        return;
      }
    }
  };

  while (index < length) {
    // Leading whitespace and empty list elements (`, ,`).
    while (index < length && /[ \t,]/.test(value[index]!)) index++;
    if (index >= length) break;
    if (value[index] !== "<") {
      skipLink();
      continue;
    }
    const close = value.indexOf(">", index + 1);
    if (close === -1) break;
    const target = value.slice(index + 1, close).trim();
    index = close + 1;
    const params = parseParameters();
    // The rest of a malformed parameter list, up to the next link.
    skipWhitespace();
    if (index < length && value[index] !== ",") skipLink();

    const rel = params.get("rel");
    if (rel === undefined) continue;
    const types = rel
      .toLowerCase()
      .split(/[ \t]+/)
      .filter(Boolean);
    if (types.length === 0) continue;
    const href = resolve(target, baseUrl);
    if (href === undefined) continue;
    const link: WebLink = { href, rel: types };
    const title = params.get("title*") ?? params.get("title");
    if (title !== undefined) link.title = title;
    for (const name of ["type", "hreflang", "media"] as const) {
      const item = params.get(name);
      if (item !== undefined) link[name] = item;
    }
    const anchor = params.get("anchor");
    if (anchor !== undefined) {
      const resolved = resolve(anchor, baseUrl);
      if (resolved !== undefined) link.anchor = resolved;
    }
    links.push(link);
  }
  return links;

  /** `*( OWS ";" OWS link-param )`, stopping before the `,` that ends the link. */
  function parseParameters(): Map<string, string> {
    const params = new Map<string, string>();
    for (;;) {
      skipWhitespace();
      if (value[index] !== ";") return params;
      index++;
      skipWhitespace();
      const name = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+/.exec(value.slice(index))?.[0];
      if (!name) return params;
      index += name.length;
      skipWhitespace();
      let parameter = "";
      if (value[index] === "=") {
        index++;
        skipWhitespace();
        if (value[index] === '"') {
          index++;
          for (; index < length && value[index] !== '"'; index++) {
            if (value[index] === "\\" && index + 1 < length) index++;
            parameter += value[index];
          }
          index++;
        } else {
          const token = /^[^,;\s]*/.exec(value.slice(index))![0];
          parameter = token;
          index += token.length;
        }
      }
      const key = name.toLowerCase();
      // The first occurrence wins; `title*` is decoded per RFC 8187.
      if (params.has(key)) continue;
      if (key.endsWith("*")) {
        const decoded = decodeExtValue(parameter);
        if (decoded !== undefined) params.set(key, decoded);
      } else {
        params.set(key, parameter);
      }
    }
  }
}

/** RFC 8187 `ext-value`: `charset'[language]'pct-encoded` (UTF-8 and ISO-8859-1). */
function decodeExtValue(value: string): string | undefined {
  const match = /^([\w!#$%&+^`{}~-]+)'[^']*'(.*)$/.exec(value);
  if (!match) return undefined;
  const charset = match[1]!.toLowerCase();
  try {
    if (charset === "utf-8") return decodeURIComponent(match[2]!);
    if (charset === "iso-8859-1")
      return match[2]!.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
  } catch {
    // Invalid percent-encoding.
  }
  return undefined;
}

function resolve(target: string, baseUrl: string | undefined): string | undefined {
  try {
    return new URL(target, baseUrl).href;
  } catch {
    return undefined;
  }
}
