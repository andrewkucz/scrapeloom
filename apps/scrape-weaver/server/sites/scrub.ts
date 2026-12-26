/**
 * Scrubbing secret values out of what Scrape Weaver keeps or returns: capability outputs and
 * fixtures (a site may echo a session cookie in a response, or rotate one), and recordings (the
 * person may type a stored password somewhere the capture doesn't mask).
 *
 * This works on values, not names: every session cookie and session header value (before and
 * after a run), and every stored password and TOTP secret of the site's logins, is replaced
 * wherever it appears, in strings and in object keys.
 */
import { type Session, type StorageCookie, scrubSecrets, totp } from "@scrapeloom/sites";
import type { LoginCredential } from "../connections/store.ts";

/** Shorter values are too likely to be ordinary data (`en`, `true`, `1`). */
const MIN_LENGTH = 6;

const usable = (values: Iterable<string | null | undefined>) =>
  [...new Set([...values].filter((v): v is string => !!v && v.length >= MIN_LENGTH))]
    // Longest first, so a value that contains another is replaced whole.
    .sort((a, b) => b.length - a.length);

/** Every cookie and session header value of a session, plus cookies a run rotated. */
export function sessionSecrets(
  session: Session | null | undefined,
  rotated: readonly StorageCookie[] | null | undefined = null,
): string[] {
  const values: string[] = [];
  for (const c of session?.cookies ?? []) values.push(c.value);
  for (const c of rotated ?? []) values.push(c.value);
  for (const value of Object.values(session?.headers ?? {})) {
    values.push(value);
    // `Bearer abc…`: the token on its own, too.
    const token = /^\S+\s+(\S+)$/.exec(value)?.[1];
    if (token) values.push(token);
  }
  return usable(values);
}

/**
 * A login's stored secrets: the password, the TOTP secret, and the codes it gives around now
 * (a code typed during a recording is still valid for a while).
 */
export async function credentialSecrets(credential: LoginCredential | null): Promise<string[]> {
  if (!credential) return [];
  const values: (string | null | undefined)[] = [credential.password, credential.totpSecret];
  if (credential.totpSecret) {
    const now = Date.now();
    for (const offset of [-60_000, -30_000, 0, 30_000]) {
      values.push(await totp(credential.totpSecret, now + offset).catch(() => null));
    }
  }
  // As typed, and as it shows up in a JSON body or a form body. TOTP codes are short; keep
  // them whatever MIN_LENGTH says.
  const forms = values.flatMap((v) =>
    v
      ? [
          v,
          JSON.stringify(v).slice(1, -1),
          encodeURIComponent(v).replaceAll("%20", "+"),
          new URLSearchParams({ v }).toString().slice(2),
        ]
      : [],
  );
  return [...usable(forms), ...forms.filter((v) => v.length < MIN_LENGTH && v.length >= 3)];
}

/** `value` with every secret replaced, in strings and object keys, at any depth. */
export function scrubDeep<T>(value: T, secrets: readonly string[]): T {
  if (!secrets.length) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return scrubSecrets(v, secrets);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [
          scrubSecrets(k, secrets),
          walk(x),
        ]),
      );
    }
    return v;
  };
  return walk(value) as T;
}
