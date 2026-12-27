/**
 * Running capabilities: versioned, tested operations on a site, run as one of its logins.
 *
 * - `http` capabilities run here, with the login's session bound to the site's domains, through
 *   egress (per-host limits) and paced per site. Cookies the site rotates are kept.
 * - `browser` capabilities run in the owner's bridge with the session restored.
 * - Every run checks its output against the capability's schema. Drift (a mismatch, a missing
 *   prelude value or page element, a status that used to work) marks the version degraded,
 *   with the failing response's shape (types only) for the person and the AI repair.
 *
 * A run that ends up off the site (the session expired) doesn't mark the session expired by
 * itself: it schedules a check of it right away, and the check decides.
 */
import type { CapabilityEffect, CapabilityRunResult } from "@scrapeloom/client";
import {
  atLeastEffect,
  BridgeError,
  type BrowserStep,
  buildCapabilityRequest,
  type CapabilityDefinition,
  type CapabilityFixture,
  type CapabilityRun,
  describeBrowserStep,
  detectLoginForm,
  effectFloor,
  evaluateMapping,
  executeHttpCapability,
  hostInDomains,
  isSensitiveHeader,
  maskBody,
  parseCapability,
  renderTemplate,
  replayFixture,
  schemaIssues,
  scrubSecrets,
  type Session,
  shapeOf,
  type StorageCookie,
  toCurl,
  withInputDefaults,
} from "@scrapeloom/sites";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ApiError, badRequest, notFound } from "../api-error.ts";
import { type BridgeConnection, bridges } from "../bridge/registry.ts";
import { effectAllowed } from "../connect/grants.ts";
import { guardedFetch } from "../connections/fetch.ts";
import { ownedConnection, touchConnection } from "../connections/store.ts";
import { db } from "../db/database.ts";
import type { ConnectionRow, SiteCapabilityVersionRow, SiteRow } from "../db/schema.ts";
import { newId } from "../ids.ts";
import { scrubDeep, sessionSecrets } from "./scrub.ts";
import { sessionFor, siteDomains, type UsableSession } from "./sessions.ts";
import {
  activateCapabilityVersion,
  activeCapabilities,
  capabilityIssues,
  capabilityVersionRow,
  getRun,
  resolveSite,
} from "./store.ts";
import type { CapabilityCurl, FixtureReplay, SiteRun, SiteRunLogEntry } from "./types.ts";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type CapabilityOutcome = CapabilityRun & {
  /** Browser runs: what the extract steps read. */
  extracted?: Record<string, unknown>;
};

// ---------------------------------------------------------------------------
// Pacing
// ---------------------------------------------------------------------------

const nextAt = new Map<string, number>();

/** Least time between two requests to one site, per owner (default 1 s). */
function paceMs(): number {
  const value = Number(process.env.SCRAPE_WEAVER_CAPABILITY_PACE_MS ?? 1_000);
  return Number.isFinite(value) && value >= 0 ? value : 1_000;
}

