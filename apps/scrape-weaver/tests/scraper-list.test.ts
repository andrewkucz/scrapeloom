import { describe, expect, it } from "vite-plus/test";
import { db } from "../server/db/database.ts";
import type { Visibility } from "../server/db/schema.ts";
import { create, update } from "../server/scrapers/store.ts";
import { apiToken, call, makeUser } from "./helpers.ts";

const save = (ownerId: string, name: string, visibility: Visibility = "private", extra = {}) =>
  create(ownerId, {
    text: JSON.stringify({
      name,
      source: { type: "json", url: "https://shop.example/api" },
      extract: { path: "/x" },
      example: 1,
      ...extra,
    }),
    format: "json",
    visibility,
  });

const slugs = (body: { scrapers: { slug: string }[] }) => body.scrapers.map((s) => s.slug).sort();

describe("GET /api/v1/scrapers", () => {
  it("lists your own by default, and everyone's public ones on request", async () => {
    const [ann, bob] = [await makeUser(), await makeUser()];
    const token = await apiToken(ann.id);
    const inputs = { type: "object", properties: { id: { type: "string" } } };
    const id = await save(ann.id, "ann-private", "private", { inputs });
    await save(ann.id, "ann-public", "public");
    await save(bob.id, "bob-private");
    await save(bob.id, "bob-unlisted", "unlisted");
    await save(bob.id, "bob-public", "public");

    const mine = await call("/api/v1/scrapers", { token });
    expect(mine.status).toBe(200);
    expect(slugs(mine.body)).toEqual(["ann-private", "ann-public"]);
    expect(mine.body.nextCursor).toBeNull();
    const one = mine.body.scrapers.find((s: { id: string }) => s.id === id);
    expect(one).toEqual({
      id,
      slug: "ann-private",
      title: "ann-private",
      description: "",
      visibility: "private",
      owner: { id: ann.id, name: ann.name },
      mine: true,
      inputs,
      urlPatterns: [],
      sourceHost: "shop.example",
      tags: [],
      revision: 1,
      lastCheck: null,
      url: `https://weaver.test/app/scrapers/${id}`,
      createdAt: expect.stringMatching(/Z$/),
      updatedAt: expect.stringMatching(/Z$/),
    });

    const shared = await call("/api/v1/scrapers?scope=public", { token });
    expect(slugs(shared.body)).toEqual(["ann-public", "bob-public"]);
    const bobs = shared.body.scrapers.find((s: { slug: string }) => s.slug === "bob-public");
    expect(bobs).toMatchObject({ mine: false, inputs: null, owner: { name: bob.name } });
    expect(JSON.stringify(shared.body)).not.toContain(bob.email);

    const only = await call("/api/v1/scrapers?visibility=private", { token });
    expect(slugs(only.body)).toEqual(["ann-private"]);
    // A search never reaches outside the scope.
    expect(slugs((await call("/api/v1/scrapers?q=BOB", { token })).body)).toEqual([]);
    const found = await call("/api/v1/scrapers?scope=public&q=BOB", { token });
    expect(slugs(found.body)).toEqual(["bob-public"]);
    expect(slugs((await call("/api/v1/scrapers?q=%25", { token })).body)).toEqual([]);
  });

  it("pages through all of them once, even ones created together or saved meanwhile", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    const ids: string[] = [];
    for (let n = 0; n < 5; n++) ids.push(await save(user.id, `s${n}`));
    await db.updateTable("scraper").set({ createdAt: 1_000 }).where("id", "in", ids).execute();
    const newest = await save(user.id, "newest");

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor ? `&cursor=${cursor}` : "";
      const { body } = await call(`/api/v1/scrapers?limit=2${query}`, { token });
      seen.push(...body.scrapers.map((s: { id: string }) => s.id));
      cursor = body.nextCursor;
      pages++;
      // Saving one that's still to come doesn't move it.
      if (pages === 1) {
        const later = ids.find((id) => !seen.includes(id))!;
        await update(later, user.id, { title: "Edited" });
      }
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen[0]).toBe(newest);
    expect([...seen].sort()).toEqual([...ids, newest].sort());
  });

  it("refuses bad parameters, naming them", async () => {
    const token = await apiToken((await makeUser()).id);
    for (const [query, path] of [
      ["scope=all", "scope"],
      ["limit=0", "limit"],
      ["limit=101", "limit"],
      ["cursor=nope", "cursor"],
      ["scope=public&visibility=private", "visibility"],
    ] as const) {
      const res = await call(`/api/v1/scrapers?${query}`, { token });
      expect(res.status, query).toBe(400);
      expect(res.body.error).toMatchObject({ code: "BAD_REQUEST", issues: [{ path }] });
    }
    expect((await call("/api/v1/scrapers")).status).toBe(401);
  });
});
