/**
 * Site sessions: a site login's signed-in browser state (`SessionState`: cookies, local
 * storage, the user agent), sealed at rest, one per connection. The sign-in runner saves one;
 * the proxy, capability runs and scraper runs use it through `sessionFor`, which binds it to
 * the site's domains; checks tell whether it's still signed in.
 *
 * - HTTP checks (`check.mode: "http"`) run here, from the server.
 * - Browser checks need the owner's bridge. The sites module registers how to run one with
 *   `setBrowserSessionCheck`; until it does, they answer `inconclusive`.
 */
import {
  type CheckOutcome,
  checkSession,
  type FetchLike,
  expiryHint,
  normalizeDomain,
  parseSignIn,
  type Session,
  SessionError,
  sessionFromState,
  type SessionState,
  type SignInDefinition,
  type StorageCookie,
} from "@scrapeloom/sites";
import { ApiError, notFound } from "../api-error.ts";
import { guardedFetch } from "../connections/fetch.ts";
import { db } from "../db/database.ts";
import type { ConnectionRow, SiteRow, SiteSessionRow } from "../db/schema.ts";
import { envInt } from "../env.ts";
import { secrets } from "../secrets.ts";

/** Hours between scheduled HTTP checks of a signed-in session. */
export const CHECK_INTERVAL_MS = envInt("SCRAPE_WEAVER_SESSION_CHECK_HOURS", 6) * 60 * 60 * 1000;
/** After an inconclusive check (an outage, a bot wall), try again sooner. */
const RETRY_INCONCLUSIVE_MS = 60 * 60 * 1000;

export interface ActiveSignIn {
  id: string;
  version: number;
  definition: SignInDefinition;
}

