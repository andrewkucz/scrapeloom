/**
 * Sites: websites their owner signs in to. A site is a start URL and a set of domains, with
 * versioned sign-in definitions (`siteSignInVersion`), versioned capabilities
 * (`siteCapabilityVersion`), logins (connections of kind `site`, with their sessions) and a log
 * of runs (`siteRun`).
 *
 * Versions go draft → tested → active → retired. Saving always adds a new draft; a version
 * becomes tested when a sign-in (or a capability test) succeeds with it, and only a tested
 * version can be activated unless forced, so the known-good version stays in use until a
 * replacement has worked. At most one sign-in version is active per site, and one version per
 * capability key.
 */
import type { Capability, Site } from "@scrapeloom/client";
import {
  atLeastEffect,
  type CapabilityDefinition,
  checkCapabilityDomains,
  checkSignInDomains,
  domainFromUrl,
  effectFloor,
  normalizeDomain,
  parseCapability,
  parseSignIn,
  replayFixture,
  schemaIssues,
  type SignInDefinition,
} from "@scrapeloom/sites";
import { ApiError, badRequest, conflict, notFound } from "../api-error.ts";
import { connectionDto, resolveSite } from "../connections/store.ts";
import { db } from "../db/database.ts";
import type {
  SiteCapabilityVersionRow,
  SiteRow,
  SiteRunRow,
  SiteSignInVersionRow,
} from "../db/schema.ts";
import { newId } from "../ids.ts";
import { slugify } from "../scrapers/store.ts";
import { iso, isoOf, PAGES, pageUrl } from "../urls.ts";
import { siteDomains } from "./sessions.ts";
import type {
  CapabilityVersion,
  Issue,
  SignInVersion,
  SiteCapability,
  SiteInfo,
  SiteLogin,
  SiteRun,
  SiteRunLogEntry,
  SiteRunSummary,
  VersionSource,
} from "./types.ts";

export { resolveSite, siteDomains };

/** Sites one user may have. */
const MAX_SITES = 200;
/** Versions one site may keep (per kind); delete old drafts to add more. */
const MAX_VERSIONS = 300;
/** Runs one user may have going at once (they hold a browser window each). */
export const MAX_ACTIVE_RUNS = 3;
export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting"] as const;
/** Paths under `/api/sites` that aren't sites. */
const RESERVED_SLUGS = new Set(["runs", "new"]);

const parseJson = <T>(text: string | null, fallback: T): T => {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Problems with a sign-in definition: its schema and its domains. */
export function signInIssues(value: unknown, domains: string[]): Issue[] {
  const parsed = parseSignIn(value);
  if (!parsed.ok) return parsed.issues;
  return checkSignInDomains(parsed.definition, domains);
}

/** Input and output must be JSON Schemas a validator accepts. */
function jsonSchemaIssues(def: CapabilityDefinition): Issue[] {
  const issues: Issue[] = [];
  for (const which of ["input", "output"] as const) {
    try {
      schemaIssues(def[which], which === "input" ? {} : null);
    } catch (error) {
      issues.push({
        path: which,
        message: `Not a usable JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return issues;
}

/** Problems with a capability definition: its schema, its domains, its JSON Schemas. */
export function capabilityIssues(value: unknown, domains: string[]): Issue[] {
  const parsed = parseCapability(value);
  if (!parsed.ok) return parsed.issues;
  return [
    ...checkCapabilityDomains(parsed.definition, domains),
    ...jsonSchemaIssues(parsed.definition),
  ];
}

/** Fixtures that no longer replay (an edit changed what a recorded response maps to). */
export async function fixtureIssues(
  def: CapabilityDefinition,
  domains: string[],
): Promise<Issue[]> {
  const issues: Issue[] = [];
  for (const [i, fixture] of (def.fixtures ?? []).entries()) {
    const result = await replayFixture(def, fixture, { domains });
    if (!result.ok) {
      issues.push({
        path: `fixtures.${i}`,
        message: `The recorded run no longer replays: ${result.error}. Fix the definition or remove the fixture.`,
      });
    }
  }
  return issues;
}

const describe = (issues: Issue[]) =>
  issues
    .slice(0, 5)
    .map((i) => `${i.path || "definition"}: ${i.message}`)
    .join("; ");

function startUrlOrThrow(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw badRequest("The start URL isn't a URL", [{ path: "startUrl", message: "Invalid URL" }]);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw badRequest("The start URL must be http or https", [
      { path: "startUrl", message: "Invalid URL" },
    ]);
  }
  return parsed.toString();
}

function cleanDomains(domains: string[] | undefined, startUrl: string): string[] {
  const list = [
    ...new Set((domains?.length ? domains : [domainFromUrl(startUrl)]).map(normalizeDomain)),
  ].filter(Boolean);
  if (!list.length) throw badRequest("Give the site at least one domain");
  if (list.length > 10) throw badRequest("A site has at most 10 domains");
  for (const d of list) {
    if (d !== "localhost" && (!/^[a-z0-9.-]+$/.test(d) || !d.includes("."))) {
      throw badRequest(`"${d}" isn't a domain`, [{ path: "domains", message: "Invalid domain" }]);
    }
  }
  return list;
}

function slugOrThrow(slug: string): string {
  const out = slug.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(out) || RESERVED_SLUGS.has(out)) {
    throw badRequest(
      "A slug is up to 60 lower-case letters, digits and dashes (and not runs or new)",
      [{ path: "slug", message: "Invalid slug" }],
    );
  }
  return out;
}

async function freeSlug(ownerId: string, base: string): Promise<string> {
  const rows = await db
    .selectFrom("site")
    .select("slug")
    .where("ownerId", "=", ownerId)
    .where("slug", "like", `${base}%`)
    .execute();
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base) && !RESERVED_SLUGS.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, 55)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

export function toSignInVersion(row: SiteSignInVersionRow, domains: string[]): SignInVersion {
  const definition = parseJson<unknown>(row.definition, {});
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    source: row.source,
    definition: asObject(definition),
    note: row.note,
    aiGenerationId: row.aiGenerationId,
    testedAt: iso(row.testedAt),
    testRunId: row.testRunId,
    issues: signInIssues(definition, domains),
    createdAt: isoOf(row.createdAt),
    updatedAt: isoOf(row.updatedAt),
  };
}

