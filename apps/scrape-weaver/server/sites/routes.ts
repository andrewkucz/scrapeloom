/**
 * `/api/sites` (signed in): the web app's sites API. Bodies and answers are in `types.ts`, in
 * the internal envelope (`{ok: true, ...}` / `{ok: false, error}`). `:site` is a site's id or
 * slug everywhere.
 */
import { Hono } from "hono";
import { z } from "zod";
import { internalError, jsonBody } from "../api-error.ts";
import { siteConnectionInput } from "../connections/routes.ts";
import { createSiteConnection } from "../connections/store.ts";
import type { AppEnv } from "../context.ts";
import {
  capabilityCurl,
  replayFixtures,
  runActiveCapability,
  testCapabilityVersion,
} from "./capabilities.ts";
import { proposeCapabilities, proposeSignIn } from "./proposer.ts";
import { startSiteRun } from "./runner.ts";
import {
  activateCapabilityVersion,
  activateSignInVersion,
  controlRun,
  createSite,
  deleteCapabilityVersion,
  deleteSignInVersion,
  deleteSite,
  getRun,
  getSiteInfo,
  listCapabilities,
  listRuns,
  listSignInVersions,
  listSites,
  resolveSite,
  retireCapabilityVersion,
  retireSignInVersion,
  saveCapabilityVersion,
  saveSignInVersion,
  siteLogins,
  updateSite,
} from "./store.ts";

const definition = z.record(z.string(), z.unknown());
const id = z.string().trim().min(1).max(100);
const domains = z.array(z.string().trim().min(1).max(253)).min(1).max(10);

export const siteCreateInput = z.object({
  name: z.string().trim().min(1).max(100),
  startUrl: z.string().trim().min(1).max(2_000),
  domains: domains.optional(),
  slug: z.string().trim().min(1).max(60).optional(),
  signIn: definition.optional(),
});

const siteUpdateInput = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  startUrl: z.string().trim().min(1).max(2_000).optional(),
  domains: domains.optional(),
  slug: z.string().trim().min(1).max(60).optional(),
});

const versionInput = z.object({ definition, note: z.string().max(500).nullish() });
const proposeInput = z.object({ runId: id.nullish(), versionId: id.nullish() });
const activateInput = z.object({ force: z.boolean().optional() }).default({});
const capabilityInput = z.record(z.string(), z.unknown());

export const capabilityRunInput = z.object({
  connection: id,
  input: capabilityInput.optional(),
});

export const signInInput = z.object({
  connection: id,
  versionId: id.nullish(),
  mode: z.enum(["auto", "manual"]).optional(),
});

const recordInput = z.object({
  connection: id.nullish(),
  url: z.string().trim().url().nullish(),
  useAi: z.boolean().optional(),
});

const testInput = z.object({
  connection: id.nullish(),
  input: capabilityInput.optional(),
  confirm: z.boolean().optional(),
});

const ok = <T extends object>(body: T) => ({ ok: true as const, ...body });

