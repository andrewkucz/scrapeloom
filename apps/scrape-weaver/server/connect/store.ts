/**
 * Connect sessions: how another app hands a person to Scrape Weaver, and learns the result
 * without a redirect back. The app makes a session (`POST /api/v1/connect-sessions`), sends the
 * person to its page (`/connect/:id`), and polls it (`GET …?wait=20`) until it settles.
 *
 * - **Pairing** (made without a token): the person signs in to Scrape Weaver, checks the code,
 *   and approves; that mints a **scoped token** for the app (`tokens/store.ts`), granted the
 *   connections picked (if the session had a `want`) and an effect ceiling. The app gets the
 *   token once, in the first answer that shows `completed` to the poll token (`swp_…`); until
 *   then it's sealed in the row, and wiped as it's delivered.
 * - **`oauth` / `site`** (made with a token): the person picks or adds accounts or logins on
 *   the page. With a scoped token, what they allow joins its grant.
 * - **`repair`**: a site login's sign-in starts at once (through the owner's bridge) and the
 *   session follows the run, or joins one already going for the login, which it then only
 *   follows (`runOwned = 0`: it never cancels a sign-in it didn't start); an OAuth account is
 *   authorized again on the page.
 *
 * Only the token's user can act on a session made with a token; any allowed user can approve a
 * pairing (and becomes its token's user). Unauthenticated creation is limited per client
 * address, and pending pairings are capped. Pairings last 10 minutes, other sessions 30, and
 * nothing completes one past that: it settles as `expired`.
 */
import { randomBytes, randomInt } from "node:crypto";
import type {
  CapabilityEffect,
  Connection,
  ConnectSession,
  ConnectSessionCreated,
  ConnectSessionInput,
  ConnectSessionStatus,
  ConnectWant,
  WeaverUser,
} from "@scrapeloom/client";
import { ApiError, badRequest, conflict, notFound, toApiError } from "../api-error.ts";
import { auth } from "../auth.ts";
import {
  connectionDto,
  connectionsByIds,
  listConnections,
  ownedConnection,
} from "../connections/store.ts";
import type { Kysely } from "kysely";
import { addressGroup } from "../client-ip.ts";
import { db } from "../db/database.ts";
import type {
  ConnectionRow,
  ConnectSessionRow,
  Database,
  OAuthAppRow,
  SiteRow,
} from "../db/schema.ts";
import { envInt } from "../env.ts";
import { startConnect } from "../oauth/flow.ts";
import { hashToken, newToken, secrets } from "../secrets.ts";
import { startSiteRun } from "../sites/runner.ts";
import { ACTIVE_RUN_STATUSES, controlRun } from "../sites/store.ts";
import { createScopedToken, type TokenIdentity } from "../tokens/store.ts";
import { appOrigin, isoOf, PAGES } from "../urls.ts";
import { onRunChange } from "./events.ts";
import { addToGrant, type Grant, grantConnectionIds, revokeScopedToken } from "./grants.ts";
import type { ConnectApproval, ConnectOAuthStart, ConnectPage, ConnectPageWant } from "./types.ts";

/** Poll tokens: the bearer of a pairing session, for polling and cancelling it only. */
export const POLL_TOKEN_PREFIX = "swp_";

export const PAIRING_TTL_MS = 10 * 60_000;
export const SESSION_TTL_MS = 30 * 60_000;
/** The longest a poll waits for a change. */
export const MAX_WAIT_SECONDS = 25;
/** Settled sessions are kept this long, then swept. */
const KEEP_MS = 24 * 60 * 60_000;
/** Unauthenticated sessions per client address, per window. */
const PAIRING_WINDOW_MS = 10 * 60_000;
/** Unsettled sessions one user's tokens may have at once. */
const MAX_PENDING_PER_USER = 50;
/** A repair's run is checked at least this often while a poll waits. */
const RUN_POLL_MS = 2_000;

const SETTLED: readonly ConnectSessionStatus[] = [
  "completed",
  "declined",
  "failed",
  "expired",
  "cancelled",
];
const UNSETTLED: ConnectSessionStatus[] = ["pending", "working", "waiting"];

export const isSettled = (status: ConnectSessionStatus) => SETTLED.includes(status);

/** Who made a session: an API token (personal or scoped), or nobody (pairing). */
export interface Creator {
  identity: TokenIdentity;
  grant: Grant | null;
}

/** Who reads a session over v1: the token that made it, or the pairing's poll token. */
export type SessionReader = { kind: "token"; tokenId: string } | { kind: "poll"; token: string };

// ---------------------------------------------------------------------------
// Waiting for changes
// ---------------------------------------------------------------------------

const waiters = new Map<string, Set<() => void>>();

function notify(id: string): void {
  // Each waker removes itself; deleting the current entry is safe while iterating a Set.
  for (const wake of waiters.get(id) ?? []) wake();
}

/**
 * Listens for the session's next change: `changed` resolves then, after `ms`, or when `signal`
 * aborts. `stop()` (idempotent) clears the timer, the waiter and the abort listener; call it on
 * every way out.
 */
function nextChange(
  id: string,
  ms: number,
  signal?: AbortSignal,
): { changed: Promise<void>; stop: () => void } {
  let set = waiters.get(id);
  if (!set) waiters.set(id, (set = new Set()));
  const entry = set;
  let resolve: () => void = () => {};
  const changed = new Promise<void>((r) => (resolve = r));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    entry.delete(stop);
    if (!entry.size && waiters.get(id) === entry) waiters.delete(id);
    signal?.removeEventListener("abort", stop);
    resolve();
  };
  entry.add(stop);
  timer = setTimeout(stop, Math.max(0, ms));
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  return { changed, stop };
}