export function toCapabilityVersion(
  row: SiteCapabilityVersionRow,
  domains: string[],
): CapabilityVersion {
  const definition = parseJson<unknown>(row.definition, {});
  return {
    id: row.id,
    key: row.key,
    version: row.version,
    status: row.status,
    source: row.source,
    definition: asObject(definition),
    note: row.note,
    aiGenerationId: row.aiGenerationId,
    testedAt: iso(row.testedAt),
    testRunId: row.testRunId,
    health: row.health === "degraded" ? "degraded" : "ok",
    healthError: row.healthError,
    healthShape: parseJson<unknown>(row.healthShape, null),
    healthAt: iso(row.healthAt),
    lastRunAt: iso(row.lastRunAt),
    lastOkAt: iso(row.lastOkAt),
    issues: capabilityIssues(definition, domains),
    createdAt: isoOf(row.createdAt),
    updatedAt: isoOf(row.updatedAt),
  };
}

/** A capability as the public API shows it, from its active version. */
export function toCapability(row: SiteCapabilityVersionRow, def: CapabilityDefinition): Capability {
  return {
    key: def.key,
    name: def.name,
    description: def.description ?? null,
    effect: def.effect,
    kind: def.execution.kind,
    input: def.input,
    output: def.output,
    version: row.version,
    health: row.health === "degraded" ? "degraded" : "ok",
    healthError: row.healthError,
  };
}

interface RunLookups {
  labels: Map<string, string>;
  signIns: Map<string, number>;
  capabilities: Map<string, { key: string; version: number }>;
}

async function runLookups(rows: SiteRunRow[]): Promise<RunLookups> {
  const ids = (pick: (r: SiteRunRow) => string | null) => [
    ...new Set(rows.map(pick).filter((x): x is string => !!x)),
  ];
  const connectionIds = ids((r) => r.connectionId);
  const signInIds = ids((r) => r.signInVersionId);
  const capabilityIds = ids((r) => r.capabilityVersionId);
  const [connections, signIns, capabilities] = await Promise.all([
    connectionIds.length
      ? db
          .selectFrom("connection")
          .select(["id", "label"])
          .where("id", "in", connectionIds)
          .execute()
      : [],
    signInIds.length
      ? db
          .selectFrom("siteSignInVersion")
          .select(["id", "version"])
          .where("id", "in", signInIds)
          .execute()
      : [],
    capabilityIds.length
      ? db
          .selectFrom("siteCapabilityVersion")
          .select(["id", "key", "version"])
          .where("id", "in", capabilityIds)
          .execute()
      : [],
  ]);
  return {
    labels: new Map(connections.map((c) => [c.id, c.label])),
    signIns: new Map(signIns.map((v) => [v.id, v.version])),
    capabilities: new Map(capabilities.map((v) => [v.id, { key: v.key, version: v.version }])),
  };
}

