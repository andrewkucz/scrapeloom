/**
 * Encryption at rest for everything secret Scrape Weaver keeps: login credentials, signed-in
 * sessions, OAuth tokens and client secrets, and the OAuth flow's state. AES-256-GCM with
 * `SCRAPE_WEAVER_SECRET_KEY` (32 bytes, base64). Ciphertext: `v1.<iv>.<tag>.<data>`
 * (base64url parts).
 *
 * Without the key (development only), a fixed key is used and a warning printed; production
 * refuses to start without one (`server/index.ts`).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { ApiError } from "./api-error.ts";

export class SecretBox {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) {
      throw new Error("SCRAPE_WEAVER_SECRET_KEY must be 32 bytes, base64-encoded");
    }
    this.#key = key;
  }

  seal(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      "v1",
      iv.toString("base64url"),
      tag.toString("base64url"),
      data.toString("base64url"),
    ].join(".");
  }

  open<T = unknown>(sealed: string): T {
    const [version, iv, tag, data] = sealed.split(".");
    if (version !== "v1" || !iv || !tag || data === undefined) {
      throw new Error("Unrecognised secret format");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plain) as T;
  }

  /** Opens a sealed value, or null when it can't be read (a changed key, a corrupt value). */
  tryOpen<T = unknown>(sealed: string): T | null {
    try {
      return this.open<T>(sealed);
    } catch {
      return null;
    }
  }
}

let box: SecretBox | undefined;
let warned = false;

/** The process's secret box, from `SCRAPE_WEAVER_SECRET_KEY`. */
export function secrets(): SecretBox {
  if (box) return box;
  const configured = process.env.SCRAPE_WEAVER_SECRET_KEY;
  if (configured) {
    const key = Buffer.from(configured, "base64");
    if (key.length !== 32) {
      throw new ApiError(
        503,
        "NOT_CONFIGURED",
        "SCRAPE_WEAVER_SECRET_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)",
      );
    }
    box = new SecretBox(key);
    return box;
  }
  if (process.env.NODE_ENV === "production") {
    throw new ApiError(
      503,
      "NOT_CONFIGURED",
      "SCRAPE_WEAVER_SECRET_KEY is not set, so credentials can't be stored",
    );
  }
  if (!warned) {
    warned = true;
    console.warn(
      "[scrape-weaver] SCRAPE_WEAVER_SECRET_KEY is not set: using a development key. Set one before storing real credentials.",
    );
  }
  box = new SecretBox(createHash("sha256").update("scrape-weaver development key").digest());
  return box;
}

/** SHA-256 of a token, hex: what token tables store. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A new token: `prefix` + 32 random bytes (base64url). */
export function newToken(prefix: string): string {
  return prefix + randomBytes(32).toString("base64url");
}