/** How many polls are listening (tests). */
export function listeningPolls(): number {
  let n = 0;
  for (const set of waiters.values()) n += set.size;
  return n;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

function parseIds(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function wantOf(row: Pick<ConnectSessionRow, "want">): ConnectWant | null {
  if (!row.want) return null;
  try {
    return JSON.parse(row.want) as ConnectWant;
  } catch {
    return null;
  }
}

async function load(id: string): Promise<ConnectSessionRow | undefined> {
  return db.selectFrom("connectSession").selectAll().where("id", "=", id).executeTakeFirst();
}

/**
 * Changes a session, bumping its version and waking its polls. With `fromUnsettled`, only an
 * unsettled session changes (a transition); with `live`, only one that hasn't expired (an
 * overdue session settles as `expired`, never as anything else); with `run`, only while it
 * still follows that run. Returns whether it changed.
 * In a transaction (`trx`), the caller wakes the polls after the commit.
 */
async function change(
  id: string,
  set: Partial<Omit<ConnectSessionRow, "id" | "version">>,
  opts: { fromUnsettled?: boolean; live?: boolean; run?: string; trx?: Kysely<Database> } = {},
): Promise<boolean> {
  const now = Date.now();
  let query = (opts.trx ?? db)
    .updateTable("connectSession")
    .set((eb) => ({
      ...set,
      ...(set.status && isSettled(set.status) ? { settledAt: now } : {}),
      updatedAt: now,
      version: eb("version", "+", 1),
    }))
    .where("id", "=", id);
  if (opts.fromUnsettled) query = query.where("status", "in", UNSETTLED);
  if (opts.live) query = query.where("expiresAt", ">", now);
  if (opts.run) query = query.where("runId", "=", opts.run);
  const result = await query.executeTakeFirst();
  const changed = Number(result.numUpdatedRows) > 0;
  if (changed && !opts.trx) notify(id);
  return changed;
}

/** Thrown inside a transaction to roll it back. */
class Refused extends Error {}

/** An 8-character code from letters and digits that can't be mistaken for each other. */
function newCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i++) code += alphabet[randomInt(alphabet.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** 144 random bits: the page's URL is the only way to a session. */
const newSessionId = () => randomBytes(18).toString("base64url");

async function findOAuthApp(ownerId: string, ref: string | undefined): Promise<OAuthAppRow | null> {
  if (!ref) return null;
  return (
    (await db
      .selectFrom("oauthApp")
      .selectAll()
      .where("ownerId", "=", ownerId)
      .where((eb) => eb.or([eb("id", "=", ref), eb("slug", "=", ref)]))
      .executeTakeFirst()) ?? null
  );
}

async function findSite(ownerId: string, ref: string | undefined): Promise<SiteRow | null> {
  if (!ref) return null;
  return (
    (await db
      .selectFrom("site")
      .selectAll()
      .where("ownerId", "=", ownerId)
      .where((eb) => eb.or([eb("id", "=", ref), eb("slug", "=", ref)]))
      .executeTakeFirst()) ?? null
  );
}

async function findConnection(ownerId: string, id: string): Promise<ConnectionRow | null> {
  return (
    (await db
      .selectFrom("connection")
      .selectAll()
      .where("id", "=", id)
      .where("ownerId", "=", ownerId)
      .executeTakeFirst()) ?? null
  );
}

async function weaverUser(userId: string | null): Promise<WeaverUser | null> {
  if (!userId) return null;
  const user = await (await auth.$context).internalAdapter.findUserById(userId);
  return user ? { id: user.id, name: user.name, email: user.email } : null;
}

// ---------------------------------------------------------------------------
// Following a repair's run, and expiry
// ---------------------------------------------------------------------------

type RunState = {
  status: ConnectSessionStatus;
  waitingFor: string | null;
  error: string | null;
  /** Stop following the run (one the session joined ended without signing in). */
  detach?: boolean;
};

/**
 * What a sign-in run's state means for the session repairing with it. A run the session started
 * (`owned`) settles it when it ends; one it only joined (a sign-in already going for the login)
 * completes it when it signs in, and otherwise hands back to the page, which can try again.
 */
function fromRun(
  run: { status: string; waitingFor: string | null; error: string | null },
  owned: boolean,
): RunState {
  switch (run.status) {
    case "waiting":
      return { status: "waiting", waitingFor: run.waitingFor ?? "you", error: null };
    case "succeeded":
      return { status: "completed", waitingFor: null, error: null };
    case "failed":
      return owned
        ? {
            status: "failed",
            waitingFor: null,
            error: `The sign-in failed: ${run.error ?? "no reason given"}`,
          }
        : {
            status: "waiting",
            waitingFor: `A sign-in started elsewhere failed (${run.error ?? "no reason given"}): try again, or sign in by hand`,
            error: null,
            detach: true,
          };
    case "cancelled":
      return owned
        ? { status: "failed", waitingFor: null, error: "The sign-in was cancelled" }
        : {
            status: "waiting",
            waitingFor: "A sign-in started elsewhere was cancelled: try again, or sign in by hand",
            error: null,
            detach: true,
          };
    default:
      return { status: "working", waitingFor: null, error: null };
  }
}

/** An overdue session settles as `expired`, and the sign-in it started stops. */
async function expire(row: ConnectSessionRow): Promise<ConnectSessionRow> {
  if (await change(row.id, { status: "expired", waitingFor: null }, { fromUnsettled: true })) {
    await cancelRun(row);
  }
  return (await load(row.id)) ?? row;
}

/** The session as it is now, brought up to date (after a transition was refused, say). */
async function current(id: string): Promise<ConnectSessionRow | undefined> {
  const row = await load(id);
  return row ? refresh(row) : undefined;
}

/** Brings an unsettled session up to date: expiry, a deleted connection, its run. */
async function refresh(row: ConnectSessionRow): Promise<ConnectSessionRow> {
  if (isSettled(row.status)) return row;
  if (row.expiresAt <= Date.now()) return expire(row);
  const want = wantOf(row);
  if (want?.kind === "repair" && row.userId) {
    const connection = await findConnection(row.userId, want.connection);
    if (!connection) {
      await change(
        row.id,
        { status: "failed", waitingFor: null, error: "The connection was deleted" },
        { fromUnsettled: true },
      );
      await cancelRun(row);
      return (await load(row.id)) ?? row;
    }
  }
  if (row.runId) {
    const run = await db
      .selectFrom("siteRun")
      .select(["status", "waitingFor", "error", "connectionId"])
      .where("id", "=", row.runId)
      .executeTakeFirst();
    if (run) {
      const { detach, ...next } = fromRun(run, row.runOwned === 1);
      if (
        detach ||
        next.status !== row.status ||
        next.waitingFor !== row.waitingFor ||
        next.error !== row.error
      ) {
        const changed = await change(
          row.id,
          {
            ...next,
            ...(detach ? { runId: null, runOwned: 0 } : {}),
            ...(next.status === "completed" && run.connectionId
              ? { connections: JSON.stringify([run.connectionId]) }
              : {}),
          },
          // Only while it still follows this run (the page may have replaced it), never past expiry.
          { fromUnsettled: true, live: true, run: row.runId },
        );
        const latest = await load(row.id);
        if (!changed && latest && !isSettled(latest.status) && latest.expiresAt <= Date.now()) {
          return expire(latest);
        }
        return latest ?? row;
      }
    }
  }
  return row;
}

/** Cancels the session's run, but only one it started: never a sign-in it joined. */
async function cancelRun(row: ConnectSessionRow): Promise<void> {
  if (!row.runId || !row.userId || row.runOwned !== 1) return;
  try {
    await controlRun(row.userId, row.runId, "cancel");
  } catch {
    // It finished already.
  }
}

// Runs report their changes here; sessions repairing with them follow.
onRunChange((runId) => {
  void (async () => {
    const rows = await db
      .selectFrom("connectSession")
      .selectAll()
      .where("runId", "=", runId)
      .where("status", "in", UNSETTLED)
      .execute();
    for (const row of rows) await refresh(row);
  })().catch((error: unknown) => console.error("[connect] Following a run failed", error));
});

// ---------------------------------------------------------------------------
// The public DTO
// ---------------------------------------------------------------------------

export function sessionUrl(id: string, requestUrl?: string): string {
  return `${appOrigin(requestUrl)}${PAGES.connect(id)}`;
}

/**
 * The connections a v1 reader may see in a completed session: a scoped token (or a pairing's
 * poll token, through the token it was issued) only what's in its grant now, so a connection
 * released or removed since doesn't show. Null: no limit (a personal token).
 */
async function visibleTo(
  row: ConnectSessionRow,
  reader: SessionReader | { kind: "creator"; grant: Grant | null },
): Promise<Set<string> | null> {
  if (row.status !== "completed") return null;
  if (reader.kind === "creator") return reader.grant ? new Set(reader.grant.connections) : null;
  if (reader.kind === "poll") {
    return new Set(row.issuedTokenId ? await grantConnectionIds(row.issuedTokenId) : []);
  }
  const token = await db
    .selectFrom("token")
    .select("scoped")
    .where("id", "=", reader.tokenId)
    .executeTakeFirst();
  return token?.scoped === 1 ? new Set(await grantConnectionIds(reader.tokenId)) : null;
}

async function toConnectSession(
  row: ConnectSessionRow,
  requestUrl: string | undefined,
  visible: Set<string> | null,
  token: string | null = null,
): Promise<ConnectSession> {
  const ids = parseIds(row.connections).filter((id) => !visible || visible.has(id));
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    url: sessionUrl(row.id, requestUrl),
    code: row.code,
    waitingFor: row.waitingFor,
    error: row.error,
    connections:
      row.status === "completed" && row.userId && ids.length
        ? await connectionsByIds(row.userId, ids, requestUrl)
        : [],
    token,
    user: await weaverUser(row.userId),
    expiresAt: isoOf(row.expiresAt),
    createdAt: isoOf(row.createdAt),
  };
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

/** Recent unauthenticated sessions per client address. */
const pairingsByIp = new Map<string, number[]>();

/** Counts a pairing against its address (an IPv6 /64 counts as one), or refuses it. */
function checkPairingRate(ip: string, now = Date.now()): void {
  const limit = envInt("SCRAPE_WEAVER_PAIRING_LIMIT", 10);
  const key = addressGroup(ip);
  const recent = (pairingsByIp.get(key) ?? []).filter((at) => now - at < PAIRING_WINDOW_MS);
  if (recent.length >= limit) {
    pairingsByIp.set(key, recent);
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many pairing requests from this address; try again in a few minutes",
      { retryable: true },
    );
  }
  recent.push(now);
  pairingsByIp.set(key, recent);
  // Keep the map small: forget addresses with nothing recent.
  if (pairingsByIp.size > 10_000) {
    for (const [key, times] of pairingsByIp) {
      if (!times.some((at) => now - at < PAIRING_WINDOW_MS)) pairingsByIp.delete(key);
    }
  }
}

/** Forgets the per-address counts (tests). */
export function resetPairingLimits(): void {
  pairingsByIp.clear();
}

async function checkPendingPairings(now = Date.now()): Promise<void> {
  const { count } = await db
    .selectFrom("connectSession")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("kind", "=", "pair")
    .where("status", "=", "pending")
    .where("expiresAt", ">", now)
    .executeTakeFirstOrThrow();
  if (Number(count) >= envInt("SCRAPE_WEAVER_PAIRING_PENDING_MAX", 200)) {
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many pairing requests are waiting; try again in a few minutes",
      { retryable: true },
    );
  }
}

/**
 * The want as stored: a named app or site the session's user doesn't have (or a scoped token
 * can't see) is dropped, so the person picks or adds one on the page.
 */
async function storedWant(want: ConnectWant, creator: Creator): Promise<ConnectWant> {
  const userId = creator.identity.user.id;
  switch (want.kind) {
    case "oauth": {
      const { app, ...rest } = want;
      const found = await findOAuthApp(userId, app);
      return { ...rest, ...(found ? { app: found.id } : {}) };
    }
    case "site": {
      const { site, ...rest } = want;
      const found = await findSite(userId, site);
      const granted = creator.grant ? [...creator.grant.connections] : null;
      const visible =
        found &&
        (!granted ||
          (granted.length > 0 &&
            (await db
              .selectFrom("connection")
              .select("id")
              .where("siteId", "=", found.id)
              .where("id", "in", granted)
              .executeTakeFirst()) !== undefined));
      return { ...rest, ...(visible ? { site: found.id } : {}) };
    }
    case "repair": {
      const connection = await findConnection(userId, want.connection);
      if (!connection || (creator.grant && !creator.grant.connections.has(connection.id))) {
        throw notFound("Connection");
      }
      return { kind: "repair", connection: connection.id, mode: want.mode ?? "auto" };
    }
  }
}

/** `POST /api/v1/connect-sessions`. */
export async function createConnectSession(
  input: ConnectSessionInput,
  creator: Creator | null,
  ctx: { ip: string; requestUrl?: string },
): Promise<ConnectSessionCreated> {
  const now = Date.now();
  const id = newSessionId();
  if (!creator) {
    const name = input.client?.name.trim();
    if (!name) {
      throw badRequest("Say who is asking: client.name is required to pair", [
        { path: "client.name", message: "Required" },
      ]);
    }
    if (input.want?.kind === "repair") {
      throw badRequest("A pairing session can't repair a connection: pair first", [
        { path: "want.kind", message: "Not when pairing" },
      ]);
    }
    // Delivering the token needs the secrets key; fail now rather than at approval.
    secrets();
    // The cap first: a pairing it refuses doesn't use up the address's allowance.
    await checkPendingPairings(now);
    checkPairingRate(ctx.ip, now);
    const pollToken = newToken(POLL_TOKEN_PREFIX);
    const row: ConnectSessionRow = {
      id,
      kind: "pair",
      status: "pending",
      userId: null,
      tokenId: null,
      pollTokenHash: hashToken(pollToken),
      clientName: name.slice(0, 100),
      clientDetail: input.client?.detail?.trim().slice(0, 200) || null,
      want: input.want ? JSON.stringify(input.want) : null,
      maxEffect: input.maxEffect ?? "write",
      code: newCode(),
      connections: "[]",
      added: "[]",
      runId: null,
      runOwned: 0,
      waitingFor: null,
      error: null,
      issuedTokenId: null,
      sealedToken: null,
      deliveredAt: null,
      ip: ctx.ip.slice(0, 100),
      version: 0,
      expiresAt: now + PAIRING_TTL_MS,
      settledAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await db.insertInto("connectSession").values(row).execute();
    return { ...(await toConnectSession(row, ctx.requestUrl, null)), pollToken };
  }

  if (!input.want) {
    throw badRequest("Say what to do: want is required with a token", [
      { path: "want", message: "Required" },
    ]);
  }
  const user = creator.identity.user;
  const { count } = await db
    .selectFrom("connectSession")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("userId", "=", user.id)
    .where("status", "in", UNSETTLED)
    .where("expiresAt", ">", now)
    .executeTakeFirstOrThrow();
  if (Number(count) >= MAX_PENDING_PER_USER) {
    throw new ApiError(
      429,
      "RATE_LIMITED",
      `${MAX_PENDING_PER_USER} connect sessions are waiting; cancel some or let them expire`,
      { retryable: true },
    );
  }
  const want = await storedWant(input.want, creator);
  const scope = creator.identity.token.scope;
  const row: ConnectSessionRow = {
    id,
    kind: want.kind,
    status: "pending",
    userId: user.id,
    tokenId: creator.identity.token.id,
    pollTokenHash: null,
    clientName: (scope?.client.name ?? creator.identity.token.name).slice(0, 100),
    clientDetail: scope?.client.detail ?? null,
    want: JSON.stringify(want),
    maxEffect: scope?.maxEffect ?? "write",
    code: newCode(),
    connections: "[]",
    added: "[]",
    runId: null,
    runOwned: 0,
    waitingFor: null,
    error: null,
    issuedTokenId: null,
    sealedToken: null,
    deliveredAt: null,
    ip: null,
    version: 0,
    expiresAt: now + SESSION_TTL_MS,
    settledAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("connectSession").values(row).execute();
  if (want.kind === "repair") {
    const connection = await ownedConnection(user.id, want.connection);
    if (connection.kind === "site") await startRepairRun(row, want.mode ?? "auto");
  }
  const latest = (await load(id)) ?? row;
  return {
    ...(await toConnectSession(
      latest,
      ctx.requestUrl,
      await visibleTo(latest, { kind: "creator", grant: creator.grant }),
    )),
    pollToken: null,
  };
}

/**
 * Starts a repair's sign-in, or joins one already going for the login (which the session then
 * only follows: it never cancels a sign-in it didn't start). A sign-in being cancelled is never
 * joined. Without a bridge the session waits for one (`waitingFor: "bridge"`); anything else that
 * stops the run from starting is what it waits for.
 */
async function startRepairRun(row: ConnectSessionRow, mode: "auto" | "manual"): Promise<void> {
  const want = wantOf(row);
  if (want?.kind !== "repair" || !row.userId) return;
  const connection = await ownedConnection(row.userId, want.connection);
  if (connection.kind !== "site" || !connection.siteId) {
    throw badRequest("Only site logins sign in; authorize OAuth accounts again instead");
  }
  const going = await db
    .selectFrom("siteRun")
    .select("id")
    .where("connectionId", "=", connection.id)
    .where("kind", "=", "sign-in")
    .where("status", "in", [...ACTIVE_RUN_STATUSES])
    .where((eb) => eb.or([eb("control", "is", null), eb("control", "!=", "cancel")]))
    .executeTakeFirst();
  let runId: string;
  if (going) {
    runId = going.id;
  } else {
    try {
      runId = (
        await startSiteRun(row.userId, connection.siteId, {
          kind: "sign-in",
          connection: connection.id,
          mode,
        })
      ).id;
    } catch (error) {
      const e = toApiError(error);
      await change(
        row.id,
        {
          status: "waiting",
          runId: null,
          runOwned: 0,
          waitingFor: e.code === "NO_BRIDGE" ? "bridge" : e.message.slice(0, 300),
          error: null,
        },
        { fromUnsettled: true, live: true },
      );
      return;
    }
  }
  const owned = going ? 0 : 1;
  const followed = await change(
    row.id,
    { status: "working", runId, runOwned: owned, waitingFor: null, error: null },
    { fromUnsettled: true, live: true },
  );
  if (!followed) {
    // Settled (or expired) meanwhile: the sign-in it just started isn't wanted.
    if (owned) await cancelRun({ ...row, runId, runOwned: 1 });
    await current(row.id);
    return;
  }
  await current(row.id);
}

// ---------------------------------------------------------------------------
// Reading over v1
// ---------------------------------------------------------------------------

/** The session a v1 reader may see; anyone else gets "not found". */
async function readable(id: string, reader: SessionReader): Promise<ConnectSessionRow> {
  const row = await load(id);
  const ok =
    row &&
    (reader.kind === "poll"
      ? row.pollTokenHash !== null && row.pollTokenHash === hashToken(reader.token)
      : row.tokenId === reader.tokenId);
  if (!ok) throw notFound("Connect session");
  return row;
}

/**
 * `GET /api/v1/connect-sessions/:id?wait=N`: the session now, or when it next changes (up to
 * `wait` seconds). The pairing token is in the first answer that shows `completed` to the poll
 * token, and never again.
 */
export async function readConnectSession(
  id: string,
  reader: SessionReader,
  opts: { wait?: number; signal?: AbortSignal; requestUrl?: string } = {},
): Promise<ConnectSession> {
  let row = await refresh(await readable(id, reader));
  const waitMs = Math.min(Math.max(opts.wait ?? 0, 0), MAX_WAIT_SECONDS) * 1000;
  if (waitMs > 0 && !isSettled(row.status)) {
    const start = row.version;
    const deadline = Date.now() + waitMs;
    while (!isSettled(row.status) && !opts.signal?.aborted) {
      const left = Math.min(deadline, row.expiresAt) - Date.now();
      if (left <= 0) break;
      const listening = nextChange(id, row.runId ? Math.min(left, RUN_POLL_MS) : left, opts.signal);
      try {
        // Changed between the read and listening?
        const again = await load(id);
        if (!again) throw notFound("Connect session");
        if (again.version !== start) {
          row = again;
          break;
        }
        await listening.changed;
      } finally {
        listening.stop();
      }
      row = await refresh((await load(id)) ?? row);
      if (row.version !== start) break;
    }
    row = await refresh(row);
  }
  const visible = await visibleTo(row, reader);
  if (reader.kind === "poll" && row.status === "completed" && row.sealedToken) {
    const sealed = row.sealedToken;
    const answer = await toConnectSession(
      row,
      opts.requestUrl,
      visible,
      secrets().open<string>(sealed),
    );
    // Nobody is listening any more: leave the token for the next poll.
    if (opts.signal?.aborted) return { ...answer, token: null };
    // Taken once, with the answer ready: whoever clears it first delivers it.
    const taken = await db
      .updateTable("connectSession")
      .set({ sealedToken: null, deliveredAt: Date.now(), updatedAt: Date.now() })
      .where("id", "=", row.id)
      .where("sealedToken", "=", sealed)
      .executeTakeFirst();
    return Number(taken.numUpdatedRows) === 1 ? answer : { ...answer, token: null };
  }
  return toConnectSession(row, opts.requestUrl, visible);
}

/**
 * `DELETE /api/v1/connect-sessions/:id`: an unsettled session is cancelled. So is a completed
 * pairing whose token wasn't collected yet: the app doesn't want it, so the token is revoked.
 */
export async function cancelConnectSession(
  id: string,
  reader: SessionReader,
  requestUrl?: string,
): Promise<ConnectSession> {
  const row = await refresh(await readable(id, reader));
  if (!isSettled(row.status)) {
    if (await change(row.id, { status: "cancelled", waitingFor: null }, { fromUnsettled: true })) {
      await cancelRun(row);
    }
  } else if (row.kind === "pair" && row.status === "completed" && row.sealedToken) {
    const sealed = row.sealedToken;
    const issued = row.issuedTokenId;
    const now = Date.now();
    const undone = await db.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable("connectSession")
        .set((eb) => ({
          status: "cancelled",
          sealedToken: null,
          settledAt: now,
          updatedAt: now,
          version: eb("version", "+", 1),
        }))
        .where("id", "=", row.id)
        .where("status", "=", "completed")
        .where("sealedToken", "=", sealed)
        .executeTakeFirst();
      if (Number(result.numUpdatedRows) !== 1) return false;
      if (issued) {
        await trx.deleteFrom("token").where("id", "=", issued).where("scoped", "=", 1).execute();
      }
      return true;
    });
    if (undone) notify(row.id);
  }
  const latest = (await load(id)) ?? row;
  return toConnectSession(latest, requestUrl, await visibleTo(latest, reader));
}

// ---------------------------------------------------------------------------
// The page (internal API, signed in)
// ---------------------------------------------------------------------------

type Viewer = { id: string };

function refusalFor(row: ConnectSessionRow, viewer: Viewer): ConnectPage["refusal"] {
  if (row.tokenId && row.userId !== viewer.id) return "other-account";
  if (row.kind === "pair" && row.userId && row.userId !== viewer.id) return "other-account";
  if (isSettled(row.status)) return "settled";
  return null;
}

/** The want against the viewer's own apps and sites (what it names may be gone). */
async function pageWant(row: ConnectSessionRow, viewer: Viewer, requestUrl?: string) {
  const want = wantOf(row);
  if (!want) return { want: null, app: null, site: null, connection: null };
  switch (want.kind) {
    case "oauth": {
      const app = await findOAuthApp(viewer.id, want.app);
      const pageWant: ConnectPageWant = {
        kind: "oauth",
        app: app ? { id: app.id, slug: app.slug, name: app.name } : null,
        label: want.label ?? null,
        suggest: want.suggest ?? null,
      };
      return { want: pageWant, app, site: null, connection: null };
    }
    case "site": {
      const site = await findSite(viewer.id, want.site);
      const pageWant: ConnectPageWant = {
        kind: "site",
        site: site ? { id: site.id, slug: site.slug, name: site.name } : null,
        suggest: want.suggest ?? null,
      };
      return { want: pageWant, app: null, site, connection: null };
    }
    case "repair": {
      const connection = await findConnection(viewer.id, want.connection);
      if (!connection) return { want: null, app: null, site: null, connection: null };
      const pageWant: ConnectPageWant = {
        kind: "repair",
        connection: await connectionDto(connection, requestUrl),
        mode: want.mode ?? "auto",
      };
      return { want: pageWant, app: null, site: null, connection };
    }
  }
}

async function candidatesFor(
  want: ConnectPageWant | null,
  viewer: Viewer,
  requestUrl?: string,
): Promise<Connection[]> {
  if (want?.kind === "oauth") {
    return listConnections(
      viewer.id,
      { kind: "oauth", ...(want.app ? { app: want.app.id } : {}) },
      requestUrl,
    );
  }
  if (want?.kind === "site") {
    return listConnections(
      viewer.id,
      { kind: "site", ...(want.site ? { site: want.site.id } : {}) },
      requestUrl,
    );
  }
  return [];
}

async function pageRow(id: string): Promise<ConnectSessionRow> {
  const row = await load(id);
  if (!row) throw notFound("Connect session");
  return refresh(row);
}

/** `GET /api/connect-sessions/:id`: the page's view of a session, for the signed-in user. */
export async function getConnectPage(
  id: string,
  viewer: Viewer,
  requestUrl?: string,
): Promise<ConnectPage> {
  const row = await pageRow(id);
  const refusal = refusalFor(row, viewer);
  const hidden = refusal === "other-account";
  const resolved = hidden ? null : await pageWant(row, viewer, requestUrl);
  const run = row.runId
    ? await db
        .selectFrom("siteRun")
        .select(["id", "siteId", "status", "waitingFor"])
        .where("id", "=", row.runId)
        .executeTakeFirst()
    : undefined;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    code: row.code,
    client: { name: row.clientName, detail: row.clientDetail },
    grants: await grantsTo(row),
    maxEffect: row.maxEffect,
    want: resolved?.want ?? null,
    mayAct: refusal === null,
    refusal,
    candidates:
      refusal === null ? await candidatesFor(resolved?.want ?? null, viewer, requestUrl) : [],
    added: hidden ? [] : await ownIds(viewer.id, parseIds(row.added)),
    connections:
      !hidden && row.status === "completed" && row.userId
        ? await connectionsByIds(row.userId, parseIds(row.connections), requestUrl)
        : [],
    run:
      !hidden && run
        ? { id: run.id, siteId: run.siteId, status: run.status, waitingFor: run.waitingFor }
        : null,
    waitingFor: hidden ? null : row.waitingFor,
    error: hidden ? null : row.error,
    approvedBy: row.kind === "pair" && !hidden ? await weaverUser(row.userId) : null,
    expiresAt: row.expiresAt,
    settledAt: row.settledAt,
    createdAt: row.createdAt,
  };
}