function toRunSummary(row: SiteRunRow, lookups: RunLookups): SiteRunSummary {
  return {
    id: row.id,
    siteId: row.siteId,
    kind: row.kind,
    mode: row.mode,
    status: row.status,
    waitingFor: row.waitingFor,
    connectionId: row.connectionId,
    connectionLabel: row.connectionId ? (lookups.labels.get(row.connectionId) ?? null) : null,
    signInVersion: row.signInVersionId ? (lookups.signIns.get(row.signInVersionId) ?? null) : null,
    capability: row.capabilityVersionId
      ? (lookups.capabilities.get(row.capabilityVersionId) ?? null)
      : null,
    error: row.error,
    createdAt: isoOf(row.createdAt),
    finishedAt: iso(row.finishedAt),
  };
}

export async function toRun(row: SiteRunRow): Promise<SiteRun> {
  const lookups = await runLookups([row]);
  return {
    ...toRunSummary(row, lookups),
    signInVersionId: row.signInVersionId,
    capabilityVersionId: row.capabilityVersionId,
    log: parseJson<SiteRunLogEntry[]>(row.log, []),
    observations: asObject(parseJson<unknown>(row.observations, {})),
    screenshot: row.screenshot,
    url: row.url,
    startedAt: iso(row.startedAt),
  };
}

/** The public `Site` and the web app's `SiteInfo` for a batch of sites. */
async function siteInfos(rows: SiteRow[], requestUrl?: string): Promise<SiteInfo[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [signIns, capabilities, drafts, logins, lastRuns] = await Promise.all([
    db
      .selectFrom("siteSignInVersion")
      .select(["id", "siteId", "version", "status", "definition"])
      .where("siteId", "in", ids)
      .execute(),
    db
      .selectFrom("siteCapabilityVersion")
      .selectAll()
      .where("siteId", "in", ids)
      .where("status", "=", "active")
      .execute(),
    db
      .selectFrom("siteCapabilityVersion")
      .select(["siteId", "key"])
      .where("siteId", "in", ids)
      .where("status", "in", ["draft", "tested"])
      .execute(),
    db
      .selectFrom("connection")
      .leftJoin("siteSession", "siteSession.connectionId", "connection.id")
      .select(["connection.siteId", "siteSession.status"])
      .where("connection.siteId", "in", ids)
      .where("connection.kind", "=", "site")
      .execute(),
    Promise.all(
      ids.map((id) =>
        db
          .selectFrom("siteRun")
          .selectAll()
          .where("siteId", "=", id)
          .orderBy("createdAt", "desc")
          .limit(1)
          .executeTakeFirst(),
      ),
    ),
  ]);
  const runs = lastRuns.filter((r): r is SiteRunRow => !!r);
  const lookups = await runLookups(runs);
  return rows.map((row): SiteInfo => {
    const domains = siteDomains(row);
    const mine = signIns.filter((v) => v.siteId === row.id);
    const active = mine.find((v) => v.status === "active");
    const parsed = active ? parseSignIn(parseJson<unknown>(active.definition, null)) : null;
    const caps = capabilities
      .filter((c) => c.siteId === row.id)
      .flatMap((c) => {
        const def = parseCapability(parseJson<unknown>(c.definition, null));
        return def.ok && !checkCapabilityDomains(def.definition, domains).length
          ? [toCapability(c, def.definition)]
          : [];
      })
      .toSorted((a, b) => a.key.localeCompare(b.key));
    const sessions = logins.filter((l) => l.siteId === row.id);
    const count = (status: string) => sessions.filter((s) => s.status === status).length;
    const last = runs.find((r) => r.siteId === row.id);
    const site: Site = {
      id: row.id,
      slug: row.slug,
      name: row.name,
      startUrl: row.startUrl,
      domains,
      signIn:
        active && parsed?.ok
          ? { version: active.version, strategy: parsed.definition.strategy }
          : null,
      capabilities: caps,
      connections: {
        total: sessions.length,
        ready: count("authenticated"),
        expired: count("expired"),
      },
      url: pageUrl(PAGES.site(row.id), requestUrl),
      createdAt: isoOf(row.createdAt),
      updatedAt: isoOf(row.updatedAt),
    };
    return {
      ...site,
      activeSignInId: active?.id ?? null,
      signInVersions: mine.length,
      sessions: {
        authenticated: count("authenticated"),
        expired: count("expired"),
        error: count("error"),
      },
      degraded: caps.filter((c) => c.health === "degraded").length,
      draftCapabilities: new Set(
        drafts
          .filter((d) => d.siteId === row.id && !caps.some((c) => c.key === d.key))
          .map((d) => d.key),
      ).size,
      lastRun: last ? toRunSummary(last, lookups) : null,
    };
  });
}

