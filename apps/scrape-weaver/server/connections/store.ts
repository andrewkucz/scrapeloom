/**
 * Connections: accounts requests are made as. A site login (`kind: "site"`) keeps a username,
 * an optional password and TOTP secret, and the session its sign-ins capture
 * (`sites/sessions.ts`). An OAuth account (`kind: "oauth"`) keeps the tokens an OAuth app got.
 *
 * Credentials are sealed (`secrets.ts`) and never leave Scrape Weaver: the DTO (`Connection`
 * from `@scrapeloom/client`) carries a `hint` instead. Only the sign-in runner opens a login
 * (`openLoginCredential`), and only the OAuth module opens tokens.
 */
import type {
  Connection,
  ConnectionKind,
  ConnectionStatus,
  ConnectionUpdate,
  SiteConnectionInput,
} from "@scrapeloom/client";
import { normalizeDomain, normalizeTotpSecret } from "@scrapeloom/sites";
import { ApiError, badRequest, notFound } from "../api-error.ts";
import { db } from "../db/database.ts";
import type { ConnectionRow, OAuthAppRow, SiteRow, SiteSessionRow } from "../db/schema.ts";
import { newId } from "../ids.ts";
import { secrets } from "../secrets.ts";
import { clearSession, siteDomains } from "../sites/sessions.ts";
import { iso, isoOf, PAGES, pageUrl } from "../urls.ts";

/** A site login's secrets. Only the sign-in runner reads them, to type them in the bridge. */
export interface LoginCredential {
  type: "login";
  username?: string;
  password?: string;
  /** Normalized base32. */
  totpSecret?: string;
}

/** An OAuth account's tokens. */
export interface OAuthCredential {
  type: "oauth2";
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms. */
  expiresAt?: number;
  scopes: string[];
  tokenUrl: string;
}

export type StoredCredential = LoginCredential | OAuthCredential;

/** Connections one user may have. */
const MAX_CONNECTIONS = 500;