/**
 * The viewer's own connections among `ids`, in order: a pairing anyone may open notes accounts
 * any of them connected on it, and each sees only theirs.
 */
async function ownIds(ownerId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await db
    .selectFrom("connection")
    .select("id")
    .where("ownerId", "=", ownerId)
    .where("id", "in", ids)
    .execute();
  const own = new Set(rows.map((r) => r.id));
  return ids.filter((id) => own.has(id));
}

/** Whether what's picked on a session is granted to an app (pairing, or a scoped creator). */
async function grantsTo(row: ConnectSessionRow): Promise<boolean> {
  if (row.kind === "pair") return true;
  if (!row.tokenId) return false;
  const token = await db
    .selectFrom("token")
    .select("scoped")
    .where("id", "=", row.tokenId)
    .executeTakeFirst();
  return token?.scoped === 1;
}

async function actable(id: string, viewer: Viewer): Promise<ConnectSessionRow> {
  const row = await pageRow(id);
  const refusal = refusalFor(row, viewer);
  if (refusal === "other-account") {
    throw new ApiError(
      403,
      "NOT_ALLOWED",
      "This request is for another Scrape Weaver account: sign in as that account",
    );
  }
  if (refusal === "settled") throw conflict(`This request is ${row.status} already`);
  return row;
}