/** Just the public `Site` fields of a `SiteInfo`. */
export function publicSite(info: SiteInfo): Site {
  const {
    activeSignInId: _a,
    signInVersions: _v,
    sessions: _s,
    degraded: _d,
    draftCapabilities: _c,
    lastRun: _l,
    ...site
  } = info;
  return site;
}

// ---------------------------------------------------------------------------
// Sites
// ---------------------------------------------------------------------------

export async function listSites(ownerId: string, requestUrl?: string): Promise<SiteInfo[]> {
  const rows = await db
    .selectFrom("site")
    .selectAll()
    .where("ownerId", "=", ownerId)
    .orderBy("name", "asc")
    .execute();
  return siteInfos(rows, requestUrl);
}

export async function getSiteInfo(
  ownerId: string,
  idOrSlug: string,
  requestUrl?: string,
): Promise<SiteInfo> {
  const [info] = await siteInfos([await resolveSite(ownerId, idOrSlug)], requestUrl);
  return info!;
}

export interface SiteInput {
  name: string;
  startUrl: string;
  domains?: string[];
  slug?: string;
  /** A sign-in definition from elsewhere, saved as a draft. */
  signIn?: Record<string, unknown>;
}

export async function createSite(
  ownerId: string,
  input: SiteInput,
  requestUrl?: string,
): Promise<SiteInfo> {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw badRequest("Give the site a name", [{ path: "name", message: "Required" }]);
  const startUrl = startUrlOrThrow(input.startUrl);
  const domains = cleanDomains(input.domains, startUrl);
  const { count } = await db
    .selectFrom("site")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("ownerId", "=", ownerId)
    .executeTakeFirstOrThrow();
  if (Number(count) >= MAX_SITES) throw conflict(`You have ${MAX_SITES} sites; delete one first`);
  let slug: string;
  if (input.slug) {
    slug = slugOrThrow(input.slug);
    const clash = await db
      .selectFrom("site")
      .select("id")
      .where("ownerId", "=", ownerId)
      .where("slug", "=", slug)
      .executeTakeFirst();
    if (clash) throw conflict(`You already have a site called "${slug}"`);
  } else {
    slug = await freeSlug(ownerId, slugify(name).replace(/^scraper$/, "site"));
  }
  if (input.signIn) {
    // Refuse the whole site rather than keep one without the definition it came with.
    const issues = signInIssues(input.signIn, domains);
    if (issues.length)
      throw badRequest(`The sign-in definition has problems: ${describe(issues)}`, issues);
  }
  const now = Date.now();
  const row: SiteRow = {
    id: newId(),
    ownerId,
    slug,
    name,
    startUrl,
    domains: JSON.stringify(domains),
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("site").values(row).execute();
  if (input.signIn) {
    await saveSignInVersion(ownerId, row.id, { definition: input.signIn, source: "import" });
  }
  return getSiteInfo(ownerId, row.id, requestUrl);
}

export async function updateSite(
  ownerId: string,
  idOrSlug: string,
  input: { name?: string; startUrl?: string; domains?: string[]; slug?: string },
  requestUrl?: string,
): Promise<SiteInfo> {
  const site = await resolveSite(ownerId, idOrSlug);
  const startUrl = input.startUrl !== undefined ? startUrlOrThrow(input.startUrl) : site.startUrl;
  const domains = input.domains ? cleanDomains(input.domains, startUrl) : siteDomains(site);
  const set: Partial<SiteRow> = {
    startUrl,
    domains: JSON.stringify(domains),
    updatedAt: Date.now(),
  };
  if (input.name !== undefined) {
    const name = input.name.trim().slice(0, 100);
    if (!name) throw badRequest("Give the site a name", [{ path: "name", message: "Required" }]);
    set.name = name;
  }
  if (input.slug !== undefined && input.slug !== site.slug) {
    const slug = slugOrThrow(input.slug);
    const clash = await db
      .selectFrom("site")
      .select("id")
      .where("ownerId", "=", ownerId)
      .where("slug", "=", slug)
      .executeTakeFirst();
    if (clash) throw conflict(`You already have a site called "${slug}"`);
    set.slug = slug;
  }
  await db.updateTable("site").set(set).where("id", "=", site.id).execute();
  return getSiteInfo(ownerId, site.id, requestUrl);
}

/** Deletes a site with its versions, runs, logins and their sessions. */
export async function deleteSite(ownerId: string, idOrSlug: string): Promise<void> {
  const site = await resolveSite(ownerId, idOrSlug);
  const active = await db
    .selectFrom("siteRun")
    .select("id")
    .where("siteId", "=", site.id)
    .where("status", "in", [...ACTIVE_RUN_STATUSES])
    .executeTakeFirst();
  if (active) throw conflict("A run is still going; cancel it first");
  await db.deleteFrom("site").where("id", "=", site.id).execute();
}

// ---------------------------------------------------------------------------
// Sign-in versions
// ---------------------------------------------------------------------------

export async function listSignInVersions(
  ownerId: string,
  idOrSlug: string,
): Promise<SignInVersion[]> {
  const site = await resolveSite(ownerId, idOrSlug);
  const rows = await db
    .selectFrom("siteSignInVersion")
    .selectAll()
    .where("siteId", "=", site.id)
    .orderBy("version", "desc")
    .execute();
  const domains = siteDomains(site);
  return rows.map((r) => toSignInVersion(r, domains));
}

async function nextVersion(
  table: "siteSignInVersion" | "siteCapabilityVersion",
  siteId: string,
  key?: string,
): Promise<number> {
  let query = db
    .selectFrom(table)
    .select((eb) => [eb.fn.max<number>("version").as("top"), eb.fn.countAll<number>().as("count")])
    .where("siteId", "=", siteId);
  if (key !== undefined) query = query.where("key", "=", key);
  const row = await query.executeTakeFirst();
  if (Number(row?.count ?? 0) >= MAX_VERSIONS) {
    throw conflict(`This site keeps ${MAX_VERSIONS} versions; delete old drafts first`);
  }
  return Number(row?.top ?? 0) + 1;
}

/** Saves a definition as the site's next draft sign-in version. Refuses invalid ones. */
export async function saveSignInVersion(
  ownerId: string,
  siteId: string,
  input: {
    definition: unknown;
    note?: string | null;
    source?: VersionSource;
    aiGenerationId?: string | null;
  },
): Promise<SignInVersion> {
  const site = await resolveSite(ownerId, siteId);
  const domains = siteDomains(site);
  const issues = signInIssues(input.definition, domains);
  const parsed = parseSignIn(input.definition);
  if (issues.length || !parsed.ok) {
    throw badRequest(`The sign-in definition has problems: ${describe(issues)}`, issues);
  }
  const now = Date.now();
  const row: SiteSignInVersionRow = {
    id: newId(),
    siteId: site.id,
    version: await nextVersion("siteSignInVersion", site.id),
    status: "draft",
    definition: JSON.stringify(parsed.definition),
    source: input.source ?? "manual",
    note: input.note?.slice(0, 500) ?? null,
    aiGenerationId: input.aiGenerationId ?? null,
    testedAt: null,
    testRunId: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("siteSignInVersion").values(row).execute();
  return toSignInVersion(row, domains);
}

async function signInVersionRow(siteId: string, versionId: string): Promise<SiteSignInVersionRow> {
  const row = await db
    .selectFrom("siteSignInVersion")
    .selectAll()
    .where("id", "=", versionId)
    .where("siteId", "=", siteId)
    .executeTakeFirst();
  if (!row) throw notFound("Sign-in version");
  return row;
}

/**
 * Makes a version the one sign-ins use and retires the previous. Only versions a sign-in
 * succeeded with, unless `force`.
 */
export async function activateSignInVersion(
  ownerId: string,
  siteId: string,
  versionId: string,
  opts: { force?: boolean } = {},
): Promise<SignInVersion> {
  const site = await resolveSite(ownerId, siteId);
  const row = await signInVersionRow(site.id, versionId);
  const domains = siteDomains(site);
  if (signInIssues(parseJson<unknown>(row.definition, null), domains).length) {
    throw badRequest("Fix the definition's problems before activating it");
  }
  if (row.status === "active") return toSignInVersion(row, domains);
  if (row.status !== "tested" && !opts.force) {
    throw badRequest(
      "Sign in with this version first; activate an untested version only if you're sure",
    );
  }
  const now = Date.now();
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("siteSignInVersion")
      .set({ status: "retired", updatedAt: now })
      .where("siteId", "=", site.id)
      .where("status", "=", "active")
      .execute();
    await trx
      .updateTable("siteSignInVersion")
      .set({ status: "active", updatedAt: now })
      .where("id", "=", row.id)
      .execute();
  });
  return toSignInVersion({ ...row, status: "active", updatedAt: now }, domains);
}