export const siteRoutes = new Hono<AppEnv>()
  .onError((error, c) => internalError(c, error))
  // Runs first, so `runs` is never read as a site.
  .get("/runs/:runId", async (c) =>
    c.json(ok({ run: await getRun(c.get("user").id, c.req.param("runId")) })),
  )
  .post(
    "/runs/:runId/control",
    jsonBody(z.object({ action: z.enum(["confirm", "cancel"]) })),
    async (c) =>
      c.json(
        ok({
          run: await controlRun(c.get("user").id, c.req.param("runId"), c.req.valid("json").action),
        }),
      ),
  )
  .get("/", async (c) => c.json(ok({ sites: await listSites(c.get("user").id, c.req.url) })))
  .post("/", jsonBody(siteCreateInput), async (c) =>
    c.json(ok({ site: await createSite(c.get("user").id, c.req.valid("json"), c.req.url) }), 201),
  )
  .get("/:site", async (c) =>
    c.json(ok({ site: await getSiteInfo(c.get("user").id, c.req.param("site"), c.req.url) })),
  )
  .patch("/:site", jsonBody(siteUpdateInput), async (c) =>
    c.json(
      ok({
        site: await updateSite(
          c.get("user").id,
          c.req.param("site"),
          c.req.valid("json"),
          c.req.url,
        ),
      }),
    ),
  )
  .delete("/:site", async (c) => {
    await deleteSite(c.get("user").id, c.req.param("site"));
    return c.json(ok({}));
  })

  // Sign-in definitions
  .get("/:site/sign-ins", async (c) =>
    c.json(ok({ versions: await listSignInVersions(c.get("user").id, c.req.param("site")) })),
  )
  .post("/:site/sign-ins", jsonBody(versionInput), async (c) => {
    const body = c.req.valid("json");
    const version = await saveSignInVersion(c.get("user").id, c.req.param("site"), {
      definition: body.definition,
      note: body.note ?? null,
    });
    return c.json(ok({ version }), 201);
  })
  .post("/:site/sign-ins/propose", jsonBody(proposeInput), async (c) =>
    c.json(
      ok({
        version: await proposeSignIn(c.get("user").id, c.req.param("site"), c.req.valid("json")),
      }),
    ),
  )
  .post("/:site/sign-ins/:versionId/activate", jsonBody(activateInput), async (c) =>
    c.json(
      ok({
        version: await activateSignInVersion(
          c.get("user").id,
          c.req.param("site"),
          c.req.param("versionId"),
          c.req.valid("json"),
        ),
      }),
    ),
  )
  .post("/:site/sign-ins/:versionId/retire", async (c) =>
    c.json(
      ok({
        version: await retireSignInVersion(
          c.get("user").id,
          c.req.param("site"),
          c.req.param("versionId"),
        ),
      }),
    ),
  )
  .delete("/:site/sign-ins/:versionId", async (c) => {
    await deleteSignInVersion(c.get("user").id, c.req.param("site"), c.req.param("versionId"));
    return c.json(ok({}));
  })

  // Runs in the bridge
  .post(
    "/:site/inspect",
    jsonBody(z.object({ useAi: z.boolean().optional() }).default({})),
    async (c) => {
      const run = await startSiteRun(c.get("user").id, c.req.param("site"), {
        kind: "inspect",
        useAi: c.req.valid("json").useAi,
      });
      return c.json(ok({ run }), 201);
    },
  )
  .post("/:site/sign-in", jsonBody(signInInput), async (c) => {
    const body = c.req.valid("json");
    const run = await startSiteRun(c.get("user").id, c.req.param("site"), {
      kind: "sign-in",
      connection: body.connection,
      versionId: body.versionId,
      mode: body.mode,
    });
    return c.json(ok({ run }), 201);
  })
  .post("/:site/record", jsonBody(recordInput), async (c) => {
    const body = c.req.valid("json");
    const run = await startSiteRun(c.get("user").id, c.req.param("site"), {
      kind: "record",
      connection: body.connection,
      url: body.url,
      useAi: body.useAi,
    });
    return c.json(ok({ run }), 201);
  })
  .get("/:site/runs", async (c) =>
    c.json(ok({ runs: await listRuns(c.get("user").id, c.req.param("site")) })),
  )

  // Logins
  .get("/:site/connections", async (c) =>
    c.json(ok({ connections: await siteLogins(c.get("user").id, c.req.param("site"), c.req.url) })),
  )
  .post("/:site/connections", jsonBody(siteConnectionInput.omit({ site: true })), async (c) => {
    const site = await resolveSite(c.get("user").id, c.req.param("site"));
    const connection = await createSiteConnection(
      c.get("user").id,
      { ...c.req.valid("json"), site: site.id },
      c.req.url,
    );
    return c.json(ok({ connection }), 201);
  })

  // Capabilities
  .get("/:site/capabilities", async (c) =>
    c.json(ok({ capabilities: await listCapabilities(c.get("user").id, c.req.param("site")) })),
  )
  .post("/:site/capabilities", jsonBody(versionInput), async (c) => {
    const body = c.req.valid("json");
    const version = await saveCapabilityVersion(c.get("user").id, c.req.param("site"), {
      definition: body.definition,
      note: body.note ?? null,
    });
    return c.json(ok({ version }), 201);
  })
  .post("/:site/capabilities/propose", jsonBody(proposeInput), async (c) =>
    c.json(
      ok({
        versions: await proposeCapabilities(
          c.get("user").id,
          c.req.param("site"),
          c.req.valid("json"),
        ),
      }),
    ),
  )
  .post("/:site/capabilities/versions/:versionId/activate", jsonBody(activateInput), async (c) =>
    c.json(
      ok({
        version: await activateCapabilityVersion(
          c.get("user").id,
          c.req.param("site"),
          c.req.param("versionId"),
          c.req.valid("json"),
        ),
      }),
    ),
  )
  .post("/:site/capabilities/versions/:versionId/retire", async (c) =>
    c.json(
      ok({
        version: await retireCapabilityVersion(
          c.get("user").id,
          c.req.param("site"),
          c.req.param("versionId"),
        ),
      }),
    ),
  )
  .delete("/:site/capabilities/versions/:versionId", async (c) => {
    await deleteCapabilityVersion(c.get("user").id, c.req.param("site"), c.req.param("versionId"));
    return c.json(ok({}));
  })
  .post("/:site/capabilities/versions/:versionId/test", jsonBody(testInput), async (c) =>
    c.json(
      ok({
        run: await testCapabilityVersion(
          c.get("user").id,
          c.req.param("site"),
          c.req.param("versionId"),
          c.req.valid("json"),
          c.req.raw.signal,
        ),
      }),
    ),
  )
  .post(
    "/:site/capabilities/versions/:versionId/curl",
    jsonBody(z.object({ input: capabilityInput.default({}) })),
    async (c) =>
      c.json(
        ok(
          await capabilityCurl(
            c.get("user").id,
            c.req.param("site"),
            c.req.param("versionId"),
            c.req.valid("json").input,
          ),
        ),
      ),
  )
  .post("/:site/capabilities/versions/:versionId/replay", async (c) =>
    c.json(
      ok({
        results: await replayFixtures(
          c.get("user").id,
          c.req.param("site"),
          c.req.param("versionId"),
        ),
      }),
    ),
  )
  .post("/:site/capabilities/:key/run", jsonBody(capabilityRunInput), async (c) =>
    c.json(
      ok({
        result: await runActiveCapability(
          c.get("user").id,
          c.req.param("site"),
          c.req.param("key"),
          c.req.valid("json"),
          c.req.raw.signal,
        ),
      }),
    ),
  );