/** Checks the picked connections against what the session asks for. */
async function checkPicked(
  row: ConnectSessionRow,
  viewer: Viewer,
  ids: string[],
): Promise<string[]> {
  const picked = [...new Set(ids)];
  const want = wantOf(row);
  if (!want) {
    if (picked.length) {
      throw badRequest("This pairing doesn't ask for connections", [
        { path: "connections", message: "Not for a plain pairing" },
      ]);
    }
    return [];
  }
  if (want.kind === "repair") throw badRequest("A repair finishes by itself");
  if (!picked.length) {
    throw badRequest("Pick at least one connection", [
      { path: "connections", message: "Required" },
    ]);
  }
  if (picked.length > 100) throw badRequest("Pick at most 100 connections");
  const rows = await db
    .selectFrom("connection")
    .selectAll()
    .where("ownerId", "=", viewer.id)
    .where("id", "in", picked)
    .execute();
  if (rows.length !== picked.length) {
    throw badRequest("Pick your own connections", [
      { path: "connections", message: "Unknown connection" },
    ]);
  }
  const resolved = await pageWant(row, viewer);
  if (want.kind === "oauth") {
    const apps = new Set(rows.map((r) => r.oauthAppId));
    if (rows.some((r) => r.kind !== "oauth") || apps.size !== 1) {
      throw badRequest("Pick OAuth accounts of one app", [
        { path: "connections", message: "Not accounts of one OAuth app" },
      ]);
    }
    if (resolved.app && !apps.has(resolved.app.id)) {
      throw badRequest(`Pick accounts of ${resolved.app.name}`, [
        { path: "connections", message: "Another OAuth app" },
      ]);
    }
  } else {
    const sites = new Set(rows.map((r) => r.siteId));
    if (rows.some((r) => r.kind !== "site") || sites.size !== 1) {
      throw badRequest("Pick logins of one site", [
        { path: "connections", message: "Not logins of one site" },
      ]);
    }
    if (resolved.site && !sites.has(resolved.site.id)) {
      throw badRequest(`Pick logins of ${resolved.site.name}`, [
        { path: "connections", message: "Another site" },
      ]);
    }
  }
  return picked;
}

