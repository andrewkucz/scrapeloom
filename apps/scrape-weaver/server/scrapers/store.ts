/**
 * Saved scrapers: definitions kept in a user's account, with a name,
 * visibility, revision history, forks, and their health checks.
 */
import { matchDefinitionUrl, type ScraperDefinition } from "@scrapeloom/core";
import { parseDefinition } from "@scrapeloom/core/yaml";
import { type ExpressionBuilder, sql, type Selectable } from "kysely";
import { db } from "../db/database.ts";
import type {
  CheckMode,
  Database,
  DefinitionFormat,
  Scraper,
  ScraperTable,
  Visibility,
} from "../db/schema.ts";
import { newId } from "../ids.ts";
import type {
  CheckRunSummary,
  ScraperDetail,
  ScraperRevisionSummary,
  ScraperSummary,
} from "../types.ts";

export class ScraperStoreError extends Error {
  readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT";
  readonly status: 403 | 404 | 409;
  constructor(code: ScraperStoreError["code"], message: string) {
    super(message);
    this.name = "ScraperStoreError";
    this.code = code;
    this.status = code === "NOT_FOUND" ? 404 : code === "FORBIDDEN" ? 403 : 409;
  }
}

/** What the store keeps alongside the text, read from the parsed definition. */
interface Analysis {
  definition: ScraperDefinition;
  urlPatterns: string[];
  sourceHost: string | null;
  sourceType: string;
  tags: string[];
}

/** Parses and validates; throws `ScraperDefinitionError` (with line/column issues) when invalid. */
export function analyze(text: string, format: DefinitionFormat): Analysis {
  const definition = parseDefinition(text, { format });
  const patterns = definition.urlPattern;
  const urlPatterns = patterns === undefined ? [] : Array.isArray(patterns) ? patterns : [patterns];
  const tags = definition.metadata?.tags;
  return {
    definition,
    urlPatterns,
    sourceHost: hostOfTemplate(definition.source.url ?? urlPatterns[0]),
    sourceType: definition.source.type,
    tags: Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [],
  };
}

