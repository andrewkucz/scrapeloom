/**
 * Tokens: API tokens (`swk_…`, for `/api/v1`) and bridge tokens (`swb_…`, for the bridge's
 * WebSocket). Only a SHA-256 hash is stored; the token is returned once, when it's made.
 * A token acts as the user who made it, and stops working the moment it's revoked, it
 * expires, or the user's address leaves the access list.
 */
import { API_TOKEN_PREFIX } from "@scrapeloom/client";
import { BRIDGE_TOKEN_PREFIX, type BridgeHello } from "@scrapeloom/sites";
import { isEmailAllowed } from "../allowlist.ts";
import { ApiError, notFound } from "../api-error.ts";
import { auth, type AuthSession } from "../auth.ts";
import { db } from "../db/database.ts";
import type { Token } from "../db/schema.ts";
import { newId } from "../ids.ts";
import { hashToken, newToken } from "../secrets.ts";
import type { BridgeHelloInfo, CreatedToken, TokenInfo, TokenKind } from "../types.ts";

export const TOKEN_PREFIX: Record<TokenKind, string> = {
  api: API_TOKEN_PREFIX,
  bridge: BRIDGE_TOKEN_PREFIX,
};

/** Tokens one user may hold, per kind. */
const MAX_TOKENS = 50;
/** `lastUsedAt` is written at most this often per token. */
const TOUCH_EVERY_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type User = AuthSession["user"];

function helloOf(json: string | null): BridgeHelloInfo | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const text = (x: unknown) => (typeof x === "string" ? x : "");
    return {
      protocol: typeof v.protocol === "number" ? v.protocol : null,
      version: text(v.version),
      browser: text(v.browser),
      platform: text(v.platform),
      headless: v.headless === true,
    };
  } catch {
    return null;
  }
}

export function toTokenInfo(row: Token): TokenInfo {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    lastHello: helloOf(row.lastHello),
  };
}

export async function listTokens(userId: string, kind: TokenKind): Promise<TokenInfo[]> {
  const rows = await db
    .selectFrom("token")
    .selectAll()
    .where("userId", "=", userId)
    .where("kind", "=", kind)
    .orderBy("createdAt", "desc")
    .execute();
  return rows.map(toTokenInfo);
}

export async function createToken(
  userId: string,
  input: { kind: TokenKind; name: string; expiresInDays?: number | null },
): Promise<CreatedToken> {
  const name = input.name.trim();
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Give the token a name");
  const { count } = await db
    .selectFrom("token")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("userId", "=", userId)
    .where("kind", "=", input.kind)
    .executeTakeFirstOrThrow();
  if (Number(count) >= MAX_TOKENS) {
    throw new ApiError(
      409,
      "CONFLICT",
      `You have ${MAX_TOKENS} tokens of this kind; revoke one first`,
    );
  }
  const token = newToken(TOKEN_PREFIX[input.kind]);
  const now = Date.now();
  const row: Token = {
    id: newId(),
    userId,
    kind: input.kind,
    name: name.slice(0, 100),
    prefix: token.slice(0, TOKEN_PREFIX[input.kind].length + 6),
    tokenHash: hashToken(token),
    lastHello: null,
    lastUsedAt: null,
    // Bridge tokens don't expire: revoke them instead.
    expiresAt:
      input.kind === "api" && input.expiresInDays ? now + input.expiresInDays * DAY_MS : null,
    createdAt: now,
  };
  await db.insertInto("token").values(row).execute();
  return { ...toTokenInfo(row), token };
}

/** Revokes a token. Returns the row, so callers can disconnect what used it. */
export async function revokeToken(userId: string, id: string): Promise<Token> {
  const row = await db
    .deleteFrom("token")
    .where("id", "=", id)
    .where("userId", "=", userId)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw notFound("Token");
  return row;
}

export interface TokenIdentity {
  user: User;
  token: { id: string; name: string; kind: TokenKind };
}

export type TokenLookup =
  | { ok: true; identity: TokenIdentity }
  /** `invalid`: unknown, revoked or of another kind. `not_allowed`: its user can't sign in. */
  | { ok: false; reason: "invalid" | "expired" | "not_allowed" };

/** Looks a token up: who it acts for, or why it doesn't work. */
export async function lookupToken(
  token: string | null | undefined,
  kind: TokenKind,
): Promise<TokenLookup> {
  if (!token?.startsWith(TOKEN_PREFIX[kind])) return { ok: false, reason: "invalid" };
  const row = await db
    .selectFrom("token")
    .selectAll()
    .where("tokenHash", "=", hashToken(token))
    .where("kind", "=", kind)
    .executeTakeFirst();
  if (!row) return { ok: false, reason: "invalid" };
  const now = Date.now();
  if (row.expiresAt !== null && row.expiresAt <= now) return { ok: false, reason: "expired" };
  const context = await auth.$context;
  const user = (await context.internalAdapter.findUserById(row.userId)) as User | null;
  if (!user) return { ok: false, reason: "invalid" };
  // Checked on every use, so removing an address locks its tokens out at once.
  if (!isEmailAllowed(user.email)) return { ok: false, reason: "not_allowed" };
  if (row.lastUsedAt === null || now - row.lastUsedAt > TOUCH_EVERY_MS) {
    await db.updateTable("token").set({ lastUsedAt: now }).where("id", "=", row.id).execute();
  }
  return { ok: true, identity: { user, token: { id: row.id, name: row.name, kind: row.kind } } };
}

/** The user a live token of `kind` acts for, or null. */
export async function resolveToken(
  token: string | null | undefined,
  kind: TokenKind,
): Promise<TokenIdentity | null> {
  const found = await lookupToken(token, kind);
  return found.ok ? found.identity : null;
}

/** Records what a bridge said about itself when it connected. */
export async function recordHello(tokenId: string, hello: BridgeHello): Promise<void> {
  const info: BridgeHelloInfo = {
    protocol: hello.protocol,
    version: String(hello.version ?? "").slice(0, 100),
    browser: String(hello.browser ?? "").slice(0, 100),
    platform: String(hello.platform ?? "").slice(0, 100),
    headless: hello.headless === true,
  };
  await db
    .updateTable("token")
    .set({ lastHello: JSON.stringify(info), lastUsedAt: Date.now() })
    .where("id", "=", tokenId)
    .execute();
}

/** The bearer token of an `Authorization` header, or null. */
export function bearerOf(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1]! : null;
}
