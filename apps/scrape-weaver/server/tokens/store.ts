/**
 * Tokens: API tokens (`swk_…`, for `/api/v1`) and bridge tokens (`swb_…`, for the bridge's
 * WebSocket). Only a SHA-256 hash is stored; the token is returned once, when it's made.
 * A token acts as the user who made it, and stops working the moment it's revoked, it
 * expires, or the user's address leaves the access list.
 *
 * API tokens are personal (made under Settings › API tokens: everything the user can do) or
 * scoped (minted when someone approves an app's pairing: only the connections in its grant, up
 * to an effect ceiling; see `connect/grants.ts`). Settings › API tokens lists personal ones only.
 */
import { API_TOKEN_PREFIX } from "@scrapeloom/client";
import { BRIDGE_TOKEN_PREFIX, type BridgeHello } from "@scrapeloom/sites";
import { isEmailAllowed } from "../allowlist.ts";
import { ApiError, notFound } from "../api-error.ts";
import { auth, type AuthSession } from "../auth.ts";
import { db } from "../db/database.ts";
import type { CapabilityEffect, Token } from "../db/schema.ts";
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

/** The user's personal API tokens, or bridge tokens (scoped tokens are grants: `connect/grants.ts`). */
export async function listTokens(userId: string, kind: TokenKind): Promise<TokenInfo[]> {
  const rows = await db
    .selectFrom("token")
    .selectAll()
    .where("userId", "=", userId)
    .where("kind", "=", kind)
    .where("scoped", "=", 0)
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
    .where("scoped", "=", 0)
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
    scoped: 0,
    clientName: null,
    clientDetail: null,
    maxEffect: null,
  };
  await db.insertInto("token").values(row).execute();
  return { ...toTokenInfo(row), token };
}

/** Scoped tokens (grants) one user may hold. */
export const MAX_SCOPED_TOKENS = 100;

/**
 * Mints a scoped API token for an approved pairing: the row and its grant in one transaction.
 * The caller seals the token until it's delivered (`connect/store.ts`).
 */
export async function createScopedToken(
  userId: string,
  input: {
    clientName: string;
    clientDetail: string | null;
    maxEffect: CapabilityEffect;
    connections: string[];
  },
): Promise<{ id: string; token: string }> {
  const { count } = await db
    .selectFrom("token")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("userId", "=", userId)
    .where("scoped", "=", 1)
    .executeTakeFirstOrThrow();
  if (Number(count) >= MAX_SCOPED_TOKENS) {
    throw new ApiError(
      409,
      "CONFLICT",
      `You have ${MAX_SCOPED_TOKENS} connected apps; revoke one first (Settings › Connected apps)`,
    );
  }
  const token = newToken(API_TOKEN_PREFIX);
  const now = Date.now();
  const row: Token = {
    id: newId(),
    userId,
    kind: "api",
    name: input.clientDetail ? `${input.clientName} (${input.clientDetail})` : input.clientName,
    prefix: token.slice(0, API_TOKEN_PREFIX.length + 6),
    tokenHash: hashToken(token),
    lastHello: null,
    lastUsedAt: null,
    expiresAt: null,
    createdAt: now,
    scoped: 1,
    clientName: input.clientName,
    clientDetail: input.clientDetail,
    maxEffect: input.maxEffect,
  };
  await db.transaction().execute(async (trx) => {
    await trx.insertInto("token").values(row).execute();
    if (input.connections.length) {
      await trx
        .insertInto("tokenConnection")
        .values(
          input.connections.map((connectionId) => ({
            tokenId: row.id,
            connectionId,
            createdAt: now,
          })),
        )
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  });
  return { id: row.id, token };
}

/**
 * Revokes a personal API token or a bridge token. Returns the row, so callers can disconnect
 * what used it. Scoped tokens are revoked as grants (`connect/grants.ts`).
 */
export async function revokeToken(userId: string, id: string): Promise<Token> {
  const row = await db
    .deleteFrom("token")
    .where("id", "=", id)
    .where("userId", "=", userId)
    .where("scoped", "=", 0)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw notFound("Token");
  return row;
}

/** A scoped token's limits (its connections are loaded per request: `connect/grants.ts`). */
export interface TokenScopeInfo {
  client: { name: string; detail: string | null };
  maxEffect: CapabilityEffect;
}

export interface TokenIdentity {
  user: User;
  token: { id: string; name: string; kind: TokenKind; scope: TokenScopeInfo | null };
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
  const scope: TokenScopeInfo | null = row.scoped
    ? {
        client: { name: row.clientName ?? row.name, detail: row.clientDetail },
        maxEffect: row.maxEffect ?? "read",
      }
    : null;
  return {
    ok: true,
    identity: { user, token: { id: row.id, name: row.name, kind: row.kind, scope } },
  };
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
