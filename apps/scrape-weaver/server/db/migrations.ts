/**
 * The app's own tables, as ordered Kysely migrations. Applied once per
 * process at start, after better-auth has created its tables. Add a new
 * entry for every change; never edit one that has shipped.
 *
 * Columns use types every Kysely dialect has (`text`, `integer`, `real`), so
 * the same migrations run on Postgres.
 */
import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const migrations: Record<string, Migration> = {
  "0001_scrapers": {
    async up(db: Kysely<any>) {
      await db.schema
        .createTable("scraper")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("ownerId", "text", (c) => c.notNull().references("user.id").onDelete("cascade"))
        .addColumn("slug", "text", (c) => c.notNull())
        .addColumn("title", "text", (c) => c.notNull())
        .addColumn("description", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("visibility", "text", (c) =>
          c
            .notNull()
            .defaultTo("private")
            .check(sqlIn("visibility", ["private", "unlisted", "public"])),
        )
        .addColumn("format", "text", (c) => c.notNull().defaultTo("json"))
        .addColumn("text", "text", (c) => c.notNull())
        .addColumn("definition", "text", (c) => c.notNull())
        .addColumn("urlPatterns", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("sourceHost", "text")
        .addColumn("sourceType", "text", (c) => c.notNull())
        .addColumn("tags", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("revision", "integer", (c) => c.notNull().defaultTo(1))
        .addColumn("forkedFrom", "text", (c) => c.references("scraper.id").onDelete("set null"))
        .addColumn("checkInterval", "integer")
        .addColumn("checkMode", "text", (c) => c.notNull().defaultTo("shape"))
        .addColumn("minCoverage", "real")
        .addColumn("nextCheckAt", "integer")
        .addColumn("lastCheckId", "text")
        .addColumn("lastCheckStatus", "text")
        .addColumn("lastCheckedAt", "integer")
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addColumn("updatedAt", "integer", (c) => c.notNull())
        .addUniqueConstraint("scraper_owner_slug", ["ownerId", "slug"])
        .execute();
      await db.schema
        .createIndex("scraper_owner_updated")
        .on("scraper")
        .columns(["ownerId", "updatedAt"])
        .execute();
      await db.schema
        .createIndex("scraper_visibility_updated")
        .on("scraper")
        .columns(["visibility", "updatedAt"])
        .execute();
      await db.schema
        .createIndex("scraper_next_check")
        .on("scraper")
        .column("nextCheckAt")
        .execute();
      await db.schema
        .createIndex("scraper_source_host")
        .on("scraper")
        .column("sourceHost")
        .execute();

      await db.schema
        .createTable("scraperRevision")
        .addColumn("scraperId", "text", (c) =>
          c.notNull().references("scraper.id").onDelete("cascade"),
        )
        .addColumn("revision", "integer", (c) => c.notNull())
        .addColumn("format", "text", (c) => c.notNull())
        .addColumn("text", "text", (c) => c.notNull())
        .addColumn("message", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("authorId", "text", (c) => c.notNull())
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addPrimaryKeyConstraint("scraper_revision_pk", ["scraperId", "revision"])
        .execute();

      await db.schema
        .createTable("checkRun")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("scraperId", "text", (c) =>
          c.notNull().references("scraper.id").onDelete("cascade"),
        )
        .addColumn("revision", "integer", (c) => c.notNull())
        .addColumn("trigger", "text", (c) => c.notNull())
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("message", "text", (c) => c.notNull())
        .addColumn("mode", "text", (c) => c.notNull())
        .addColumn("coverage", "real")
        .addColumn("durationMs", "integer", (c) => c.notNull())
        .addColumn("result", "text", (c) => c.notNull())
        .addColumn("checkedAt", "integer", (c) => c.notNull())
        .execute();
      await db.schema
        .createIndex("check_run_scraper_checked")
        .on("checkRun")
        .columns(["scraperId", "checkedAt"])
        .execute();

      await db.schema
        .createTable("aiGeneration")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("userId", "text", (c) => c.notNull().references("user.id").onDelete("cascade"))
        .addColumn("url", "text", (c) => c.notNull())
        .addColumn("intent", "text", (c) => c.notNull())
        .addColumn("model", "text", (c) => c.notNull())
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("error", "text")
        .addColumn("definition", "text")
        .addColumn("steps", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("promptTokens", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("completionTokens", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("cost", "real")
        .addColumn("durationMs", "integer")
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .execute();
      await db.schema
        .createIndex("ai_generation_user_created")
        .on("aiGeneration")
        .columns(["userId", "createdAt"])
        .execute();
    },
  },
  "0002_sites_and_connections": {
    async up(db: Kysely<any>) {
      await db.schema
        .alterTable("aiGeneration")
        .addColumn("purpose", "text", (c) => c.notNull().defaultTo("definition"))
        .execute();

      await db.schema
        .createTable("token")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("userId", "text", (c) => c.notNull().references("user.id").onDelete("cascade"))
        .addColumn("kind", "text", (c) => c.notNull().check(sqlIn("kind", ["api", "bridge"])))
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("prefix", "text", (c) => c.notNull())
        .addColumn("tokenHash", "text", (c) => c.notNull().unique())
        .addColumn("lastHello", "text")
        .addColumn("lastUsedAt", "integer")
        .addColumn("expiresAt", "integer")
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("token_user").on("token").columns(["userId", "kind"]).execute();

      await db.schema
        .createTable("site")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("ownerId", "text", (c) => c.notNull().references("user.id").onDelete("cascade"))
        .addColumn("slug", "text", (c) => c.notNull())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("startUrl", "text", (c) => c.notNull())
        .addColumn("domains", "text", (c) => c.notNull())
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addColumn("updatedAt", "integer", (c) => c.notNull())
        .addUniqueConstraint("site_owner_slug", ["ownerId", "slug"])
        .execute();

      for (const table of ["siteSignInVersion", "siteCapabilityVersion"] as const) {
        let create = db.schema
          .createTable(table)
          .addColumn("id", "text", (c) => c.primaryKey())
          .addColumn("siteId", "text", (c) =>
            c.notNull().references("site.id").onDelete("cascade"),
          );
        if (table === "siteCapabilityVersion") {
          create = create.addColumn("key", "text", (c) => c.notNull());
        }
        create = create
          .addColumn("version", "integer", (c) => c.notNull())
          .addColumn("status", "text", (c) =>
            c
              .notNull()
              .defaultTo("draft")
              .check(sqlIn("status", ["draft", "tested", "active", "retired"])),
          )
          .addColumn("definition", "text", (c) => c.notNull())
          .addColumn("source", "text", (c) =>
            c
              .notNull()
              .defaultTo("manual")
              .check(sqlIn("source", ["manual", "detected", "ai", "import"])),
          )
          .addColumn("note", "text")
          .addColumn("aiGenerationId", "text", (c) =>
            c.references("aiGeneration.id").onDelete("set null"),
          )
          .addColumn("testedAt", "integer")
          .addColumn("testRunId", "text");
        if (table === "siteCapabilityVersion") {
          create = create
            .addColumn("health", "text", (c) => c.notNull().defaultTo("ok"))
            .addColumn("healthError", "text")
            .addColumn("healthShape", "text")
            .addColumn("healthAt", "integer")
            .addColumn("lastRunAt", "integer")
            .addColumn("lastOkAt", "integer");
        }
        await create
          .addColumn("createdAt", "integer", (c) => c.notNull())
          .addColumn("updatedAt", "integer", (c) => c.notNull())
          .execute();
      }
      await db.schema
        .createIndex("site_sign_in_version_unique")
        .on("siteSignInVersion")
        .columns(["siteId", "version"])
        .unique()
        .execute();
      // At most one active sign-in definition per site, and one active version per capability.
      await db.schema
        .createIndex("site_sign_in_version_active")
        .on("siteSignInVersion")
        .column("siteId")
        .unique()
        .where(sql.ref("status"), "=", "active")
        .execute();
      await db.schema
        .createIndex("site_capability_version_unique")
        .on("siteCapabilityVersion")
        .columns(["siteId", "key", "version"])
        .unique()
        .execute();
      await db.schema
        .createIndex("site_capability_version_active")
        .on("siteCapabilityVersion")
        .columns(["siteId", "key"])
        .unique()
        .where(sql.ref("status"), "=", "active")
        .execute();

      await db.schema
        .createTable("oauthApp")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("ownerId", "text", (c) => c.notNull().references("user.id").onDelete("cascade"))
        .addColumn("slug", "text", (c) => c.notNull())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("clientId", "text", (c) => c.notNull())
        .addColumn("clientSecret", "text")
        .addColumn("authorizationUrl", "text", (c) => c.notNull())
        .addColumn("tokenUrl", "text", (c) => c.notNull())
        .addColumn("scopes", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("authParams", "text", (c) => c.notNull().defaultTo("{}"))
        .addColumn("apiDomains", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addColumn("updatedAt", "integer", (c) => c.notNull())
        .addUniqueConstraint("oauth_app_owner_slug", ["ownerId", "slug"])
        .execute();

      await db.schema
        .createTable("connection")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("ownerId", "text", (c) => c.notNull().references("user.id").onDelete("cascade"))
        .addColumn("kind", "text", (c) => c.notNull().check(sqlIn("kind", ["site", "oauth"])))
        .addColumn("siteId", "text", (c) => c.references("site.id").onDelete("cascade"))
        .addColumn("oauthAppId", "text", (c) => c.references("oauthApp.id").onDelete("cascade"))
        .addColumn("label", "text", (c) => c.notNull())
        .addColumn("credentials", "text", (c) => c.notNull())
        .addColumn("hint", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("scopes", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("expiresAt", "integer")
        .addColumn("oauthError", "text")
        .addColumn("lastUsedAt", "integer")
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addColumn("updatedAt", "integer", (c) => c.notNull())
        .execute();
      await db.schema
        .createIndex("connection_owner")
        .on("connection")
        .columns(["ownerId", "kind"])
        .execute();
      await db.schema.createIndex("connection_site").on("connection").column("siteId").execute();
      await db.schema
        .createIndex("connection_oauth_expiry")
        .on("connection")
        .column("expiresAt")
        .execute();

      await db.schema
        .createTable("siteSession")
        .addColumn("connectionId", "text", (c) =>
          c.primaryKey().references("connection.id").onDelete("cascade"),
        )
        .addColumn("siteId", "text", (c) => c.notNull().references("site.id").onDelete("cascade"))
        .addColumn("status", "text", (c) =>
          c.notNull().check(sqlIn("status", ["authenticated", "expired", "error"])),
        )
        .addColumn("state", "text", (c) => c.notNull())
        .addColumn("signInVersionId", "text", (c) =>
          c.references("siteSignInVersion.id").onDelete("set null"),
        )
        .addColumn("authenticatedAt", "integer", (c) => c.notNull())
        .addColumn("checkedAt", "integer")
        .addColumn("checkError", "text")
        .addColumn("expiresAt", "integer")
        .addColumn("nextCheckAt", "integer")
        .addColumn("updatedAt", "integer", (c) => c.notNull())
        .execute();
      await db.schema
        .createIndex("site_session_next_check")
        .on("siteSession")
        .column("nextCheckAt")
        .execute();

      await db.schema
        .createTable("siteRun")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("siteId", "text", (c) => c.notNull().references("site.id").onDelete("cascade"))
        .addColumn("ownerId", "text", (c) => c.notNull().references("user.id").onDelete("cascade"))
        .addColumn("connectionId", "text", (c) =>
          c.references("connection.id").onDelete("set null"),
        )
        .addColumn("signInVersionId", "text", (c) =>
          c.references("siteSignInVersion.id").onDelete("set null"),
        )
        .addColumn("capabilityVersionId", "text", (c) =>
          c.references("siteCapabilityVersion.id").onDelete("set null"),
        )
        .addColumn("kind", "text", (c) =>
          c.notNull().check(sqlIn("kind", ["inspect", "sign-in", "record", "test"])),
        )
        .addColumn("mode", "text")
        .addColumn("status", "text", (c) =>
          c
            .notNull()
            .defaultTo("queued")
            .check(
              sqlIn("status", ["queued", "running", "waiting", "succeeded", "failed", "cancelled"]),
            ),
        )
        .addColumn("waitingFor", "text")
        .addColumn("control", "text")
        .addColumn("log", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("observations", "text", (c) => c.notNull().defaultTo("{}"))
        .addColumn("screenshot", "text")
        .addColumn("url", "text")
        .addColumn("error", "text")
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addColumn("startedAt", "integer")
        .addColumn("finishedAt", "integer")
        .execute();
      await db.schema
        .createIndex("site_run_site_created")
        .on("siteRun")
        .columns(["siteId", "createdAt"])
        .execute();
    },
  },
  "0003_connect_sessions": {
    async up(db: Kysely<any>) {
      // Scoped tokens: API tokens an app got by pairing (a connect session), limited to the
      // connections in their grant and to an effect ceiling.
      await db.schema
        .alterTable("token")
        .addColumn("scoped", "integer", (c) => c.notNull().defaultTo(0))
        .execute();
      await db.schema.alterTable("token").addColumn("clientName", "text").execute();
      await db.schema.alterTable("token").addColumn("clientDetail", "text").execute();
      await db.schema.alterTable("token").addColumn("maxEffect", "text").execute();

      await db.schema
        .createTable("tokenConnection")
        .addColumn("tokenId", "text", (c) => c.notNull().references("token.id").onDelete("cascade"))
        .addColumn("connectionId", "text", (c) =>
          c.notNull().references("connection.id").onDelete("cascade"),
        )
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addPrimaryKeyConstraint("token_connection_pk", ["tokenId", "connectionId"])
        .execute();
      await db.schema
        .createIndex("token_connection_connection")
        .on("tokenConnection")
        .column("connectionId")
        .execute();

      await db.schema
        .createTable("connectSession")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("kind", "text", (c) =>
          c.notNull().check(sqlIn("kind", ["pair", "oauth", "site", "repair"])),
        )
        .addColumn("status", "text", (c) =>
          c
            .notNull()
            .defaultTo("pending")
            .check(
              sqlIn("status", [
                "pending",
                "working",
                "waiting",
                "completed",
                "declined",
                "failed",
                "expired",
                "cancelled",
              ]),
            ),
        )
        .addColumn("userId", "text", (c) => c.references("user.id").onDelete("cascade"))
        .addColumn("tokenId", "text", (c) => c.references("token.id").onDelete("cascade"))
        .addColumn("pollTokenHash", "text", (c) => c.unique())
        .addColumn("clientName", "text", (c) => c.notNull())
        .addColumn("clientDetail", "text")
        .addColumn("want", "text")
        .addColumn("maxEffect", "text", (c) => c.notNull().defaultTo("write"))
        .addColumn("code", "text", (c) => c.notNull())
        .addColumn("connections", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("added", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("runId", "text", (c) => c.references("siteRun.id").onDelete("set null"))
        .addColumn("runOwned", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("waitingFor", "text")
        .addColumn("error", "text")
        .addColumn("issuedTokenId", "text", (c) => c.references("token.id").onDelete("set null"))
        .addColumn("sealedToken", "text")
        .addColumn("deliveredAt", "integer")
        .addColumn("ip", "text")
        .addColumn("version", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("expiresAt", "integer", (c) => c.notNull())
        .addColumn("settledAt", "integer")
        .addColumn("createdAt", "integer", (c) => c.notNull())
        .addColumn("updatedAt", "integer", (c) => c.notNull())
        .execute();
      await db.schema
        .createIndex("connect_session_status")
        .on("connectSession")
        .columns(["status", "expiresAt"])
        .execute();
      await db.schema
        .createIndex("connect_session_run")
        .on("connectSession")
        .column("runId")
        .execute();
      await db.schema
        .createIndex("connect_session_user")
        .on("connectSession")
        .columns(["userId", "status"])
        .execute();
      // Deleting a token cascades (or sets null) through these.
      await db.schema
        .createIndex("connect_session_token")
        .on("connectSession")
        .column("tokenId")
        .execute();
      await db.schema
        .createIndex("connect_session_issued_token")
        .on("connectSession")
        .column("issuedTokenId")
        .execute();
    },
  },
};

/** A `CHECK (column IN (...))` constraint. Values are literals from this file. */
function sqlIn(column: string, values: string[]) {
  return sql.raw(`"${column}" in (${values.map((v) => `'${v}'`).join(", ")})`);
}