/** Refuses a transition that didn't happen: says what the session became meanwhile. */
async function settledMeanwhile(id: string): Promise<never> {
  const latest = await current(id);
  throw conflict(
    latest && isSettled(latest.status)
      ? `This request is ${latest.status} already`
      : "This request changed meanwhile; try again",
  );
}

/** `POST /api/connect-sessions/:id/approve`: allows the app what the person picked. */
export async function approveConnectSession(
  id: string,
  viewer: Viewer,
  input: ConnectApproval,
  requestUrl?: string,
): Promise<ConnectPage> {
  const row = await actable(id, viewer);
  const picked = await checkPicked(row, viewer, input.connections);
  if (row.kind === "pair") {
    const maxEffect: CapabilityEffect = input.maxEffect ?? row.maxEffect;
    // The token and its grant exist before the session says `completed`.
    const minted = await createScopedToken(viewer.id, {
      clientName: row.clientName,
      clientDetail: row.clientDetail,
      maxEffect,
      connections: picked,
    });
    const done = await change(
      row.id,
      {
        status: "completed",
        userId: viewer.id,
        maxEffect,
        connections: JSON.stringify(picked),
        issuedTokenId: minted.id,
        sealedToken: secrets().seal(minted.token),
        waitingFor: null,
      },
      { fromUnsettled: true, live: true },
    );
    if (!done) {
      await revokeScopedToken(minted.id);
      await settledMeanwhile(id);
    }
  } else {
    const grantTo = row.tokenId && (await grantsTo(row)) ? row.tokenId : null;
    // One transaction, the grant first: a poll woken by `completed` already has the connections.
    const done = await db
      .transaction()
      .execute(async (trx) => {
        if (grantTo) await addToGrant(grantTo, picked, trx);
        const changed = await change(
          row.id,
          { status: "completed", connections: JSON.stringify(picked), waitingFor: null },
          { fromUnsettled: true, live: true, trx },
        );
        if (!changed) throw new Refused();
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof Refused) return false;
        throw error;
      });
    if (!done) await settledMeanwhile(id);
    notify(row.id);
  }
  return getConnectPage(id, viewer, requestUrl);
}