/** Takes the active sign-in version out of use: sign-ins stop until another is activated. */
export async function retireSignInVersion(
  ownerId: string,
  siteId: string,
  versionId: string,
): Promise<SignInVersion> {
  const site = await resolveSite(ownerId, siteId);
  const row = await signInVersionRow(site.id, versionId);
  if (row.status !== "active") throw conflict("Only the active version can be retired");
  const now = Date.now();
  await db
    .updateTable("siteSignInVersion")
    .set({ status: "retired", updatedAt: now })
    .where("id", "=", row.id)
    .execute();
  return toSignInVersion({ ...row, status: "retired", updatedAt: now }, siteDomains(site));
}

export async function deleteSignInVersion(
  ownerId: string,
  siteId: string,
  versionId: string,
): Promise<void> {
  const site = await resolveSite(ownerId, siteId);
  const row = await signInVersionRow(site.id, versionId);
  if (row.status === "active") {
    throw conflict("The active version can't be deleted; retire it first");
  }
  await db.deleteFrom("siteSignInVersion").where("id", "=", row.id).execute();
}

/** After a successful sign-in: the version is tested, and active if the site had none. */
export async function markSignInTested(
  ownerId: string,
  siteId: string,
  versionId: string,
  runId: string,
): Promise<void> {
  const row = await signInVersionRow(siteId, versionId);
  const now = Date.now();
  await db
    .updateTable("siteSignInVersion")
    .set({
      testedAt: now,
      testRunId: runId,
      updatedAt: now,
      ...(row.status === "draft" || row.status === "retired" ? { status: "tested" as const } : {}),
    })
    .where("id", "=", row.id)
    .execute();
  const active = await db
    .selectFrom("siteSignInVersion")
    .select("id")
    .where("siteId", "=", siteId)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (!active) await activateSignInVersion(ownerId, siteId, versionId);
}

