import { sql } from "kysely";
import { describe, expect, it } from "vite-plus/test";
import { ensureSchema } from "../server/auth.ts";
import { db } from "../server/db/database.ts";

describe("database schema", () => {
  it("applies every migration to a fresh database", async () => {
    await ensureSchema();
    const tables = (await db.introspection.getTables()).map((t) => t.name).sort();
    expect(tables).toEqual(
      expect.arrayContaining([
        "aiGeneration",
        "connectSession",
        "connection",
        "oauthApp",
        "scraper",
        "site",
        "siteCapabilityVersion",
        "siteRun",
        "siteSession",
        "siteSignInVersion",
        "token",
        "tokenConnection",
        "user",
      ]),
    );
    const indexes = await sql<{ name: string }>`
      select name from sqlite_master where type = 'index' and tbl_name = 'connectSession'
    `.execute(db);
    expect(indexes.rows.map((r) => r.name)).toEqual(
      expect.arrayContaining(["connect_session_token", "connect_session_issued_token"]),
    );
  });
});
