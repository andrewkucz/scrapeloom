/**
 * Parameter names that commonly carry secrets. Matching is on the name's
 * ending, so `api_key`, `apiKey`, `secretKey`, `authToken`, `sessionToken`,
 * `access_token`, and `X-Amz-Signature` are all covered. Over-redaction
 * (e.g. `zipcode`) is preferred to leaking a credential.
 */
const SECRET_PARAM =
  /(?:key|token|secret|password|passwd|pwd|auth|authorization|sig|signature|session|sessionid|sid|jwt|credential|credentials|code|otp|nonce|hash)$/i;

const SECRET_HEADER =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-csrf-token|x-xsrf-token|x-amz-security-token)$/i;

/**
 * Masks credentials and secret-looking parameters (in the query string and
 * in `#key=value` fragments) so the URL can appear in errors, diagnostics,
 * and request logs. Relative or unparseable URLs are redacted too.
 */
export function redactUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Relative or malformed: mask `name=value` pairs in the original text.
    return redactLoosely(url);
  }

  if (parsed.username) parsed.username = "REDACTED";
  if (parsed.password) parsed.password = "REDACTED";

  const query = redactParams(parsed.search.slice(1));
  if (query !== undefined) parsed.search = query;
  if (parsed.hash.includes("=")) {
    const hash = redactParams(parsed.hash.slice(1));
    if (hash !== undefined) parsed.hash = hash;
  }
  return parsed.href;
}

function redactParams(text: string): string | undefined {
  if (!text) return undefined;
  const params = new URLSearchParams(text);
  let changed = false;
  for (const name of new Set(params.keys())) {
    if (SECRET_PARAM.test(name)) {
      params.set(name, "REDACTED");
      changed = true;
      continue;
    }
    // JSON-valued parameters (GraphQL GET `variables`/`extensions`, filter objects)
    // can carry secrets under their own keys.
    const values = params.getAll(name);
    const redacted = values.map(redactJsonText);
    if (redacted.some((value, index) => value !== values[index])) {
      params.delete(name);
      for (const value of redacted) params.append(name, value);
      changed = true;
    }
  }
  return changed ? params.toString() : undefined;
}

function redactJsonText(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  let changed = false;
  const visit = (node: unknown, depth: number): unknown => {
    if (depth > 20 || !node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((item) => visit(item, depth + 1));
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(node)) {
      const masked =
        SECRET_PARAM.test(key) && (typeof item === "string" || typeof item === "number");
      if (masked) changed = true;
      Object.defineProperty(result, key, {
        value: masked ? "REDACTED" : visit(item, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return result;
  };
  const redacted = visit(value, 0);
  return changed ? JSON.stringify(redacted) : text;
}

/**
 * Redacts every absolute http(s) URL inside free text (an error message, for
 * example). URLs with nothing to redact are left exactly as written, so text
 * that is already redacted passes through unchanged.
 */
export function redactUrlsInText(text: string): string {
  return text.replace(/\bhttps?:\/\/[^\s<>"'`]+/gi, (url) => {
    const redacted = redactUrl(url);
    let normalized: string;
    try {
      normalized = new URL(url).href;
    } catch {
      normalized = url;
    }
    return redacted === normalized ? url : redacted;
  });
}

/** Last resort for strings that are not URLs at all: mask `name=value` pairs with secret names. */
function redactLoosely(text: string): string {
  return text.replace(/([\w.-]+)=([^&#\s]*)/g, (match, name: string) =>
    SECRET_PARAM.test(name) ? `${name}=REDACTED` : match,
  );
}

/**
 * Header names that carry credentials: the well-known ones plus anything
 * mentioning auth, tokens, keys, secrets, sessions, cookies, or signatures.
 */
export function isSensitiveHeader(name: string): boolean {
  return (
    SECRET_HEADER.test(name) ||
    /auth|token|key|secret|session|cookie|passw|signature|csrf|xsrf/i.test(name)
  );
}

/** Headers whose values are URLs (and may carry secrets in their query). */
const URL_HEADER = /^(?:location|content-location|refresh|link)$/i;

/** Returns header entries with secret values masked. */
export function redactHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of headers) {
    result[name] = SECRET_HEADER.test(name)
      ? "REDACTED"
      : URL_HEADER.test(name)
        ? redactUrlsIn(value)
        : value;
  }
  return result;
}

/** Redacts every URL inside a header value (`Location`, `Link: <url>; rel=next`, `Refresh: 0; url=...`). */
function redactUrlsIn(value: string): string {
  return value.replace(/(?:https?:\/\/|\/)[^\s<>"';,]*/gi, (url) => redactUrl(url));
}