/** The definition a sign-in uses: the given version (a test of a draft) or the active one. */
export async function signInForRun(
  siteId: string,
  versionId: string | null | undefined,
): Promise<{ id: string; version: number; definition: SignInDefinition } | null> {
  let row: SiteSignInVersionRow | undefined;
  if (versionId) {
    row = await signInVersionRow(siteId, versionId);
  } else {
    row = await db
      .selectFrom("siteSignInVersion")
      .selectAll()
      .where("siteId", "=", siteId)
      .where("status", "=", "active")
      .executeTakeFirst();
    if (!row) return null;
  }
  const parsed = parseSignIn(parseJson<unknown>(row.definition, null));
  if (!parsed.ok)
    throw badRequest(`v${row.version}'s definition is invalid: ${describe(parsed.issues)}`);
  return { id: row.id, version: row.version, definition: parsed.definition };
}

// ---------------------------------------------------------------------------
// Capability versions
// ---------------------------------------------------------------------------

export async function listCapabilities(
  ownerId: string,
  idOrSlug: string,
): Promise<SiteCapability[]> {
  const site = await resolveSite(ownerId, idOrSlug);
  const domains = siteDomains(site);
  const rows = await db
    .selectFrom("siteCapabilityVersion")
    .selectAll()
    .where("siteId", "=", site.id)
    .orderBy("version", "desc")
    .execute();
  const byKey = new Map<string, SiteCapabilityVersionRow[]>();
  for (const r of rows) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
  return [...byKey.entries()]
    .map(([key, list]): SiteCapability => {
      const active = list.find((v) => v.status === "active") ?? null;
      const shown = active ?? list[0]!;
      const parsed = parseCapability(parseJson<unknown>(shown.definition, null));
      const def = parsed.ok ? parsed.definition : null;
      return {
        key,
        name: def?.name ?? key,
        description: def?.description ?? null,
        effect: def?.effect ?? "read",
        kind: def?.execution.kind ?? "http",
        active: active ? toCapabilityVersion(active, domains) : null,
        versions: list.map((v) => toCapabilityVersion(v, domains)),
      };
    })
    .toSorted((a, b) => a.key.localeCompare(b.key));
}

/** Active, valid capabilities of a site, parsed. */
export async function activeCapabilities(
  site: SiteRow,
): Promise<{ row: SiteCapabilityVersionRow; def: CapabilityDefinition }[]> {
  const rows = await db
    .selectFrom("siteCapabilityVersion")
    .selectAll()
    .where("siteId", "=", site.id)
    .where("status", "=", "active")
    .execute();
  const domains = siteDomains(site);
  return rows
    .flatMap((row) => {
      const parsed = parseCapability(parseJson<unknown>(row.definition, null));
      if (!parsed.ok || checkCapabilityDomains(parsed.definition, domains).length) return [];
      return [{ row, def: parsed.definition }];
    })
    .toSorted((a, b) => a.def.key.localeCompare(b.def.key));
}