/** `POST /api/connect-sessions/:id/decline`. */
export async function declineConnectSession(
  id: string,
  viewer: Viewer,
  requestUrl?: string,
): Promise<ConnectPage> {
  const row = await actable(id, viewer);
  if (await change(row.id, { status: "declined", waitingFor: null }, { fromUnsettled: true })) {
    await cancelRun(row);
  }
  return getConnectPage(id, viewer, requestUrl);
}

/**
 * `POST /api/connect-sessions/:id/oauth`: the provider's URL, to connect a new account (`app`)
 * or authorize one again (`connection`, for repairs). The callback brings the browser back to
 * the page.
 */
export async function startSessionOAuth(
  id: string,
  viewer: Viewer,
  input: ConnectOAuthStart,
  requestUrl?: string,
): Promise<{ url: string; expiresAt: string }> {
  const row = await actable(id, viewer);
  const want = wantOf(row);
  if ("connection" in input) {
    if (want?.kind !== "repair" || want.connection !== input.connection) {
      throw badRequest("Authorize again only the connection this request repairs");
    }
    const connection = await ownedConnection(viewer.id, input.connection);
    if (connection.kind !== "oauth" || !connection.oauthAppId) {
      throw badRequest("Only OAuth accounts are authorized again; sign site logins in instead");
    }
    return startConnect(
      viewer.id,
      connection.oauthAppId,
      { connection: connection.id },
      requestUrl,
      { session: row.id },
    );
  }
  if (want?.kind !== "oauth") throw badRequest("This request doesn't connect OAuth accounts");
  const resolved = await pageWant(row, viewer);
  const app = await findOAuthApp(viewer.id, input.app);
  if (!app) throw notFound("OAuth app");
  if (resolved.app && resolved.app.id !== app.id) {
    throw badRequest(`Connect an account of ${resolved.app.name}`);
  }
  return startConnect(
    viewer.id,
    app.id,
    { label: input.label ?? want.label ?? app.name },
    requestUrl,
    { session: row.id },
  );
}

