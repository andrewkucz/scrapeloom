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
        "connection",
        "oauthApp",
        "scraper",
        "site",
        "siteCapabilityVersion",
        "siteRun",
        "siteSession",
        "siteSignInVersion",
        "token",
        "user",
      ]),
    );
  });
});
