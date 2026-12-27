/**
 * Grants: what a scoped API token may use. A scoped token is minted when someone approves an
 * app's pairing (`connect/store.ts`); its grant is a list of connections (`tokenConnection`)
 * and an effect ceiling (`token.maxEffect`).
 *
 * The rules (enforced in `v1/scope.ts`): a scoped token sees only its granted connections (any
 * other id is "not found") and the sites they belong to; it can't create, change or delete
 * anything; capabilities run only up to `maxEffect` (the stronger of what they declare and what
 * their requests imply); through the proxy GET and HEAD read, DELETE destroys, the rest write. Deleting a connection removes it from every grant (the foreign key cascades).
 */
import type { CapabilityEffect, Connection } from "@scrapeloom/client";
import type { Kysely } from "kysely";
import { badRequest, notFound } from "../api-error.ts";
import { auth } from "../auth.ts";
import { connectionDto } from "../connections/store.ts";
import { db } from "../db/database.ts";
import type { Database, Token } from "../db/schema.ts";
import type { GrantInfo, GrantUpdate } from "./types.ts";

const RANK: Record<CapabilityEffect, number> = { read: 0, write: 1, destructive: 2 };

/** Whether an effect is within a ceiling. */
export function effectAllowed(effect: CapabilityEffect, max: CapabilityEffect): boolean {
  return (RANK[effect] ?? 2) <= (RANK[max] ?? 0);
}

/** A scoped token's grant, as a request sees it. */
export interface Grant {
  tokenId: string;
  connections: Set<string>;
  maxEffect: CapabilityEffect;
}

/** The connection ids in a token's grant, oldest first. */
export async function grantConnectionIds(tokenId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("tokenConnection")
    .select("connectionId")
    .where("tokenId", "=", tokenId)
    .orderBy("createdAt", "asc")
    .orderBy("connectionId", "asc")
    .execute();
  return rows.map((r) => r.connectionId);
}

/** Adds connections to a grant (ones already in it stay as they are); `executor`: a transaction. */
export async function addToGrant(
  tokenId: string,
  connectionIds: string[],
  executor: Kysely<Database> = db,
): Promise<void> {
  if (!connectionIds.length) return;
  const now = Date.now();
  await executor
    .insertInto("tokenConnection")
    .values(connectionIds.map((connectionId) => ({ tokenId, connectionId, createdAt: now })))
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/** Takes one connection out of a grant. False when it wasn't in it. */
export async function releaseFromGrant(tokenId: string, connectionId: string): Promise<boolean> {
  const result = await db
    .deleteFrom("tokenConnection")
    .where("tokenId", "=", tokenId)
    .where("connectionId", "=", connectionId)
    .executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

/** Revokes a scoped token: it stops working at once (its grant cascades). */
export async function revokeScopedToken(tokenId: string): Promise<void> {
  await db.deleteFrom("token").where("id", "=", tokenId).where("scoped", "=", 1).execute();
}

// ---------------------------------------------------------------------------
// Settings › Connected apps (internal API)
// ---------------------------------------------------------------------------

async function scopedRow(userId: string, id: string): Promise<Token> {
  const row = await db
    .selectFrom("token")
    .selectAll()
    .where("id", "=", id)
    .where("userId", "=", userId)
    .where("scoped", "=", 1)
    .executeTakeFirst();
  if (!row) throw notFound("Connected app");
  return row;
}

async function toGrants(rows: Token[], requestUrl?: string): Promise<GrantInfo[]> {
  if (!rows.length) return [];
  const links = await db
    .selectFrom("tokenConnection")
    .innerJoin("connection", "connection.id", "tokenConnection.connectionId")
    .selectAll("connection")
    .select(["tokenConnection.tokenId as grantTokenId", "tokenConnection.createdAt as grantedAt"])
    .where(
      "tokenConnection.tokenId",
      "in",
      rows.map((r) => r.id),
    )
    .orderBy("tokenConnection.createdAt", "asc")
    .execute();
  const dtos = new Map<string, Connection>();
  for (const link of links) {
    if (dtos.has(link.id)) continue;
    const { grantTokenId: _t, grantedAt: _g, ...row } = link;
    dtos.set(link.id, await connectionDto(row, requestUrl));
  }
  const context = await auth.$context;
  const users = new Map<string, { id: string; name: string; email: string }>();
  for (const userId of new Set(rows.map((r) => r.userId))) {
    const user = await context.internalAdapter.findUserById(userId);
    users.set(userId, {
      id: userId,
      name: user?.name ?? "",
      email: user?.email ?? "",
    });
  }
  return rows.map((row) => ({
    id: row.id,
    client: { name: row.clientName ?? row.name, detail: row.clientDetail },
    prefix: row.prefix,
    approvedBy: users.get(row.userId)!,
    maxEffect: row.maxEffect ?? "read",
    connections: links.filter((l) => l.grantTokenId === row.id).map((l) => dtos.get(l.id)!),
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  }));
}

/** The user's connected apps, newest first; with `connection`, only those that can use it. */
export async function listGrants(
  userId: string,
  opts: { connection?: string } = {},
  requestUrl?: string,
): Promise<GrantInfo[]> {
  let query = db
    .selectFrom("token")
    .selectAll()
    .where("userId", "=", userId)
    .where("scoped", "=", 1);
  if (opts.connection) {
    const connection = opts.connection;
    query = query.where("id", "in", (eb) =>
      eb.selectFrom("tokenConnection").select("tokenId").where("connectionId", "=", connection),
    );
  }
  const rows = await query.orderBy("createdAt", "desc").execute();
  return toGrants(rows, requestUrl);
}

export async function getGrant(
  userId: string,
  id: string,
  requestUrl?: string,
): Promise<GrantInfo> {
  return (await toGrants([await scopedRow(userId, id)], requestUrl))[0]!;
}

/** Changes what a connected app may use: the whole list of connections, and its ceiling. */
export async function updateGrant(
  userId: string,
  id: string,
  patch: GrantUpdate,
  requestUrl?: string,
): Promise<GrantInfo> {
  const row = await scopedRow(userId, id);
  if (patch.connections !== undefined) {
    const wanted = [...new Set(patch.connections)];
    if (wanted.length) {
      const owned = await db
        .selectFrom("connection")
        .select("id")
        .where("ownerId", "=", userId)
        .where("id", "in", wanted)
        .execute();
      if (owned.length !== wanted.length) {
        throw badRequest("Pick your own connections", [
          { path: "connections", message: "Unknown connection" },
        ]);
      }
    }
    await db.transaction().execute(async (trx) => {
      let remove = trx.deleteFrom("tokenConnection").where("tokenId", "=", row.id);
      if (wanted.length) remove = remove.where("connectionId", "not in", wanted);
      await remove.execute();
      if (wanted.length) {
        const now = Date.now();
        await trx
          .insertInto("tokenConnection")
          .values(wanted.map((connectionId) => ({ tokenId: row.id, connectionId, createdAt: now })))
          .onConflict((oc) => oc.doNothing())
          .execute();
      }
    });
  }
  if (patch.maxEffect !== undefined) {
    await db
      .updateTable("token")
      .set({ maxEffect: patch.maxEffect })
      .where("id", "=", row.id)
      .execute();
  }
  return getGrant(userId, row.id, requestUrl);
}

/** Revokes a connected app (Settings › Connected apps). */
export async function deleteGrant(userId: string, id: string): Promise<void> {
  const row = await scopedRow(userId, id);
  await revokeScopedToken(row.id);
}
