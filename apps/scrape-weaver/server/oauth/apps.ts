/**
 * OAuth apps: OAuth 2 clients (authorization code + PKCE) their owner connects accounts with.
 * The client secret is sealed and never returned (`hasClientSecret` says whether there is one).
 * `apiDomains` bounds where the proxy may send the app's tokens.
 */
import type { OAuthApp } from "@scrapeloom/client";
import { normalizeDomain } from "@scrapeloom/sites";
import { badRequest, conflict } from "../api-error.ts";
import { hostRefusal, privateHostsAllowed } from "../connections/fetch.ts";
import { resolveOAuthApp } from "../connections/store.ts";
import { db } from "../db/database.ts";
import type { OAuthAppRow } from "../db/schema.ts";
import { newId } from "../ids.ts";
import { slugify } from "../scrapers/store.ts";
import { secrets } from "../secrets.ts";
import type { OAuthAppInput } from "../types.ts";
import { isoOf, oauthRedirectUri } from "../urls.ts";

/** Authorization parameters the flow sets itself. */
const RESERVED_PARAMS = new Set([
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "scope",
  "code_challenge",
  "code_challenge_method",
]);
const MAX_APPS = 100;

function parseJson<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

export function appScopes(app: OAuthAppRow): string[] {
  return parseJson<string[]>(app.scopes, []);
}

export function appAuthParams(app: OAuthAppRow): Record<string, string> {
  return parseJson<Record<string, string>>(app.authParams, {});
}

export function appApiDomains(app: OAuthAppRow): string[] {
  return parseJson<string[]>(app.apiDomains, []).map(normalizeDomain).filter(Boolean);
}

/** The app's client secret, opened; null for public clients. */
export function appClientSecret(app: OAuthAppRow): string | null {
  return app.clientSecret ? secrets().open<string>(app.clientSecret) : null;
}

export function toOAuthApp(
  app: OAuthAppRow,
  connectionCount: number,
  requestUrl?: string,
): OAuthApp {
  return {
    id: app.id,
    slug: app.slug,
    name: app.name,
    clientId: app.clientId,
    hasClientSecret: app.clientSecret !== null,
    authorizationUrl: app.authorizationUrl,
    tokenUrl: app.tokenUrl,
    scopes: appScopes(app),
    authParams: appAuthParams(app),
    apiDomains: appApiDomains(app),
    redirectUri: oauthRedirectUri(requestUrl),
    connectionCount,
    createdAt: isoOf(app.createdAt),
    updatedAt: isoOf(app.updatedAt),
  };
}

async function counts(appIds: string[]): Promise<Map<string, number>> {
  if (!appIds.length) return new Map();
  const rows = await db
    .selectFrom("connection")
    .select(["oauthAppId", (eb) => eb.fn.countAll<number>().as("n")])
    .where("oauthAppId", "in", appIds)
    .groupBy("oauthAppId")
    .execute();
  return new Map(rows.map((r) => [r.oauthAppId!, Number(r.n)]));
}

export async function listOAuthApps(ownerId: string, requestUrl?: string): Promise<OAuthApp[]> {
  const rows = await db
    .selectFrom("oauthApp")
    .selectAll()
    .where("ownerId", "=", ownerId)
    .orderBy("name", "asc")
    .execute();
  const n = await counts(rows.map((r) => r.id));
  return rows.map((row) => toOAuthApp(row, n.get(row.id) ?? 0, requestUrl));
}

export async function getOAuthApp(
  ownerId: string,
  idOrSlug: string,
  requestUrl?: string,
): Promise<OAuthApp> {
  const row = await resolveOAuthApp(ownerId, idOrSlug);
  return toOAuthApp(row, (await counts([row.id])).get(row.id) ?? 0, requestUrl);
}

function endpoint(value: string, field: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw badRequest(`The ${field} isn't a URL`, [{ path: field, message: "Not a URL" }]);
  }
  const local = url.protocol === "http:" && privateHostsAllowed();
  if (url.protocol !== "https:" && !local) {
    throw badRequest(`The ${field} must use https`, [{ path: field, message: "Use https" }]);
  }
  const refused = hostRefusal(url.toString());
  if (refused) throw badRequest(refused, [{ path: field, message: refused }]);
  return url.toString();
}

function cleanParams(params: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    const k = key.trim();
    if (!k) continue;
    if (RESERVED_PARAMS.has(k.toLowerCase())) {
      throw badRequest(`"${k}" is set by Scrape Weaver; leave it out of the parameters`, [
        { path: `authParams.${k}`, message: "Reserved" },
      ]);
    }
    out[k] = String(value);
  }
  return out;
}

function cleanDomains(domains: string[] | undefined): string[] {
  const out = [...new Set((domains ?? []).map(normalizeDomain).filter(Boolean))];
  for (const d of out) {
    const refused = hostRefusal(`https://${d}/`);
    if (refused || !/^[a-z0-9.-]+$/.test(d)) {
      throw badRequest(`"${d}" can't be an API domain`, [
        { path: "apiDomains", message: refused ?? "Not a domain" },
      ]);
    }
  }
  return out;
}

function cleanScopes(scopes: string[] | undefined): string[] {
  return [...new Set((scopes ?? []).map((s) => s.trim()).filter(Boolean))];
}