/** A site's domains, normalized (each covers its subdomains). */
export function siteDomains(site: Pick<SiteRow, "domains">): string[] {
  try {
    const list = JSON.parse(site.domains) as unknown;
    return Array.isArray(list)
      ? list
          .filter((d): d is string => typeof d === "string")
          .map(normalizeDomain)
          .filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

export async function getSite(siteId: string): Promise<SiteRow> {
  const site = await db.selectFrom("site").selectAll().where("id", "=", siteId).executeTakeFirst();
  if (!site) throw notFound("Site");
  return site;
}

/** The site's active sign-in definition, parsed; null when it has none (or it doesn't parse). */
export async function activeSignIn(siteId: string): Promise<ActiveSignIn | null> {
  const row = await db
    .selectFrom("siteSignInVersion")
    .select(["id", "version", "definition"])
    .where("siteId", "=", siteId)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (!row) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(row.definition);
  } catch {
    return null;
  }
  const parsed = parseSignIn(raw);
  return parsed.ok ? { id: row.id, version: row.version, definition: parsed.definition } : null;
}

export async function sessionRow(connectionId: string): Promise<SiteSessionRow | null> {
  const row = await db
    .selectFrom("siteSession")
    .selectAll()
    .where("connectionId", "=", connectionId)
    .executeTakeFirst();
  return row ?? null;
}

/** The connection's session with its state opened; null when it has none or it can't be read. */
export async function loadSession(
  connectionId: string,
): Promise<{ row: SiteSessionRow; state: SessionState } | null> {
  const row = await sessionRow(connectionId);
  if (!row) return null;
  const state = secrets().tryOpen<SessionState>(row.state);
  return state ? { row, state } : null;
}

/**
 * Stores what a sign-in captured, replacing any previous session. `status: "error"` keeps a
 * session whose check didn't pass yet (people can still check it again later).
 */
export async function saveSession(input: {
  connection: Pick<ConnectionRow, "id" | "siteId">;
  state: SessionState;
  signInVersionId: string | null;
  signIn?: SignInDefinition | null;
  status?: "authenticated" | "error";
  checkError?: string | null;
}): Promise<SiteSessionRow> {
  const { connection } = input;
  if (!connection.siteId) throw new ApiError(400, "BAD_REQUEST", "Not a site login");
  const now = Date.now();
  const status = input.status ?? "authenticated";
  const row: SiteSessionRow = {
    connectionId: connection.id,
    siteId: connection.siteId,
    status,
    state: secrets().seal(input.state),
    signInVersionId: input.signInVersionId,
    authenticatedAt: now,
    checkedAt: status === "authenticated" ? now : null,
    checkError: input.checkError ?? null,
    expiresAt: expiryHint(input.signIn ?? null, input.state.storageState.cookies),
    nextCheckAt:
      status === "authenticated" && input.signIn?.check.mode === "http"
        ? now + CHECK_INTERVAL_MS
        : null,
    updatedAt: now,
  };
  await db
    .insertInto("siteSession")
    .values(row)
    .onConflict((oc) =>
      oc.column("connectionId").doUpdateSet({
        siteId: row.siteId,
        status: row.status,
        state: row.state,
        signInVersionId: row.signInVersionId,
        authenticatedAt: row.authenticatedAt,
        checkedAt: row.checkedAt,
        checkError: row.checkError,
        expiresAt: row.expiresAt,
        nextCheckAt: row.nextCheckAt,
        updatedAt: row.updatedAt,
      }),
    )
    .execute();
  await db
    .updateTable("connection")
    .set({ updatedAt: now })
    .where("id", "=", connection.id)
    .execute();
  return row;
}

/** Keeps cookies the site set or rotated while answering (proxy, runs, checks). */
export async function persistCookies(
  connectionId: string,
  cookies: StorageCookie[],
  signIn?: SignInDefinition | null,
): Promise<void> {
  const latest = await loadSession(connectionId);
  if (!latest) return;
  const next: SessionState = {
    ...latest.state,
    storageState: { ...latest.state.storageState, cookies },
  };
  await db
    .updateTable("siteSession")
    .set({
      state: secrets().seal(next),
      expiresAt: expiryHint(signIn ?? null, cookies) ?? latest.row.expiresAt,
      updatedAt: Date.now(),
    })
    .where("connectionId", "=", connectionId)
    .execute();
}

/** Signs a connection out: forgets its session. */
export async function clearSession(connectionId: string): Promise<void> {
  await db.deleteFrom("siteSession").where("connectionId", "=", connectionId).execute();
}

/** A session ready for requests, with what it came from. */
export interface UsableSession {
  session: Session;
  site: SiteRow;
  domains: string[];
  signIn: ActiveSignIn | null;
  row: SiteSessionRow;
  state: SessionState;
  /** Saves cookies the site rotated (pass the session fetch's `cookies` when `changed`). */
  persist: (cookies: StorageCookie[]) => Promise<void>;
}

const signInRequired = (message: string) => new ApiError(409, "SIGN_IN_REQUIRED", message);

/**
 * The session to send a site login's requests with, bound to the site's domains. Throws
 * `SIGN_IN_REQUIRED` when the connection isn't signed in, its session expired, or it never
 * passed its check.
 */
export async function sessionFor(connection: ConnectionRow): Promise<UsableSession> {
  if (connection.kind !== "site" || !connection.siteId) {
    throw new ApiError(400, "BAD_REQUEST", "This connection isn't a site login");
  }
  const site = await getSite(connection.siteId);
  const loaded = await loadSession(connection.id);
  if (!loaded) {
    throw signInRequired(`"${connection.label}" isn't signed in to ${site.name} yet`);
  }
  const { row, state } = loaded;
  if (row.status === "expired") {
    throw signInRequired(
      `The ${site.name} session of "${connection.label}" expired${row.checkError ? ` (${row.checkError})` : ""}; sign in again`,
    );
  }
  if (row.status !== "authenticated") {
    throw signInRequired(
      `The ${site.name} session of "${connection.label}" didn't pass its check${row.checkError ? `: ${row.checkError}` : ""}`,
    );
  }
  const domains = siteDomains(site);
  const signIn = await activeSignIn(site.id);
  let session: Session;
  try {
    session = sessionFromState(state, signIn?.definition ?? null, domains);
  } catch (error) {
    if (error instanceof SessionError) throw signInRequired(error.message);
    throw error;
  }
  return {
    session,
    site,
    domains,
    signIn,
    row,
    state,
    persist: (cookies) => persistCookies(connection.id, cookies, signIn?.definition ?? null),
  };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

export interface BrowserCheckInput {
  connection: ConnectionRow;
  site: SiteRow;
  domains: string[];
  signIn: ActiveSignIn;
  state: SessionState;
  signal?: AbortSignal;
}

/**
 * Runs a browser check in the owner's bridge. Returns the outcome, and the session's state
 * after the check when the browser changed it (rotated cookies), to save.
 */
export type BrowserSessionCheck = (
  input: BrowserCheckInput,
) => Promise<Pick<CheckOutcome, "outcome" | "detail"> & { state?: SessionState }>;

let browserCheck: BrowserSessionCheck | null = null;

/** Registers how browser checks run (the sites module does, with the bridge). */
export function setBrowserSessionCheck(fn: BrowserSessionCheck | null): void {
  browserCheck = fn;
}

export interface SessionCheckResult {
  outcome: CheckOutcome["outcome"];
  detail: string;
  mode: "http" | "browser";
  checkedAt: number;
  /** The session's status after the check. */
  status: SiteSessionRow["status"];
}

/**
 * Checks whether a site login is still signed in, and records the outcome:
 *
 * - `authenticated`: the session is usable (again).
 * - `expired`: it's marked expired; requests with it fail with `SIGN_IN_REQUIRED`.
 * - `inconclusive` (a 403, a 5xx, a network error, no bridge for a browser check): its status
 *   stays and the reason is kept; the scheduler tries again sooner.
 */
export async function checkSiteSession(
  connection: ConnectionRow,
  opts: { signal?: AbortSignal; fetch?: FetchLike } = {},
): Promise<SessionCheckResult> {
  if (connection.kind !== "site" || !connection.siteId) {
    throw new ApiError(400, "BAD_REQUEST", "Only site logins have sessions to check");
  }
  const site = await getSite(connection.siteId);
  const loaded = await loadSession(connection.id);
  if (!loaded) throw signInRequired(`"${connection.label}" isn't signed in to ${site.name} yet`);
  const signIn = await activeSignIn(site.id);
  if (!signIn) {
    throw new ApiError(
      409,
      "CONFLICT",
      `${site.name} has no active sign-in definition, so there's nothing to check the session with`,
    );
  }
  const domains = siteDomains(site);
  const { definition } = signIn;
  const mode = definition.check.mode;
  let outcome: CheckOutcome["outcome"] = "inconclusive";
  let detail = "";
  let cookies: StorageCookie[] | null = null;
  let nextState: SessionState | null = null;

  if (mode === "http") {
    let session: Session | null = null;
    try {
      session = sessionFromState(loaded.state, definition, domains);
    } catch (error) {
      if (!(error instanceof SessionError)) throw error;
      outcome = "expired";
      detail = error.message;
    }
    if (session) {
      const result = await checkSession({
        check: definition.check,
        session,
        fetch: opts.fetch ?? guardedFetch({ signal: opts.signal }),
        signal: opts.signal,
      });
      outcome = result.outcome;
      detail = result.detail;
      if (result.cookiesChanged) cookies = result.cookies;
    }
  } else if (browserCheck) {
    const result = await browserCheck({
      connection,
      site,
      domains,
      signIn,
      state: loaded.state,
      signal: opts.signal,
    });
    outcome = result.outcome;
    detail = result.detail;
    nextState = result.state ?? null;
  } else {
    outcome = "inconclusive";
    detail = "Browser checks aren't available on this server";
  }

  const now = Date.now();
  const previous = loaded.row.status;
  const status: SiteSessionRow["status"] =
    outcome === "authenticated" ? "authenticated" : outcome === "expired" ? "expired" : previous;
  const state =
    nextState ??
    (cookies ? { ...loaded.state, storageState: { ...loaded.state.storageState, cookies } } : null);
  await db
    .updateTable("siteSession")
    .set({
      status,
      checkedAt: now,
      checkError: outcome === "authenticated" ? null : detail.slice(0, 500),
      nextCheckAt:
        mode !== "http" || status === "expired"
          ? null
          : now + (outcome === "inconclusive" ? RETRY_INCONCLUSIVE_MS : CHECK_INTERVAL_MS),
      ...(state
        ? {
            state: secrets().seal(state),
            expiresAt: expiryHint(definition, state.storageState.cookies),
          }
        : {}),
      updatedAt: now,
    })
    .where("connectionId", "=", connection.id)
    .execute();
  return { outcome, detail, mode, checkedAt: now, status };
}

/** HTTP-checked sessions due for a check, oldest first (for the sites module's scheduler). */
export async function dueSessionChecks(now = Date.now(), limit = 20): Promise<ConnectionRow[]> {
  return db
    .selectFrom("siteSession")
    .innerJoin("connection", "connection.id", "siteSession.connectionId")
    .selectAll("connection")
    .where("siteSession.nextCheckAt", "is not", null)
    .where("siteSession.nextCheckAt", "<=", now)
    .orderBy("siteSession.nextCheckAt", "asc")
    .limit(limit)
    .execute();
}