/** Saves a definition as the next draft of its key. Refuses invalid ones (fixtures must replay). */
export async function saveCapabilityVersion(
  ownerId: string,
  siteId: string,
  input: {
    definition: unknown;
    note?: string | null;
    source?: VersionSource;
    aiGenerationId?: string | null;
  },
): Promise<CapabilityVersion> {
  const site = await resolveSite(ownerId, siteId);
  const domains = siteDomains(site);
  const parsed = parseCapability(input.definition);
  const issues = parsed.ok
    ? [
        ...capabilityIssues(input.definition, domains),
        ...(await fixtureIssues(parsed.definition, domains)),
      ]
    : parsed.issues;
  if (issues.length || !parsed.ok) {
    throw badRequest(`The capability has problems: ${describe(issues)}`, issues);
  }
  // Never less than its requests imply (GET reads, DELETE destroys, the rest write), as drafts
  // from detection and AI already are: a scoped token's effect ceiling relies on it.
  const def: CapabilityDefinition = {
    ...parsed.definition,
    effect: atLeastEffect(parsed.definition.effect, effectFloor(parsed.definition)),
  };
  const now = Date.now();
  const row: SiteCapabilityVersionRow = {
    id: newId(),
    siteId: site.id,
    key: def.key,
    version: await nextVersion("siteCapabilityVersion", site.id, def.key),
    status: "draft",
    definition: JSON.stringify(def),
    source: input.source ?? "manual",
    note: input.note?.slice(0, 500) ?? null,
    aiGenerationId: input.aiGenerationId ?? null,
    testedAt: null,
    testRunId: null,
    health: "ok",
    healthError: null,
    healthShape: null,
    healthAt: null,
    lastRunAt: null,
    lastOkAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("siteCapabilityVersion").values(row).execute();
  return toCapabilityVersion(row, domains);
}

export async function capabilityVersionRow(
  siteId: string,
  versionId: string,
): Promise<SiteCapabilityVersionRow> {
  const row = await db
    .selectFrom("siteCapabilityVersion")
    .selectAll()
    .where("id", "=", versionId)
    .where("siteId", "=", siteId)
    .executeTakeFirst();
  if (!row) throw notFound("Capability version");
  return row;
}

/**
 * Makes a version the active one for its key and retires the previous. Only tested versions,
 * unless `force`.
 */
export async function activateCapabilityVersion(
  ownerId: string,
  siteId: string,
  versionId: string,
  opts: { force?: boolean } = {},
): Promise<CapabilityVersion> {
  const site = await resolveSite(ownerId, siteId);
  const row = await capabilityVersionRow(site.id, versionId);
  const domains = siteDomains(site);
  if (capabilityIssues(parseJson<unknown>(row.definition, null), domains).length) {
    throw badRequest("Fix the capability's problems before activating it");
  }
  if (row.status === "active") return toCapabilityVersion(row, domains);
  if (row.status !== "tested" && !opts.force) {
    throw badRequest("Test this version first; activate an untested one only if you're sure");
  }
  const now = Date.now();
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("siteCapabilityVersion")
      .set({ status: "retired", updatedAt: now })
      .where("siteId", "=", site.id)
      .where("key", "=", row.key)
      .where("status", "=", "active")
      .execute();
    await trx
      .updateTable("siteCapabilityVersion")
      .set({ status: "active", updatedAt: now })
      .where("id", "=", row.id)
      .execute();
  });
  return toCapabilityVersion({ ...row, status: "active", updatedAt: now }, domains);
}

/** Takes the active version out of use (the capability disappears from the API). */
export async function retireCapabilityVersion(
  ownerId: string,
  siteId: string,
  versionId: string,
): Promise<CapabilityVersion> {
  const site = await resolveSite(ownerId, siteId);
  const row = await capabilityVersionRow(site.id, versionId);
  if (row.status !== "active") throw conflict("Only the active version can be retired");
  const now = Date.now();
  await db
    .updateTable("siteCapabilityVersion")
    .set({ status: "retired", updatedAt: now })
    .where("id", "=", row.id)
    .execute();
  return toCapabilityVersion({ ...row, status: "retired", updatedAt: now }, siteDomains(site));
}

