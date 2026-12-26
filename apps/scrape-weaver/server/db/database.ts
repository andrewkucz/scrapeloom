/**
 * The one database: better-auth's tables and the app's, in a SQLite file
 * (Node's built-in driver), behind a single Kysely instance that both use.
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Kysely } from "kysely";
import { Migrator } from "kysely/migration";
import { migrations } from "./migrations.ts";
import type { Database } from "./schema.ts";
import { NodeSqliteDialect } from "./sqlite-dialect.ts";

const configured = process.env.SCRAPE_WEAVER_DATABASE ?? "data/scrape-weaver.db";
/** The SQLite file, or `:memory:` (tests: every test file gets its own database). */
export const databasePath = configured === ":memory:" ? configured : resolve(configured);
if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });

const sqlite = new DatabaseSync(databasePath);
// WAL lets readers in while a write is in progress; foreign keys are per connection.
sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

export const db = new Kysely<Database>({ dialect: new NodeSqliteDialect(sqlite) });

/** Applies the app's pending migrations (after better-auth's own). */
export async function migrateApp(): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: { getMigrations: async () => migrations },
    migrationTableName: "appMigration",
    migrationLockTableName: "appMigrationLock",
  });
  const { error, results } = await migrator.migrateToLatest();
  for (const result of results ?? []) {
    if (result.status === "Error")
      console.error(`[scrape-weaver] Migration ${result.migrationName} failed`);
  }
  if (error) throw error;
}