/** The literal host of a URL template or pattern, if it has one (`{+url}` has none). */
function hostOfTemplate(template: string | undefined): string | null {
  if (!template) return null;
  const match = /^[a-z][a-z\d+.-]*:\/\/([^/{}?#:*]+)/i.exec(template);
  return match ? match[1]!.toLowerCase().replace(/^www\./, "") : null;
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "scraper"
  );
}

async function freeSlug(ownerId: string, base: string, exceptId?: string): Promise<string> {
  const taken = new Set(
    (
      await db
        .selectFrom("scraper")
        .select(["slug", "id"])
        .where("ownerId", "=", ownerId)
        .where((eb) => eb.or([eb("slug", "=", base), eb("slug", "like", `${base}-%`)]))
        .execute()
    )
      .filter((row) => row.id !== exceptId)
      .map((row) => row.slug),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

const parseJson = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

type Row = Selectable<ScraperTable> & { ownerName: string };

function summarize(row: Row, viewerId: string): ScraperSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    visibility: row.visibility,
    sourceHost: row.sourceHost,
    sourceType: row.sourceType,
    urlPatterns: parseJson<string[]>(row.urlPatterns, []),
    tags: parseJson<string[]>(row.tags, []),
    revision: row.revision,
    owner: { id: row.ownerId, name: row.ownerName },
    mine: row.ownerId === viewerId,
    forkedFrom: row.forkedFrom,
    lastCheck:
      row.lastCheckStatus && row.lastCheckedAt
        ? { status: row.lastCheckStatus, at: row.lastCheckedAt, id: row.lastCheckId }
        : null,
    schedule: {
      interval: row.checkInterval,
      mode: row.checkMode,
      minCoverage: row.minCoverage,
      nextAt: row.nextCheckAt,
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function withOwner() {
  return db
    .selectFrom("scraper")
    .innerJoin("user", "user.id", "scraper.ownerId")
    .selectAll("scraper")
    .select("user.name as ownerName");
}

/** A scraper the viewer may read: their own, or one shared by link or publicly. */
async function readable(id: string, viewerId: string): Promise<Row> {
  const row = await withOwner().where("scraper.id", "=", id).executeTakeFirst();
  if (!row || (row.ownerId !== viewerId && row.visibility === "private")) {
    throw new ScraperStoreError("NOT_FOUND", "No such scraper, or it is private.");
  }
  return row;
}

async function owned(id: string, ownerId: string): Promise<Scraper> {
  const row = await db.selectFrom("scraper").selectAll().where("id", "=", id).executeTakeFirst();
  if (!row) throw new ScraperStoreError("NOT_FOUND", "No such scraper.");
  if (row.ownerId !== ownerId) {
    throw new ScraperStoreError(
      "FORBIDDEN",
      "Only the owner can change this scraper. Fork it to make your own copy.",
    );
  }
  return row;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export async function listMine(ownerId: string): Promise<ScraperSummary[]> {
  const rows = await withOwner()
    .where("scraper.ownerId", "=", ownerId)
    .orderBy("scraper.updatedAt", "desc")
    .execute();
  const summaries = rows.map((row) => summarize(row, ownerId));
  const recent = await recentChecks(
    summaries.map((s) => s.id),
    20,
  );
  for (const summary of summaries) summary.recentChecks = recent.get(summary.id) ?? [];
  return summaries;
}

/** Whether a scraper's title, description, slug, host or tags contain `q`. */
function matchesText(eb: ExpressionBuilder<Database, "scraper">, q: string) {
  const like = `%${q
    .trim()
    .toLowerCase()
    .replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return eb.or(
    (
      [
        "scraper.title",
        "scraper.description",
        "scraper.slug",
        "scraper.sourceHost",
        "scraper.tags",
      ] as const
    ).map((column) => eb(sql`lower(${sql.ref(column)})`, "like", sql`${like} escape '\\'`)),
  );
}

/** Public scrapers from everyone, newest first; `q` as in `matchesText`. */
export async function listPublic(viewerId: string, q = "", limit = 100): Promise<ScraperSummary[]> {
  let query = withOwner().where("scraper.visibility", "=", "public");
  if (q.trim()) query = query.where((eb) => matchesText(eb, q));
  const rows = await query.orderBy("scraper.updatedAt", "desc").limit(limit).execute();
  return rows.map((row) => summarize(row, viewerId));
}

export interface PageQuery {
  scope: "mine" | "public";
  visibility?: Visibility;
  q?: string;
  limit: number;
  /** The last scraper of the previous page. */
  after?: { createdAt: number; id: string };
}

/**
 * One page of the viewer's scrapers, or of everyone's public ones, for the public API. Ordered
 * by creation, which never changes: a scraper saved between two pages is neither skipped nor
 * repeated.
 */
export async function listPage(viewerId: string, page: PageQuery) {
  const { scope, visibility, q, limit, after } = page;
  let query =
    scope === "public"
      ? withOwner().where("scraper.visibility", "=", "public")
      : withOwner().where("scraper.ownerId", "=", viewerId);
  if (visibility) query = query.where("scraper.visibility", "=", visibility);
  if (q?.trim()) query = query.where((eb) => matchesText(eb, q));
  if (after) {
    query = query.where((eb) =>
      eb.or([
        eb("scraper.createdAt", "<", after.createdAt),
        eb.and([eb("scraper.createdAt", "=", after.createdAt), eb("scraper.id", "<", after.id)]),
      ]),
    );
  }
  // One more than asked, to know whether there's a next page.
  const rows = await query
    .orderBy("scraper.createdAt", "desc")
    .orderBy("scraper.id", "desc")
    .limit(limit + 1)
    .execute();
  return {
    scrapers: rows.slice(0, limit).map((row) => ({
      ...summarize(row, viewerId),
      inputs: parseJson<Partial<ScraperDefinition>>(row.definition, {}).inputs ?? null,
    })),
    more: rows.length > limit,
  };
}

export async function getDetail(id: string, viewerId: string): Promise<ScraperDetail> {
  const row = await readable(id, viewerId);
  const [checks, revisions, fork] = await Promise.all([
    listChecks(id, 50),
    listRevisions(id),
    row.forkedFrom
      ? db
          .selectFrom("scraper")
          .select(["id", "title", "visibility", "ownerId"])
          .where("id", "=", row.forkedFrom)
          .executeTakeFirst()
      : undefined,
  ]);
  return {
    ...summarize(row, viewerId),
    format: row.format,
    text: row.text,
    definition: parseJson<object>(row.definition, {}),
    checks: row.ownerId === viewerId ? checks : [],
    revisions,
    forkedFromScraper:
      fork && (fork.visibility !== "private" || fork.ownerId === viewerId)
        ? { id: fork.id, title: fork.title }
        : null,
  };
}

/** A shared definition for the public JSON link: unlisted or public only. */
export async function getShared(id: string): Promise<Scraper | null> {
  const row = await db.selectFrom("scraper").selectAll().where("id", "=", id).executeTakeFirst();
  return row && row.visibility !== "private" ? row : null;
}

export async function listRevisions(id: string): Promise<ScraperRevisionSummary[]> {
  return db
    .selectFrom("scraperRevision")
    .select(["revision", "message", "createdAt", "format"])
    .where("scraperId", "=", id)
    .orderBy("revision", "desc")
    .execute();
}

export async function getRevision(id: string, revision: number, viewerId: string) {
  await readable(id, viewerId);
  const row = await db
    .selectFrom("scraperRevision")
    .selectAll()
    .where("scraperId", "=", id)
    .where("revision", "=", revision)
    .executeTakeFirst();
  if (!row) throw new ScraperStoreError("NOT_FOUND", "No such revision.");
  return {
    revision: row.revision,
    format: row.format,
    text: row.text,
    message: row.message,
    createdAt: row.createdAt,
  };
}

/**
 * Saved scrapers (yours, then public ones) whose `urlPattern` or source URL
 * template accepts `url`, with the inputs each would run with. Definitions
 * that take any URL (`{+url}`) are left out: they match everything.
 */
export async function matchUrl(url: string, viewerId: string) {
  const rows = await withOwner()
    .where((eb) =>
      eb.or([eb("scraper.ownerId", "=", viewerId), eb("scraper.visibility", "=", "public")]),
    )
    .orderBy("scraper.updatedAt", "desc")
    .limit(2_000)
    .execute();
  const matches: { scraper: ScraperSummary; inputs: Record<string, unknown>; match: string }[] = [];
  for (const row of rows) {
    const definition = parseJson<ScraperDefinition | null>(row.definition, null);
    if (!definition) continue;
    let match;
    try {
      match = matchDefinitionUrl(definition, url);
    } catch {
      continue;
    }
    if (!match || match.match === "input") continue;
    matches.push({ scraper: summarize(row, viewerId), inputs: match.inputs, match: match.match });
  }
  return matches.sort((a, b) => Number(b.scraper.mine) - Number(a.scraper.mine));
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface ScraperInput {
  text: string;
  format: DefinitionFormat;
  title?: string;
  description?: string;
  visibility?: Visibility;
  message?: string;
}

export async function create(
  ownerId: string,
  input: ScraperInput,
  forkedFrom: string | null = null,
) {
  const analysis = analyze(input.text, input.format);
  const now = Date.now();
  const id = newId();
  const slug = await freeSlug(ownerId, slugify(analysis.definition.name));
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("scraper")
      .values({
        id,
        ownerId,
        slug,
        title: input.title?.trim() || analysis.definition.name,
        description: input.description?.trim() ?? analysis.definition.description ?? "",
        visibility: input.visibility ?? "private",
        format: input.format,
        text: input.text,
        definition: JSON.stringify(analysis.definition),
        urlPatterns: JSON.stringify(analysis.urlPatterns),
        sourceHost: analysis.sourceHost,
        sourceType: analysis.sourceType,
        tags: JSON.stringify(analysis.tags),
        revision: 1,
        forkedFrom,
        checkInterval: null,
        checkMode: "shape",
        minCoverage: null,
        nextCheckAt: null,
        lastCheckId: null,
        lastCheckStatus: null,
        lastCheckedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .execute();
    await trx
      .insertInto("scraperRevision")
      .values({
        scraperId: id,
        revision: 1,
        format: input.format,
        text: input.text,
        message: input.message ?? (forkedFrom ? "Forked" : "Created"),
        authorId: ownerId,
        createdAt: now,
      })
      .execute();
  });
  return id;
}

export interface ScraperPatch extends Partial<ScraperInput> {
  /** The revision the edit was based on; a newer saved one is a conflict. */
  baseRevision?: number;
  checkInterval?: number | null;
  checkMode?: CheckMode;
  minCoverage?: number | null;
}

/** Updates a scraper. A changed text adds a revision; metadata changes don't. */
export async function update(id: string, ownerId: string, patch: ScraperPatch) {
  const row = await owned(id, ownerId);
  const now = Date.now();
  const changes: Partial<ScraperTable> = {};

  const format = patch.format ?? row.format;
  const textChanged =
    patch.text !== undefined && (patch.text !== row.text || format !== row.format);
  if (textChanged) {
    if (patch.baseRevision !== undefined && patch.baseRevision !== row.revision) {
      throw new ScraperStoreError(
        "CONFLICT",
        `This scraper was saved again (revision ${row.revision}) since you opened revision ${patch.baseRevision}.`,
      );
    }
    const analysis = analyze(patch.text!, format);
    Object.assign(changes, {
      text: patch.text,
      format,
      definition: JSON.stringify(analysis.definition),
      urlPatterns: JSON.stringify(analysis.urlPatterns),
      sourceHost: analysis.sourceHost,
      sourceType: analysis.sourceType,
      tags: JSON.stringify(analysis.tags),
      revision: row.revision + 1,
    });
    if (analysis.definition.name !== JSON.parse(row.definition).name) {
      changes.slug = await freeSlug(ownerId, slugify(analysis.definition.name), id);
    }
  }
  if (patch.title !== undefined) changes.title = patch.title.trim() || row.title;
  if (patch.description !== undefined) changes.description = patch.description.trim();
  if (patch.visibility !== undefined) changes.visibility = patch.visibility;
  if (patch.checkMode !== undefined) changes.checkMode = patch.checkMode;
  if (patch.minCoverage !== undefined) changes.minCoverage = patch.minCoverage;
  if (patch.checkInterval !== undefined) {
    changes.checkInterval = patch.checkInterval;
    // A new schedule starts now (the first check runs on the next tick); off clears it.
    changes.nextCheckAt = patch.checkInterval === null ? null : now;
  }
  if (Object.keys(changes).length === 0) return row.revision;
  changes.updatedAt = now;

  await db.transaction().execute(async (trx) => {
    await trx.updateTable("scraper").set(changes).where("id", "=", id).execute();
    if (textChanged) {
      await trx
        .insertInto("scraperRevision")
        .values({
          scraperId: id,
          revision: changes.revision!,
          format,
          text: patch.text!,
          message: patch.message?.trim() ?? "",
          authorId: ownerId,
          createdAt: now,
        })
        .execute();
    }
  });
  return changes.revision ?? row.revision;
}

export async function remove(id: string, ownerId: string): Promise<void> {
  await owned(id, ownerId);
  await db.deleteFrom("scraper").where("id", "=", id).execute();
}

/** Copies a readable scraper into the viewer's account, private, linked to its origin. */
export async function fork(id: string, userId: string): Promise<string> {
  const row = await readable(id, userId);
  return create(
    userId,
    {
      text: row.text,
      format: row.format,
      title: row.ownerId === userId ? `${row.title} (copy)` : row.title,
      description: row.description,
      visibility: "private",
    },
    row.id,
  );
}

// ---------------------------------------------------------------------------
// Health checks
// ---------------------------------------------------------------------------

function toCheckSummary(row: {
  id: string;
  revision: number;
  trigger: string;
  status: string;
  message: string;
  mode: string;
  coverage: number | null;
  durationMs: number;
  checkedAt: number;
}): CheckRunSummary {
  return row as CheckRunSummary;
}

export async function listChecks(scraperId: string, limit: number): Promise<CheckRunSummary[]> {
  const rows = await db
    .selectFrom("checkRun")
    .select([
      "id",
      "revision",
      "trigger",
      "status",
      "message",
      "mode",
      "coverage",
      "durationMs",
      "checkedAt",
    ])
    .where("scraperId", "=", scraperId)
    .orderBy("checkedAt", "desc")
    .limit(limit)
    .execute();
  return rows.map(toCheckSummary);
}

/** The last `limit` checks of each scraper, newest first. */
async function recentChecks(ids: string[], limit: number) {
  const byScraper = new Map<string, { status: CheckRunSummary["status"]; at: number }[]>();
  if (ids.length === 0) return byScraper;
  const rows = await db
    .selectFrom((eb) =>
      eb
        .selectFrom("checkRun")
        .select([
          "scraperId",
          "status",
          "checkedAt",
          sql<number>`row_number() over (partition by "scraperId" order by "checkedAt" desc)`.as(
            "n",
          ),
        ])
        .where("scraperId", "in", ids)
        .as("ranked"),
    )
    .selectAll()
    .where("n", "<=", limit)
    .orderBy("checkedAt", "desc")
    .execute();
  for (const row of rows) {
    const list = byScraper.get(row.scraperId) ?? [];
    list.push({ status: row.status, at: row.checkedAt });
    byScraper.set(row.scraperId, list);
  }
  return byScraper;
}

export async function getCheck(scraperId: string, checkId: string, ownerId: string) {
  await owned(scraperId, ownerId);
  const row = await db
    .selectFrom("checkRun")
    .selectAll()
    .where("scraperId", "=", scraperId)
    .where("id", "=", checkId)
    .executeTakeFirst();
  if (!row) throw new ScraperStoreError("NOT_FOUND", "No such check.");
  return { ...toCheckSummary(row), result: parseJson<object>(row.result, {}) };
}

export { owned as ownedScraper };