/**
 * `POST /api/connect-sessions/:id/sign-in`: a repair's sign-in, again, or by hand instead. By hand
 * replaces a sign-in the session started (cancelling it); one it only joined is left alone, so
 * the person finishes or cancels that one first.
 */
export async function startSessionSignIn(
  id: string,
  viewer: Viewer,
  input: { mode?: "auto" | "manual" },
  requestUrl?: string,
): Promise<ConnectPage> {
  const row = await actable(id, viewer);
  const want = wantOf(row);
  if (want?.kind !== "repair") throw badRequest("Only repairs sign in from this page");
  if (row.runId) {
    const run = await db
      .selectFrom("siteRun")
      .select(["status", "control"])
      .where("id", "=", row.runId)
      .executeTakeFirst();
    const going = !!run && (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status);
    if (going && run.control !== "cancel") {
      if (input.mode !== "manual") throw conflict("The sign-in is still going");
      if (row.runOwned !== 1) {
        throw conflict(
          "This login is signing in from somewhere else: finish or cancel that sign-in, then sign in by hand",
        );
      }
    }
    // Let go of the old run first, so its end (it's cancelled next) can't settle the session.
    const released = await change(
      row.id,
      { runId: null, runOwned: 0 },
      { fromUnsettled: true, live: true, run: row.runId },
    );
    if (!released) await settledMeanwhile(id);
    if (going) await cancelRun(row);
  }
  await startRepairRun({ ...row, runId: null, runOwned: 0 }, input.mode ?? want.mode ?? "auto");
  return getConnectPage(id, viewer, requestUrl);
}