export async function deleteCapabilityVersion(
  ownerId: string,
  siteId: string,
  versionId: string,
): Promise<void> {
  const site = await resolveSite(ownerId, siteId);
  const row = await capabilityVersionRow(site.id, versionId);
  if (row.status === "active") {
    throw conflict("The active version can't be deleted; retire it first");
  }
  await db.deleteFrom("siteCapabilityVersion").where("id", "=", row.id).execute();
}

// ---------------------------------------------------------------------------
// Logins and runs
// ---------------------------------------------------------------------------

/** The site's logins, with their sessions and any sign-in still going. */
export async function siteLogins(
  ownerId: string,
  idOrSlug: string,
  requestUrl?: string,
): Promise<SiteLogin[]> {
  const site = await resolveSite(ownerId, idOrSlug);
  const rows = await db
    .selectFrom("connection")
    .selectAll()
    .where("ownerId", "=", ownerId)
    .where("siteId", "=", site.id)
    .where("kind", "=", "site")
    .orderBy("createdAt", "desc")
    .execute();
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [runs, sessions] = await Promise.all([
    db
      .selectFrom("siteRun")
      .select(["id", "connectionId"])
      .where("connectionId", "in", ids)
      .where("kind", "=", "sign-in")
      .where("status", "in", [...ACTIVE_RUN_STATUSES])
      .execute(),
    db
      .selectFrom("siteSession")
      .leftJoin("siteSignInVersion", "siteSignInVersion.id", "siteSession.signInVersionId")
      .select(["siteSession.connectionId", "siteSignInVersion.version"])
      .where("siteSession.connectionId", "in", ids)
      .execute(),
  ]);
  return Promise.all(
    rows.map(async (row) => ({
      ...(await connectionDto(row, requestUrl)),
      activeRunId: runs.find((r) => r.connectionId === row.id)?.id ?? null,
      signInVersion: sessions.find((s) => s.connectionId === row.id)?.version ?? null,
    })),
  );
}

export async function listRuns(
  ownerId: string,
  idOrSlug: string,
  limit = 30,
): Promise<SiteRunSummary[]> {
  const site = await resolveSite(ownerId, idOrSlug);
  const rows = await db
    .selectFrom("siteRun")
    .selectAll()
    .where("siteId", "=", site.id)
    .orderBy("createdAt", "desc")
    .limit(limit)
    .execute();
  const lookups = await runLookups(rows);
  return rows.map((r) => toRunSummary(r, lookups));
}

export async function runRow(ownerId: string, runId: string): Promise<SiteRunRow> {
  const row = await db
    .selectFrom("siteRun")
    .selectAll()
    .where("id", "=", runId)
    .where("ownerId", "=", ownerId)
    .executeTakeFirst();
  if (!row) throw notFound("Run");
  return row;
}

export async function getRun(ownerId: string, runId: string): Promise<SiteRun> {
  return toRun(await runRow(ownerId, runId));
}

/** The web app's signals to a run: the person is done (`confirm`), or wants to stop. */
export async function controlRun(
  ownerId: string,
  runId: string,
  action: "confirm" | "cancel",
): Promise<SiteRun> {
  const row = await runRow(ownerId, runId);
  if (!(ACTIVE_RUN_STATUSES as readonly string[]).includes(row.status)) {
    throw conflict("The run has finished");
  }
  if (action === "cancel" && row.status === "queued") {
    await db
      .updateTable("siteRun")
      .set({ status: "cancelled", error: "Cancelled", finishedAt: Date.now() })
      .where("id", "=", row.id)
      .execute();
  } else {
    await db.updateTable("siteRun").set({ control: action }).where("id", "=", row.id).execute();
  }
  return getRun(ownerId, runId);
}

/** Refuses a new run when the user has too many going. */
export async function ensureRunRoom(ownerId: string): Promise<void> {
  const { count } = await db
    .selectFrom("siteRun")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("ownerId", "=", ownerId)
    .where("status", "in", [...ACTIVE_RUN_STATUSES])
    .executeTakeFirstOrThrow();
  if (Number(count) >= MAX_ACTIVE_RUNS) {
    throw new ApiError(
      429,
      "RATE_LIMITED",
      `You have ${MAX_ACTIVE_RUNS} runs going; finish or cancel one first`,
      { retryable: true },
    );
  }
}

/** At start: runs a restart interrupted can't go on (their browser window is gone). */
export async function failInterruptedRuns(): Promise<number> {
  const result = await db
    .updateTable("siteRun")
    .set({
      status: "failed",
      error: "Scrape Weaver restarted during the run",
      waitingFor: null,
      control: null,
      finishedAt: Date.now(),
    })
    .where("status", "in", [...ACTIVE_RUN_STATUSES])
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}
