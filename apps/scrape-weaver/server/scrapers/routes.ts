/**
 * `/api/scrapers`: saved scrapers, their revisions, sharing, forks, and
 * health checks.
 */
import { ScraperDefinitionError } from "@scrapeloom/core";
import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { stringify as toYaml } from "yaml";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import { serializeError } from "../errors.ts";
import { queue, scheduler } from "../jobs/index.ts";
import { QueueError } from "../jobs/queue.ts";
import { activeChecks, checkAllNow, submitCheck } from "./checks.ts";
import * as store from "./store.ts";

const visibility = z.enum(["private", "unlisted", "public"]);
const format = z.enum(["json", "yaml"]);
const text = z.string().min(1).max(1_000_000);

const createBody = z.object({
  text,
  format: format.default("json"),
  title: z.string().max(200).optional(),
  description: z.string().max(4_000).optional(),
  visibility: visibility.optional(),
});
const patchBody = z.object({
  text: text.optional(),
  format: format.optional(),
  title: z.string().max(200).optional(),
  description: z.string().max(4_000).optional(),
  visibility: visibility.optional(),
  message: z.string().max(500).optional(),
  baseRevision: z.number().int().positive().optional(),
  /** Minutes between scheduled checks (hourly to weekly), or null to stop. */
  checkInterval: z.number().int().min(60).max(10_080).nullable().optional(),
  checkMode: z.enum(["shape", "subset", "exact"]).optional(),
  minCoverage: z.number().min(0).max(1).nullable().optional(),
});
const importBody = z.object({
  definitions: z.array(z.object({ name: z.string().max(200), text, format })).max(200),
});

/** Store and definition errors as `{ ok: false }` with a fitting status. */
function fail(c: Context, error: unknown) {
  if (error instanceof store.ScraperStoreError) {
    return c.json(
      { ok: false as const, error: { name: error.name, code: error.code, message: error.message } },
      error.status,
    );
  }
  if (error instanceof ScraperDefinitionError) {
    return c.json({ ok: false as const, error: serializeError(error) }, 422);
  }
  if (error instanceof QueueError) {
    return c.json(
      { ok: false as const, error: { name: error.name, code: error.code, message: error.message } },
      error.status,
    );
  }
  throw error;
}

/** Adds what the queue knows (a check waiting or running) to each summary. */
function withChecking<T extends { id: string; checking?: "queued" | "running" | null }>(
  items: T[],
): T[] {
  const active = activeChecks(queue);
  const now = Date.now();
  for (const item of items) {
    const due =
      "schedule" in item && (item as { schedule: { nextAt: number | null } }).schedule.nextAt;
    item.checking =
      active.get(item.id) ?? (typeof due === "number" && due <= now ? "queued" : null);
  }
  return items;
}

export const scraperRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const user = c.get("user");
    const scope = c.req.query("scope") === "public" ? "public" : "mine";
    const scrapers =
      scope === "public"
        ? await store.listPublic(user.id, c.req.query("q") ?? "")
        : withChecking(await store.listMine(user.id));
    return c.json({ ok: true as const, scrapers });
  })
  .get("/match", async (c) => {
    const url = c.req.query("url");
    if (!url) return c.json({ ok: true as const, matches: [] });
    return c.json({ ok: true as const, matches: await store.matchUrl(url, c.get("user").id) });
  })
  .post("/", zValidator("json", createBody), async (c) => {
    try {
      const id = await store.create(c.get("user").id, c.req.valid("json"));
      return c.json(
        { ok: true as const, scraper: await store.getDetail(id, c.get("user").id) },
        201,
      );
    } catch (error) {
      return fail(c, error);
    }
  })
  .post("/import", zValidator("json", importBody), async (c) => {
    const user = c.get("user");
    const imported: string[] = [];
    const failed: { name: string; message: string }[] = [];
    for (const item of c.req.valid("json").definitions) {
      try {
        imported.push(
          await store.create(user.id, {
            text: item.text,
            format: item.format,
            message: "Imported from the browser library",
          }),
        );
      } catch (error) {
        failed.push({
          name: item.name,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return c.json({ ok: true as const, imported: imported.length, failed });
  })
  .post("/check-all", async (c) => {
    const count = await checkAllNow(c.get("user").id);
    void scheduler.tick();
    return c.json({ ok: true as const, count });
  })
  .get("/:id", async (c) => {
    try {
      const [detail] = withChecking([await store.getDetail(c.req.param("id"), c.get("user").id)]);
      return c.json({ ok: true as const, scraper: detail! });
    } catch (error) {
      return fail(c, error);
    }
  })
  .patch("/:id", zValidator("json", patchBody), async (c) => {
    const user = c.get("user");
    try {
      const patch = c.req.valid("json");
      await store.update(c.req.param("id"), user.id, patch);
      if (patch.checkInterval) void scheduler.tick();
      return c.json({
        ok: true as const,
        scraper: await store.getDetail(c.req.param("id"), user.id),
      });
    } catch (error) {
      return fail(c, error);
    }
  })
  .delete("/:id", async (c) => {
    try {
      await store.remove(c.req.param("id"), c.get("user").id);
      return c.json({ ok: true as const });
    } catch (error) {
      return fail(c, error);
    }
  })
  .post("/:id/fork", async (c) => {
    const user = c.get("user");
    try {
      const id = await store.fork(c.req.param("id"), user.id);
      return c.json({ ok: true as const, scraper: await store.getDetail(id, user.id) }, 201);
    } catch (error) {
      return fail(c, error);
    }
  })
  .get("/:id/revisions/:revision", async (c) => {
    try {
      const revision = await store.getRevision(
        c.req.param("id"),
        Number(c.req.param("revision")),
        c.get("user").id,
      );
      return c.json({ ok: true as const, revision });
    } catch (error) {
      return fail(c, error);
    }
  })
  .post("/:id/check", async (c) => {
    const user = c.get("user");
    try {
      const scraper = await store.ownedScraper(c.req.param("id"), user.id);
      const job = submitCheck(queue, scraper.id, user.id, scraper.slug);
      return c.json({ ok: true as const, queued: job !== null }, 202);
    } catch (error) {
      return fail(c, error);
    }
  })
  .get("/:id/checks/:checkId", async (c) => {
    try {
      const check = await store.getCheck(
        c.req.param("id"),
        c.req.param("checkId"),
        c.get("user").id,
      );
      return c.json({ ok: true as const, check });
    } catch (error) {
      return fail(c, error);
    }
  });

/**
 * `/api/public/definitions/:id.json` (or `.yaml`): the definition of an
 * unlisted or public scraper, readable without signing in, so it can be
 * used from code or the CLI.
 */
export const publicRoutes = new Hono().get("/definitions/:file", async (c) => {
  const match = /^([\w-]+?)(?:\.(json|yaml|yml))?$/.exec(c.req.param("file"));
  const scraper = match ? await store.getShared(match[1]!) : null;
  if (!match || !scraper) return c.json({ error: "No such shared definition." }, 404);
  c.header("Cache-Control", "public, max-age=60");
  c.header("Access-Control-Allow-Origin", "*");
  const definition = JSON.parse(scraper.definition) as object;
  if (match[2] === "yaml" || match[2] === "yml") {
    return c.body(toYaml(definition), 200, { "content-type": "application/yaml; charset=utf-8" });
  }
  return c.json(definition);
});