/**
 * Called by the OAuth callback when a flow started from a session finished: a repair completes;
 * a new account is noted as added (the person still allows it on the page).
 */
export async function noteOAuthConnected(
  sessionId: string,
  userId: string,
  connectionId: string,
): Promise<void> {
  // Brought up to date first: an overdue session expires rather than completing.
  const row = await current(sessionId);
  if (!row || isSettled(row.status)) return;
  if (refusalFor(row, { id: userId }) !== null) return;
  const want = wantOf(row);
  let changed = true;
  if (want?.kind === "repair") {
    if (want.connection !== connectionId) return;
    changed = await change(
      row.id,
      { status: "completed", connections: JSON.stringify([connectionId]), waitingFor: null },
      { fromUnsettled: true, live: true },
    );
  } else if (want?.kind === "oauth") {
    const added = [...new Set([...parseIds(row.added), connectionId])].slice(-100);
    changed = await change(
      row.id,
      { added: JSON.stringify(added) },
      { fromUnsettled: true, live: true },
    );
  }
  if (!changed) await current(row.id);
}

// ---------------------------------------------------------------------------
// Sweeping
// ---------------------------------------------------------------------------

/**
 * Expires what's overdue and deletes what settled (or expired) more than a day ago. A pairing
 * whose token was never collected takes the token with it.
 */
export async function sweepConnectSessions(now = Date.now()): Promise<number> {
  const overdue = await db
    .selectFrom("connectSession")
    .selectAll()
    .where("status", "in", UNSETTLED)
    .where("expiresAt", "<=", now)
    .execute();
  for (const row of overdue) await refresh(row);
  const old = await db
    .selectFrom("connectSession")
    .select(["id", "issuedTokenId", "sealedToken"])
    .where((eb) =>
      eb.or([eb("settledAt", "<", now - KEEP_MS), eb("expiresAt", "<", now - KEEP_MS)]),
    )
    .execute();
  for (const row of old) {
    if (row.sealedToken && row.issuedTokenId) await revokeScopedToken(row.issuedTokenId);
    await db.deleteFrom("connectSession").where("id", "=", row.id).execute();
  }
  return old.length;
}

export class ConnectSessionSweeper {
  #timer: ReturnType<typeof setInterval> | undefined;

  start(intervalMs = 10 * 60_000): void {
    this.stop();
    this.#timer = setInterval(() => {
      sweepConnectSessions().catch((error: unknown) =>
        console.error("[connect] Sweep failed", error),
      );
    }, intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}

export const connectSweeper = new ConnectSessionSweeper();

const previous = globalThis as { __scrapeWeaverConnectSweeper?: ConnectSessionSweeper };
previous.__scrapeWeaverConnectSweeper?.stop();
previous.__scrapeWeaverConnectSweeper = connectSweeper;