function parseList(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function loginHint(credential: LoginCredential): string {
  return [
    credential.username || "No username",
    credential.password ? "password saved" : "signs in by hand",
    credential.totpSecret ? "TOTP" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function oauthHint(credential: OAuthCredential): string {
  const scopes = credential.scopes.join(" ") || "no scopes";
  return `OAuth (${scopes})${credential.refreshToken ? "" : " · no refresh token"}`;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/** One of the user's sites, by id or slug. */
export async function resolveSite(ownerId: string, idOrSlug: string): Promise<SiteRow> {
  const site = await db
    .selectFrom("site")
    .selectAll()
    .where("ownerId", "=", ownerId)
    .where((eb) => eb.or([eb("id", "=", idOrSlug), eb("slug", "=", idOrSlug)]))
    .executeTakeFirst();
  if (!site) throw notFound("Site");
  return site;
}

/** One of the user's OAuth apps, by id or slug. */
export async function resolveOAuthApp(ownerId: string, idOrSlug: string): Promise<OAuthAppRow> {
  const app = await db
    .selectFrom("oauthApp")
    .selectAll()
    .where("ownerId", "=", ownerId)
    .where((eb) => eb.or([eb("id", "=", idOrSlug), eb("slug", "=", idOrSlug)]))
    .executeTakeFirst();
  if (!app) throw notFound("OAuth app");
  return app;
}

/** One of the user's connections (a foreign id is "not found", like a missing one). */
export async function ownedConnection(ownerId: string, id: string): Promise<ConnectionRow> {
  const row = await db
    .selectFrom("connection")
    .selectAll()
    .where("id", "=", id)
    .where("ownerId", "=", ownerId)
    .executeTakeFirst();
  if (!row) throw notFound("Connection");
  return row;
}

// ---------------------------------------------------------------------------
// The DTO
// ---------------------------------------------------------------------------

interface Related {
  site: SiteRow | null;
  app: OAuthAppRow | null;
  session: SiteSessionRow | null;
}

function oauthStatus(row: ConnectionRow): { status: ConnectionStatus; detail: string | null } {
  if (row.oauthError) return { status: "needs_reauth", detail: row.oauthError };
  if (row.expiresAt !== null && row.expiresAt <= Date.now()) {
    const credential = secrets().tryOpen<OAuthCredential>(row.credentials);
    if (!credential?.refreshToken) {
      return {
        status: "needs_reauth",
        detail: "The access token expired and there's no refresh token; connect again",
      };
    }
  }
  return { status: "ready", detail: null };
}

function siteStatus(session: SiteSessionRow | null): {
  status: ConnectionStatus;
  detail: string | null;
} {
  if (!session) return { status: "signed_out", detail: "Not signed in yet" };
  switch (session.status) {
    case "authenticated":
      return { status: "ready", detail: null };
    case "expired":
      return { status: "expired", detail: session.checkError ?? "The session expired" };
    case "error":
      return {
        status: "error",
        detail: session.checkError ?? "The session didn't pass its check",
      };
  }
}

export function toConnection(
  row: ConnectionRow,
  related: Related,
  requestUrl?: string,
): Connection {
  const { site, app, session } = related;
  const { status, detail } = row.kind === "oauth" ? oauthStatus(row) : siteStatus(session);
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    site: site ? { id: site.id, slug: site.slug, name: site.name } : null,
    app: app ? { id: app.id, slug: app.slug, name: app.name } : null,
    status,
    statusDetail: detail,
    hint: row.hint,
    scopes: parseList(row.scopes),
    expiresAt: iso(row.kind === "oauth" ? row.expiresAt : (session?.expiresAt ?? null)),
    session: session
      ? {
          status: session.status,
          authenticatedAt: isoOf(session.authenticatedAt),
          checkedAt: iso(session.checkedAt),
          checkError: session.checkError,
          expiresAt: iso(session.expiresAt),
        }
      : null,
    domains: site
      ? siteDomains(site)
      : app
        ? parseList(app.apiDomains).map(normalizeDomain).filter(Boolean)
        : [],
    url: pageUrl(PAGES.connection(row.id), requestUrl),
    createdAt: isoOf(row.createdAt),
    updatedAt: isoOf(row.updatedAt),
  };
}

async function withRelated(rows: ConnectionRow[], requestUrl?: string): Promise<Connection[]> {
  if (!rows.length) return [];
  const siteIds = [...new Set(rows.map((r) => r.siteId).filter((x): x is string => !!x))];
  const appIds = [...new Set(rows.map((r) => r.oauthAppId).filter((x): x is string => !!x))];
  const siteRowIds = rows.filter((r) => r.kind === "site").map((r) => r.id);
  const [sites, apps, sessions] = await Promise.all([
    siteIds.length
      ? db.selectFrom("site").selectAll().where("id", "in", siteIds).execute()
      : Promise.resolve([] as SiteRow[]),
    appIds.length
      ? db.selectFrom("oauthApp").selectAll().where("id", "in", appIds).execute()
      : Promise.resolve([] as OAuthAppRow[]),
    siteRowIds.length
      ? db.selectFrom("siteSession").selectAll().where("connectionId", "in", siteRowIds).execute()
      : Promise.resolve([] as SiteSessionRow[]),
  ]);
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const appById = new Map(apps.map((a) => [a.id, a]));
  const sessionById = new Map(sessions.map((s) => [s.connectionId, s]));
  return rows.map((row) =>
    toConnection(
      row,
      {
        site: row.siteId ? (siteById.get(row.siteId) ?? null) : null,
        app: row.oauthAppId ? (appById.get(row.oauthAppId) ?? null) : null,
        session: sessionById.get(row.id) ?? null,
      },
      requestUrl,
    ),
  );
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface ConnectionFilter {
  /** A site id or slug. */
  site?: string;
  /** An OAuth app id or slug. */
  app?: string;
  kind?: ConnectionKind;
}

export async function listConnections(
  ownerId: string,
  filter: ConnectionFilter = {},
  requestUrl?: string,
): Promise<Connection[]> {
  let query = db.selectFrom("connection").selectAll().where("ownerId", "=", ownerId);
  if (filter.kind) query = query.where("kind", "=", filter.kind);
  if (filter.site) query = query.where("siteId", "=", (await resolveSite(ownerId, filter.site)).id);
  if (filter.app) {
    query = query.where("oauthAppId", "=", (await resolveOAuthApp(ownerId, filter.app)).id);
  }
  const rows = await query.orderBy("createdAt", "desc").execute();
  return withRelated(rows, requestUrl);
}

export async function getConnection(
  ownerId: string,
  id: string,
  requestUrl?: string,
): Promise<Connection> {
  const row = await ownedConnection(ownerId, id);
  return (await withRelated([row], requestUrl))[0]!;
}

/** The user's connections with these ids, in that order (missing ones are left out). */
export async function connectionsByIds(
  ownerId: string,
  ids: string[],
  requestUrl?: string,
): Promise<Connection[]> {
  if (!ids.length) return [];
  const rows = await db
    .selectFrom("connection")
    .selectAll()
    .where("ownerId", "=", ownerId)
    .where("id", "in", ids)
    .execute();
  const byId = new Map(rows.map((r) => [r.id, r]));
  return withRelated(
    ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
    requestUrl,
  );
}

/** The DTO of a row the caller already holds. */
export async function connectionDto(row: ConnectionRow, requestUrl?: string): Promise<Connection> {
  return (await withRelated([row], requestUrl))[0]!;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function totpOrThrow(input: string): string {
  try {
    return normalizeTotpSecret(input);
  } catch {
    throw badRequest("The TOTP secret isn't a base32 secret or an otpauth:// link", [
      { path: "totpSecret", message: "Invalid secret" },
    ]);
  }
}

/** Applies an update to a login: omitted fields keep their value, `""` clears one. */
function nextLogin(previous: LoginCredential, patch: ConnectionUpdate): LoginCredential {
  const username = (patch.username ?? previous.username)?.trim();
  const password = patch.password ?? previous.password;
  const totpSecret =
    patch.totpSecret === undefined
      ? previous.totpSecret
      : patch.totpSecret
        ? totpOrThrow(patch.totpSecret)
        : undefined;
  return {
    type: "login",
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(totpSecret ? { totpSecret } : {}),
  };
}

async function ensureRoom(ownerId: string) {
  const { count } = await db
    .selectFrom("connection")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("ownerId", "=", ownerId)
    .executeTakeFirstOrThrow();
  if (Number(count) >= MAX_CONNECTIONS) {
    throw new ApiError(
      409,
      "CONFLICT",
      `You have ${MAX_CONNECTIONS} connections; delete one first`,
    );
  }
}

function cleanLabel(label: string): string {
  const out = label.trim().slice(0, 200);
  if (!out)
    throw badRequest("Give the connection a label", [{ path: "label", message: "Required" }]);
  return out;
}

/** A new site login (not signed in yet: start a sign-in to capture its session). */
export async function createSiteConnection(
  ownerId: string,
  input: SiteConnectionInput,
  requestUrl?: string,
): Promise<Connection> {
  const site = await resolveSite(ownerId, input.site);
  await ensureRoom(ownerId);
  const credential = nextLogin({ type: "login" }, input);
  const now = Date.now();
  const row: ConnectionRow = {
    id: newId(),
    ownerId,
    kind: "site",
    siteId: site.id,
    oauthAppId: null,
    label: cleanLabel(input.label),
    credentials: secrets().seal(credential),
    hint: loginHint(credential),
    scopes: "[]",
    expiresAt: null,
    oauthError: null,
    lastUsedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("connection").values(row).execute();
  return toConnection(row, { site, app: null, session: null }, requestUrl);
}

/** Stores a new OAuth account (from the OAuth callback). */
export async function createOAuthConnection(input: {
  ownerId: string;
  app: OAuthAppRow;
  label: string;
  credential: OAuthCredential;
}): Promise<ConnectionRow> {
  await ensureRoom(input.ownerId);
  const now = Date.now();
  const row: ConnectionRow = {
    id: newId(),
    ownerId: input.ownerId,
    kind: "oauth",
    siteId: null,
    oauthAppId: input.app.id,
    label: input.label.trim().slice(0, 200) || input.app.name,
    credentials: secrets().seal(input.credential),
    hint: oauthHint(input.credential),
    scopes: JSON.stringify(input.credential.scopes),
    expiresAt: input.credential.expiresAt ?? null,
    oauthError: null,
    lastUsedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("connection").values(row).execute();
  return row;
}

/** Saves refreshed (or failed) OAuth tokens. */
export async function storeOAuthCredential(id: string, credential: OAuthCredential): Promise<void> {
  await db
    .updateTable("connection")
    .set({
      credentials: secrets().seal(credential),
      hint: oauthHint(credential),
      scopes: JSON.stringify(credential.scopes),
      expiresAt: credential.expiresAt ?? null,
      oauthError: null,
      updatedAt: Date.now(),
    })
    .where("id", "=", id)
    .execute();
}

export async function setOAuthError(id: string, message: string): Promise<void> {
  await db
    .updateTable("connection")
    .set({ oauthError: message.slice(0, 500), updatedAt: Date.now() })
    .where("id", "=", id)
    .execute();
}

/**
 * Updates a connection. Site logins: label, username, password, TOTP (a new username signs the
 * connection out, since its session is another account's). OAuth accounts: the label only.
 */
export async function updateConnection(
  ownerId: string,
  id: string,
  patch: ConnectionUpdate,
  requestUrl?: string,
): Promise<Connection> {
  const row = await ownedConnection(ownerId, id);
  const set: Partial<ConnectionRow> = { updatedAt: Date.now() };
  if (patch.label !== undefined) set.label = cleanLabel(patch.label);
  const credentialFields = [patch.username, patch.password, patch.totpSecret].some(
    (v) => v !== undefined,
  );
  if (credentialFields) {
    if (row.kind !== "site") {
      throw badRequest("OAuth accounts have no username, password or TOTP; connect again instead");
    }
    const previous = secrets().open<LoginCredential>(row.credentials);
    const next = nextLogin(previous, patch);
    set.credentials = secrets().seal(next);
    set.hint = loginHint(next);
    if ((next.username ?? "") !== (previous.username ?? "")) await clearSession(row.id);
  }
  await db.updateTable("connection").set(set).where("id", "=", row.id).execute();
  return getConnection(ownerId, id, requestUrl);
}

export async function deleteConnection(ownerId: string, id: string): Promise<void> {
  const row = await ownedConnection(ownerId, id);
  // The session row cascades with the connection.
  await db.deleteFrom("connection").where("id", "=", row.id).execute();
}

/** Notes that a connection was just used (at most once a minute). */
export async function touchConnection(
  row: Pick<ConnectionRow, "id" | "lastUsedAt">,
): Promise<void> {
  const now = Date.now();
  if (row.lastUsedAt !== null && now - row.lastUsedAt < 60_000) return;
  await db.updateTable("connection").set({ lastUsedAt: now }).where("id", "=", row.id).execute();
}

/**
 * A site login's secrets, for the sign-in runner only: it types them in the bridge one
 * `fillSecret` at a time and never logs or stores them anywhere else.
 */
export async function openLoginCredential(
  ownerId: string,
  id: string,
): Promise<{ row: ConnectionRow; credential: LoginCredential }> {
  const row = await ownedConnection(ownerId, id);
  if (row.kind !== "site") throw badRequest(`"${row.label}" isn't a site login`);
  const credential = secrets().open<StoredCredential>(row.credentials);
  if (credential.type !== "login") throw badRequest(`"${row.label}" isn't a site login`);
  return { row, credential };
}
