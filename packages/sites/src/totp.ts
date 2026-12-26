/**
 * TOTP (RFC 6238) codes from a base32 secret: the owner's own second factor, stored with a login
 * so a re-sign-in can finish without them. Not a way around anyone else's MFA.
 *
 * Uses WebCrypto, so it runs in Node 22+, browsers and edge runtimes alike.
 */

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Decodes base32 (RFC 4648); spaces, dashes and padding are ignored. */
export function decodeBase32(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error("The TOTP secret isn't base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

/** Accepts a bare base32 secret or an `otpauth://` URI and returns the secret. */
export function totpSecretFrom(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("otpauth://")) {
    const secret = new URL(trimmed).searchParams.get("secret");
    if (!secret) throw new Error("The otpauth URI has no secret");
    return secret;
  }
  return trimmed;
}

/**
 * Normalizes a secret for storage: the base32 secret of a bare secret or an `otpauth://` URI,
 * upper case, without spaces or padding. Throws when it isn't a usable secret (under 80 bits).
 */
export function normalizeTotpSecret(input: string): string {
  const secret = totpSecretFrom(input)
    .replace(/[\s=-]/g, "")
    .toUpperCase();
  if (decodeBase32(secret).length < 10) throw new Error("The TOTP secret is too short");
  return secret;
}

/** The code for `time` (ms): 6 digits, 30-second steps, HMAC-SHA1 (what authenticator apps use). */
export async function totp(
  secret: string,
  time = Date.now(),
  digits = 6,
  stepSeconds = 30,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    decodeBase32(totpSecretFrom(secret)) as Uint8Array<ArrayBuffer>,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const counter = Math.floor(time / 1000 / stepSeconds);
  const msg = new DataView(new ArrayBuffer(8));
  msg.setBigUint64(0, BigInt(counter));
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg.buffer));
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code =
    ((hmac[offset]! & 0x7f) << 24) |
    (hmac[offset + 1]! << 16) |
    (hmac[offset + 2]! << 8) |
    hmac[offset + 3]!;
  return String(code % 10 ** digits).padStart(digits, "0");
}