async function freeSlug(ownerId: string, base: string, exceptId?: string): Promise<string> {
  const taken = new Set(
    (
      await db
        .selectFrom("oauthApp")
        .select(["id", "slug"])
        .where("ownerId", "=", ownerId)
        .execute()
    )
      .filter((r) => r.id !== exceptId)
      .map((r) => r.slug),
  );
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * A caller's slug, normalized rather than refused (`Scrapbook_Google--x` → `scrapbook-google-x`):
 * callers that make slugs from their own ids get one that works, and the answer says which.
 */
function cleanSlug(slug: string): string {
  const out = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  if (!out) {
    throw badRequest("A slug needs at least one letter or digit", [
      { path: "slug", message: "Use letters, digits and dashes" },
    ]);
  }
  return out;
}

export async function createOAuthApp(
  ownerId: string,
  input: OAuthAppInput,
  requestUrl?: string,
): Promise<OAuthApp> {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw badRequest("Give the app a name", [{ path: "name", message: "Required" }]);
  const { count } = await db
    .selectFrom("oauthApp")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("ownerId", "=", ownerId)
    .executeTakeFirstOrThrow();
  if (Number(count) >= MAX_APPS)
    throw conflict(`You have ${MAX_APPS} OAuth apps; delete one first`);
  let slug: string;
  if (input.slug) {
    slug = cleanSlug(input.slug);
    const clash = await db
      .selectFrom("oauthApp")
      .select("id")
      .where("ownerId", "=", ownerId)
      .where("slug", "=", slug)
      .executeTakeFirst();
    if (clash) throw conflict(`You already have an OAuth app called "${slug}"`);
  } else {
    slug = await freeSlug(ownerId, slugify(name) === "scraper" ? "app" : slugify(name));
  }
  const now = Date.now();
  const row: OAuthAppRow = {
    id: newId(),
    ownerId,
    slug,
    name,
    clientId: input.clientId.trim(),
    clientSecret: input.clientSecret ? secrets().seal(input.clientSecret) : null,
    authorizationUrl: endpoint(input.authorizationUrl, "authorizationUrl"),
    tokenUrl: endpoint(input.tokenUrl, "tokenUrl"),
    scopes: JSON.stringify(cleanScopes(input.scopes)),
    authParams: JSON.stringify(cleanParams(input.authParams)),
    apiDomains: JSON.stringify(cleanDomains(input.apiDomains)),
    createdAt: now,
    updatedAt: now,
  };
  if (!row.clientId)
    throw badRequest("The client id is required", [{ path: "clientId", message: "Required" }]);
  await db.insertInto("oauthApp").values(row).execute();
  return toOAuthApp(row, 0, requestUrl);
}

/** Set on an app's accounts when its token URL or client id changes. */
export const ENDPOINT_CHANGED =
  "The OAuth app's token URL or client ID changed; connect the account again";

/**
 * Updates an app; omitted fields keep their value (`clientSecret: null` removes the secret).
 *
 * A new token URL or client id is a new client as far as its tokens go: the saved client
 * secret is dropped unless the same request sends one, and every account connected with the
 * app must connect again (refresh tokens and the secret never go to an endpoint they weren't
 * issued for).
 */
export async function updateOAuthApp(
  ownerId: string,
  idOrSlug: string,
  patch: Partial<OAuthAppInput>,
  requestUrl?: string,
): Promise<OAuthApp> {
  const row = await resolveOAuthApp(ownerId, idOrSlug);
  const set: Partial<OAuthAppRow> = { updatedAt: Date.now() };
  if (patch.name !== undefined) {
    const name = patch.name.trim().slice(0, 100);
    if (!name) throw badRequest("Give the app a name", [{ path: "name", message: "Required" }]);
    set.name = name;
  }
  if (patch.slug !== undefined && patch.slug !== row.slug) {
    const slug = cleanSlug(patch.slug);
    const clash = await db
      .selectFrom("oauthApp")
      .select("id")
      .where("ownerId", "=", ownerId)
      .where("slug", "=", slug)
      .where("id", "!=", row.id)
      .executeTakeFirst();
    if (clash) throw conflict(`You already have an OAuth app called "${slug}"`);
    set.slug = slug;
  }
  if (patch.clientId !== undefined) {
    const clientId = patch.clientId.trim();
    if (!clientId)
      throw badRequest("The client id is required", [{ path: "clientId", message: "Required" }]);
    set.clientId = clientId;
  }
  if (patch.clientSecret !== undefined) {
    set.clientSecret = patch.clientSecret ? secrets().seal(patch.clientSecret) : null;
  }
  if (patch.authorizationUrl !== undefined) {
    set.authorizationUrl = endpoint(patch.authorizationUrl, "authorizationUrl");
  }
  if (patch.tokenUrl !== undefined) set.tokenUrl = endpoint(patch.tokenUrl, "tokenUrl");
  if (patch.scopes !== undefined) set.scopes = JSON.stringify(cleanScopes(patch.scopes));
  if (patch.authParams !== undefined) {
    set.authParams = JSON.stringify(cleanParams(patch.authParams));
  }
  if (patch.apiDomains !== undefined) {
    set.apiDomains = JSON.stringify(cleanDomains(patch.apiDomains));
  }
  const newClient =
    (set.tokenUrl !== undefined && set.tokenUrl !== row.tokenUrl) ||
    (set.clientId !== undefined && set.clientId !== row.clientId);
  if (newClient && patch.clientSecret === undefined) set.clientSecret = null;
  await db.transaction().execute(async (trx) => {
    await trx.updateTable("oauthApp").set(set).where("id", "=", row.id).execute();
    if (newClient) {
      await trx
        .updateTable("connection")
        .set({ oauthError: ENDPOINT_CHANGED, updatedAt: Date.now() })
        .where("oauthAppId", "=", row.id)
        .where("kind", "=", "oauth")
        .execute();
    }
  });
  return getOAuthApp(ownerId, row.id, requestUrl);
}

/** Deletes an app and every account connected with it. */
export async function deleteOAuthApp(ownerId: string, idOrSlug: string): Promise<void> {
  const row = await resolveOAuthApp(ownerId, idOrSlug);
  await db.deleteFrom("oauthApp").where("id", "=", row.id).execute();
}