/** Spaces requests to one site at least `paceMs()` apart (in this process). */
async function pace(key: string): Promise<void> {
  const ms = paceMs();
  if (ms <= 0) return;
  const now = Date.now();
  const at = Math.max(now, nextAt.get(key) ?? 0);
  nextAt.set(key, at + ms);
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

export interface ExecuteOptions {
  /** The login to run as; null runs without a session (public endpoints). */
  connection: ConnectionRow | null;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

/** The login a capability runs as: one of the owner's logins for this site. */
export async function loginFor(
  ownerId: string,
  site: SiteRow,
  connectionId: string | null | undefined,
): Promise<ConnectionRow | null> {
  if (!connectionId) return null;
  const row = await ownedConnection(ownerId, connectionId);
  if (row.kind !== "site" || row.siteId !== site.id) {
    throw badRequest(`"${row.label}" isn't a login for ${site.name}`);
  }
  return row;
}

/**
 * Runs a capability once, keeping cookies the site rotated. Doesn't record drift: callers do
 * (`recordCapabilityOutcome`). Throws `SIGN_IN_REQUIRED` when the login has no usable session
 * and `NO_BRIDGE` for a browser capability without a bridge; other failures come back in the
 * outcome.
 */
export async function executeCapability(
  site: SiteRow,
  def: CapabilityDefinition,
  input: unknown,
  opts: ExecuteOptions,
): Promise<CapabilityOutcome> {
  const domains = siteDomains(site);
  const usable = opts.connection ? await sessionFor(opts.connection) : null;
  let run: CapabilityOutcome;
  if (def.execution.kind === "http") {
    run = await executeHttpCapability(def, input, {
      domains,
      session: usable?.session ?? null,
      fetch: guardedFetch({ signal: opts.signal }),
      signal: opts.signal,
      log: opts.log,
      beforeRequest: () => pace(`${site.ownerId}:${site.id}`),
    });
  } else {
    const bridge = bridges.require(site.ownerId);
    run = await runBrowserCapability(bridge, domains, def, input, usable, opts.log);
  }
  if (opts.connection) {
    await touchConnection(opts.connection);
    if (usable && run.cookies) await usable.persist(run.cookies).catch(() => {});
    if (!run.ok && run.reason === "session") await checkSoon(opts.connection.id);
  }
  return scrubOutcome(run, sessionSecrets(usable?.session, run.cookies));
}

/**
 * The run without session values: a site may echo a cookie or a session header in what it
 * returns (or a mapping may read one), and none of it may reach an output, a fixture, a run's
 * observations or an error. Cookies the site rotated count too. `cookies` stays as it is: it's
 * only ever persisted, sealed.
 */
function scrubOutcome(run: CapabilityOutcome, secrets: string[]): CapabilityOutcome {
  if (!secrets.length) return run;
  const responses = run.responses.map((r) => ({
    ...r,
    url: scrubDeep(r.url, secrets),
    headers: scrubDeep(r.headers, secrets),
    body: scrubDeep(r.body, secrets),
  }));
  const extracted =
    run.extracted === undefined ? {} : { extracted: scrubDeep(run.extracted, secrets) };
  if (run.ok) return { ...run, output: scrubDeep(run.output, secrets), responses, ...extracted };
  return {
    ...run,
    error: scrubDeep(run.error, secrets),
    ...(run.output === undefined ? {} : { output: scrubDeep(run.output, secrets) }),
    responses,
    ...extracted,
  };
}

/** Asks the scheduler to check a session now (an HTTP-checked one; others wait for a person). */
async function checkSoon(connectionId: string): Promise<void> {
  await db
    .updateTable("siteSession")
    .set({ nextCheckAt: Date.now() })
    .where("connectionId", "=", connectionId)
    .where("nextCheckAt", "is not", null)
    .execute();
}

/** The reasons that mean the site changed under a capability that worked. */
function isDrift(run: CapabilityOutcome): boolean {
  if (run.ok) return false;
  if (run.reason === "output" || run.reason === "prelude" || run.reason === "step") return true;
  if (run.reason !== "status" || run.status === undefined) return false;
  // Sign-ins, bot walls, rate limits and outages aren't drift.
  return ![401, 403, 408, 429].includes(run.status) && run.status < 500;
}

/** The shape (types, no values) of what a failed run got back. */
export function failingShape(run: CapabilityOutcome): unknown {
  if (run.ok) return null;
  if (run.output !== undefined) return shapeOf(run.output);
  const last = run.responses.at(-1);
  if (!last) return null;
  try {
    return { status: last.status, body: shapeOf(JSON.parse(last.body)) };
  } catch {
    return { status: last.status, contentType: last.contentType, bytes: last.body.length };
  }
}

/** Notes a run on its version: when it last ran and worked, and whether it's degraded. */
export async function recordCapabilityOutcome(
  row: SiteCapabilityVersionRow,
  run: CapabilityOutcome,
): Promise<void> {
  const now = Date.now();
  if (run.ok) {
    await db
      .updateTable("siteCapabilityVersion")
      .set({
        lastRunAt: now,
        lastOkAt: now,
        ...(row.health === "degraded"
          ? { health: "ok" as const, healthError: null, healthShape: null, healthAt: now }
          : {}),
      })
      .where("id", "=", row.id)
      .execute();
    return;
  }
  // Only something that worked before can drift; a draft that fails is just wrong.
  const worked = row.lastOkAt !== null || row.testedAt !== null;
  if (worked && isDrift(run)) {
    const shape = failingShape(run);
    await db
      .updateTable("siteCapabilityVersion")
      .set({
        lastRunAt: now,
        health: "degraded",
        healthError: run.error.slice(0, 1_000),
        healthShape: shape === null ? null : JSON.stringify(shape),
        healthAt: now,
      })
      .where("id", "=", row.id)
      .execute();
    return;
  }
  await db
    .updateTable("siteCapabilityVersion")
    .set({ lastRunAt: now })
    .where("id", "=", row.id)
    .execute();
}

const stillOpen = (e: unknown) =>
  !(e instanceof BridgeError && (e.code === "closed" || e.code === "no_session"));

/** Runs a `browser` capability in the bridge, with the session restored. */
async function runBrowserCapability(
  bridge: BridgeConnection,
  domains: string[],
  def: CapabilityDefinition,
  rawInput: unknown,
  usable: UsableSession | null,
  log?: (message: string) => void,
): Promise<CapabilityOutcome> {
  const ex = def.execution;
  const base = { responses: [], cookies: null as StorageCookie[] | null };
  if (ex.kind !== "browser") {
    return {
      ok: false,
      error: "Not a browser capability",
      reason: "refused",
      retryable: false,
      ...base,
    };
  }
  const input = withInputDefaults(def.input, rawInput);
  const inputIssues = schemaIssues(def.input, input);
  if (inputIssues.length) {
    return {
      ok: false,
      error: `The input doesn't fit: ${inputIssues.map((i) => `${i.path || "input"} ${i.message}`).join("; ")}`,
      reason: "input",
      retryable: false,
      ...base,
    };
  }
  const render = (text: string, encode = false) => {
    const r = renderTemplate(text, { input }, { encode });
    if (r.missing.length) throw new Error(`The input has no value for ${r.missing.join(", ")}`);
    return r.text;
  };
  const state = usable?.state ?? null;
  const session = `cap-${newId()}`;
  const extracted: Record<string, unknown> = {};
  let step = "Opening the page";
  try {
    await bridge.command({
      op: "open",
      session,
      domains,
      storageState: state?.storageState ?? null,
      userAgent: state?.userAgent ?? null,
    });
    const nav = await bridge.command({ op: "navigate", session, url: render(ex.url, true) });
    log?.(`Opened ${nav.url}`);
    for (const [i, s] of ex.steps.entries()) {
      step = `Step ${i + 1}: ${describeBrowserStep(s)}`;
      try {
        await runBrowserStep(bridge, session, s, render, extracted);
        log?.(step);
      } catch (e) {
        if (!stillOpen(e)) throw e;
        if (s.op === "click" && s.optional) {
          log?.(`${step}: not there, skipped`);
          continue;
        }
        throw Object.assign(new Error(`${step} didn't work: ${errorText(e)}`), { step: true });
      }
    }
    const page = await bridge.command({ op: "snapshot", session });
    const host = new URL(page.url).hostname;
    if (!hostInDomains(host, domains)) {
      return {
        ok: false,
        error: `The workflow ended on ${host}, off the site: the session may have expired`,
        reason: "session",
        retryable: false,
        ...base,
        extracted,
      };
    }
    // Nothing read, and a sign-in form on the page: the session expired.
    const empty = Object.values(extracted).every((v) => Array.isArray(v) && v.length === 0);
    if (empty && detectLoginForm(page)?.kind === "password") {
      return {
        ok: false,
        error: "The site shows its sign-in page: the session expired; sign in again",
        reason: "session",
        retryable: false,
        ...base,
        extracted,
      };
    }
    let output: unknown;
    try {
      output = await evaluateMapping(ex.output, { extracted, input, url: page.url });
    } catch (e) {
      return {
        ok: false,
        error: `The output mapping failed: ${errorText(e)}`,
        reason: "output",
        retryable: false,
        ...base,
        extracted,
        output: extracted,
      };
    }
    const outIssues = schemaIssues(def.output, output);
    if (outIssues.length) {
      return {
        ok: false,
        error: `The output doesn't match its schema: ${outIssues
          .slice(0, 5)
          .map((x) => `${x.path || "output"} ${x.message}`)
          .join("; ")}`,
        reason: "output",
        retryable: false,
        ...base,
        extracted,
        output,
      };
    }
    let cookies: StorageCookie[] | null = null;
    if (state) {
      const captured = await bridge.command({ op: "storageState", session }).catch(() => null);
      if (
        captured &&
        JSON.stringify(captured.state.cookies) !== JSON.stringify(state.storageState.cookies)
      ) {
        cookies = captured.state.cookies;
      }
    }
    return { ok: true, output, status: null, responses: [], cookies, extracted };
  } catch (e) {
    const stepFailure = (e as { step?: boolean }).step === true;
    return {
      ok: false,
      error: stepFailure ? errorText(e) : `${step}: ${errorText(e)}`,
      reason: stepFailure ? "step" : stillOpen(e) ? "network" : "refused",
      retryable: !stepFailure && stillOpen(e),
      ...base,
      extracted,
    };
  } finally {
    await bridge.command({ op: "close", session }).catch(() => {});
  }
}

async function runBrowserStep(
  bridge: BridgeConnection,
  session: string,
  s: BrowserStep,
  render: (text: string, encode?: boolean) => string,
  extracted: Record<string, unknown>,
): Promise<void> {
  switch (s.op) {
    case "goto":
      await bridge.command({ op: "navigate", session, url: render(s.url, true) });
      return;
    case "click":
      await bridge.command({
        op: "click",
        session,
        target: s.target,
        timeoutMs: s.optional ? 3_000 : undefined,
      });
      return;
    case "fill":
      await bridge.command({ op: "fill", session, target: s.target, value: render(s.value) });
      return;
    case "select":
      await bridge.command({ op: "select", session, target: s.target, value: render(s.value) });
      return;
    case "press":
      await bridge.command({ op: "press", session, key: s.key, target: s.target });
      return;
    case "waitFor":
      await bridge.command({
        op: "waitFor",
        session,
        target: s.target,
        urlIncludes: s.urlIncludes,
        timeoutMs: s.timeoutMs ?? 15_000,
      });
      return;
    case "extract": {
      const res = await bridge.command({
        op: "extract",
        session,
        container: s.container,
        fields: s.fields,
        limit: s.limit,
      });
      extracted[s.name] = res.items;
      return;
    }
  }
}

/** A failed run as an API error (`CAPABILITY_FAILED` with its reason). */
export function capabilityError(
  label: string,
  run: Extract<CapabilityOutcome, { ok: false }>,
): ApiError {
  if (run.reason === "session") {
    return new ApiError(409, "SIGN_IN_REQUIRED", `${label}: ${run.error}`);
  }
  const status: ContentfulStatusCode =
    run.reason === "network" || run.reason === "status" ? 502 : 422;
  return new ApiError(status, "CAPABILITY_FAILED", `${label}: ${run.error}`, {
    reason: run.reason,
    retryable: run.retryable,
    ...(run.status !== undefined ? { status: run.status } : {}),
  });
}

/**
 * Runs a site's active capability by key as one of its logins, and returns its output. What the
 * public API and the web app's "run" use.
 */
export async function runActiveCapability(
  ownerId: string,
  siteIdOrSlug: string,
  key: string,
  input: { connection?: string | null; input?: Record<string, unknown> },
  signal?: AbortSignal,
  limits: { maxEffect?: CapabilityEffect } = {},
): Promise<CapabilityRunResult> {
  const site = await resolveSite(ownerId, siteIdOrSlug);
  const found = (await activeCapabilities(site)).find((c) => c.def.key === key);
  if (!found) {
    throw new ApiError(
      404,
      "NOT_FOUND",
      `${site.name} has no active capability "${key}"; test and activate one`,
    );
  }
  // A scoped token (an app's pairing) runs capabilities only up to its grant's ceiling, judged
  // by the stronger of what the definition declares and what its requests or steps imply (a
  // POST saved as `read` still writes).
  const effect = atLeastEffect(found.def.effect, effectFloor(found.def));
  if (limits.maxEffect && !effectAllowed(effect, limits.maxEffect)) {
    throw new ApiError(
      403,
      "NOT_ALLOWED",
      `${found.def.name} is a ${effect} capability, and this app may only run ${limits.maxEffect} ones`,
    );
  }
  const connection = await loginFor(ownerId, site, input.connection);
  const started = Date.now();
  const run = await executeCapability(site, found.def, input.input ?? {}, { connection, signal });
  await recordCapabilityOutcome(found.row, run);
  if (!run.ok) throw capabilityError(`${site.name} · ${found.def.name}`, run);
  return {
    output: run.output,
    status: run.status,
    version: found.row.version,
    durationMs: Date.now() - started,
  };
}

// ---------------------------------------------------------------------------
// Testing
// ---------------------------------------------------------------------------

/**
 * A fixture from a successful run: responses redacted, session values (before and after the
 * run) scrubbed. `executeCapability` scrubbed the run already; this is the second line.
 */
function fixtureFrom(
  def: CapabilityDefinition,
  input: unknown,
  run: Extract<CapabilityOutcome, { ok: true }>,
  session: Session | null,
): CapabilityFixture {
  const secrets = sessionSecrets(session, run.cookies);
  const scrub = (s: string) => (secrets.length ? scrubSecrets(s, secrets) : s);
  return {
    input: withInputDefaults(def.input, input),
    ...(def.execution.kind === "http"
      ? {
          responses: run.responses.map((r) => ({
            ...r,
            headers: Object.fromEntries(
              Object.entries(r.headers ?? {})
                .filter(([k]) => !isSensitiveHeader(k))
                .map(([k, v]) => [k, scrub(v)]),
            ),
            body: scrub(maskBody(r.body, r.contentType) ?? ""),
          })),
        }
      : { extracted: scrubDeep(run.extracted ?? {}, secrets) }),
    output: scrubDeep(run.output, secrets),
    recordedAt: new Date().toISOString(),
  };
}

const preview = (v: unknown) => {
  const text = JSON.stringify(v ?? null);
  return text.length > 20_000 ? { truncated: true, shape: shapeOf(v) } : v;
};

/**
 * Tests a version live as a login and records it as a `test` run. A run that works and fits its
 * schema makes the version tested, keeps a fixture of it (if it still replays: redaction can
 * change what a mapping reads), and activates it when the key has no active version yet.
 * Writes run only with `confirm`: they change real data.
 */
export async function testCapabilityVersion(
  ownerId: string,
  siteIdOrSlug: string,
  versionId: string,
  input: { connection?: string | null; input?: Record<string, unknown>; confirm?: boolean },
  signal?: AbortSignal,
): Promise<SiteRun> {
  const site = await resolveSite(ownerId, siteIdOrSlug);
  const row = await capabilityVersionRow(site.id, versionId);
  const domains = siteDomains(site);
  const raw = JSON.parse(row.definition) as unknown;
  const parsed = parseCapability(raw);
  const issues = capabilityIssues(raw, domains);
  if (!parsed.ok || issues.length) {
    throw badRequest(
      `Fix the capability first: ${(parsed.ok ? issues : parsed.issues)[0]!.message}`,
    );
  }
  const def = parsed.definition;
  if (def.effect !== "read" && !input.confirm) {
    throw badRequest(
      `"${def.name}" is a ${def.effect} capability: a test changes real data on ${site.name}. Confirm to run it.`,
    );
  }
  const connection = await loginFor(ownerId, site, input.connection);
  // Fail before recording a run when the login can't be used.
  const usable = connection ? await sessionFor(connection) : null;
  if (def.execution.kind === "browser") bridges.require(ownerId);
  const values = input.input ?? {};
  const log: SiteRunLogEntry[] = [];
  const note = (message: string, level: SiteRunLogEntry["level"] = "info") =>
    log.push({ at: new Date().toISOString(), level, message: message.slice(0, 1_000) });
  const runId = newId();
  const started = Date.now();
  await db
    .insertInto("siteRun")
    .values({
      id: runId,
      siteId: site.id,
      ownerId,
      connectionId: connection?.id ?? null,
      signInVersionId: null,
      capabilityVersionId: row.id,
      kind: "test",
      mode: null,
      status: "running",
      waitingFor: null,
      control: null,
      log: "[]",
      observations: JSON.stringify({ key: def.key, version: row.version, input: values }),
      screenshot: null,
      url: null,
      error: null,
      createdAt: started,
      startedAt: started,
      finishedAt: null,
    })
    .execute();
  note(
    `Testing ${def.key} v${row.version}${def.effect === "read" ? "" : ` (${def.effect}, confirmed)`}`,
  );
  let run: CapabilityOutcome;
  try {
    run = await executeCapability(site, def, values, {
      connection,
      signal,
      log: (m) => note(m),
    });
  } catch (error) {
    note(errorText(error), "error");
    await db
      .updateTable("siteRun")
      .set({
        status: "failed",
        error: errorText(error),
        log: JSON.stringify(log),
        finishedAt: Date.now(),
      })
      .where("id", "=", runId)
      .execute();
    return getRun(ownerId, runId);
  }
  if (row.status === "active") await recordCapabilityOutcome(row, run);
  const observations: Record<string, unknown> = {
    key: def.key,
    version: row.version,
    input: values,
    statuses: run.responses.map((r) => `${r.method} ${r.url} → ${r.status}`),
    ...(run.ok
      ? { output: preview(run.output) }
      : { reason: run.reason, shape: failingShape(run) }),
  };
  if (!run.ok) {
    note(run.error, "error");
    await db
      .updateTable("siteRun")
      .set({
        status: "failed",
        error: run.error,
        log: JSON.stringify(log),
        observations: JSON.stringify(observations),
        finishedAt: Date.now(),
      })
      .where("id", "=", runId)
      .execute();
    return getRun(ownerId, runId);
  }
  let fixture = fixtureFrom(def, values, run, usable?.session ?? null);
  let replay = await replayFixture(def, fixture, { domains });
  if (
    !replay.ok &&
    replay.output !== undefined &&
    schemaIssues(def.output, replay.output).length === 0
  ) {
    // Redaction masked values the output carries (a field named like a secret, `author`):
    // keep what the redacted responses map to, so the fixture replays offline.
    fixture = {
      ...fixture,
      output: scrubDeep(replay.output, sessionSecrets(usable?.session ?? null, run.cookies)),
    };
    replay = await replayFixture(def, fixture, { domains });
  }
  const fixtures = replay.ok
    ? [fixture, ...(def.fixtures ?? [])].slice(0, 3)
    : (def.fixtures ?? []);
  note(
    replay.ok
      ? "It worked and fits its schema; the redacted response is kept as a fixture"
      : `It worked, but the redacted response doesn't replay (${replay.error}); no fixture kept`,
    replay.ok ? "info" : "warn",
  );
  const now = Date.now();
  await db
    .updateTable("siteCapabilityVersion")
    .set({
      definition: JSON.stringify({ ...def, fixtures }),
      testedAt: now,
      testRunId: runId,
      lastRunAt: now,
      lastOkAt: now,
      health: "ok",
      healthError: null,
      healthShape: null,
      updatedAt: now,
      ...(row.status === "draft" || row.status === "retired" ? { status: "tested" as const } : {}),
    })
    .where("id", "=", row.id)
    .execute();
  const active = await db
    .selectFrom("siteCapabilityVersion")
    .select("id")
    .where("siteId", "=", site.id)
    .where("key", "=", row.key)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (!active) {
    await activateCapabilityVersion(ownerId, site.id, row.id);
    note(`v${row.version} is now the active version of ${def.key}`);
  }
  await db
    .updateTable("siteRun")
    .set({
      status: "succeeded",
      log: JSON.stringify(log),
      observations: JSON.stringify(observations),
      finishedAt: Date.now(),
    })
    .where("id", "=", runId)
    .execute();
  return getRun(ownerId, runId);
}

/** "Copy as curl" for a version: session cookies and prelude values as shell variables. */
export async function capabilityCurl(
  ownerId: string,
  siteIdOrSlug: string,
  versionId: string,
  input: Record<string, unknown>,
): Promise<CapabilityCurl> {
  const site = await resolveSite(ownerId, siteIdOrSlug);
  const row = await capabilityVersionRow(site.id, versionId);
  const parsed = parseCapability(JSON.parse(row.definition) as unknown);
  if (!parsed.ok) return { curl: null, error: parsed.issues[0]!.message };
  const built = await buildCapabilityRequest(parsed.definition, input, {
    domains: siteDomains(site),
    cookies: [],
    headers: {},
  });
  return built.ok
    ? { curl: toCurl(built.request), error: null }
    : { curl: null, error: built.error };
}

/** Replays each recorded fixture of a version offline. */
export async function replayFixtures(
  ownerId: string,
  siteIdOrSlug: string,
  versionId: string,
): Promise<FixtureReplay[]> {
  const site = await resolveSite(ownerId, siteIdOrSlug);
  const row = await capabilityVersionRow(site.id, versionId);
  const parsed = parseCapability(JSON.parse(row.definition) as unknown);
  if (!parsed.ok) throw badRequest(`The definition is invalid: ${parsed.issues[0]!.message}`);
  if (!parsed.definition.fixtures?.length) throw notFound("Fixture");
  const domains = siteDomains(site);
  return Promise.all(
    parsed.definition.fixtures.map(async (fixture, index) => {
      const result = await replayFixture(parsed.definition, fixture, { domains });
      return { index, ok: result.ok, error: result.ok ? null : result.error };
    }),
  );
}
