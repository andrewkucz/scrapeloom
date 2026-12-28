/**
 * Site runs, driven through the owner's bridge: inspecting a site's way in, signing logins in,
 * and recording a task to draft capabilities. (Capability tests run in `capabilities.ts`: they
 * finish within the request.)
 *
 * Runs are rows in `siteRun`; the runner works through them in this process and writes its
 * progress (log, screenshots, what it's waiting for) as it goes, and the web app polls. They
 * don't go through the job queue: they hold a browser window on the owner's computer and may
 * wait minutes for the person.
 *
 * - **Inspect** opens the start page, follows the sign-in link, detects the form and saves
 *   drafts: one from detection, one from the AI proposer when it's available.
 * - **Sign in** opens the sign-in page (with the login's previous browser state, so a
 *   remembered device needs fewer second factors), runs the steps, and hands over to the
 *   person whenever automation is stuck: a CAPTCHA, a code, a step that didn't work.
 *   Credentials go to the bridge only through `fillSecret`, which refuses pages off the
 *   credential domains; they are never logged or stored anywhere else. Then the session is
 *   captured, checked with the definition's check, and sealed.
 * - **Record** opens the site (signed in, when a login is given) and records while the person
 *   does a task once; candidates are detected in the redacted capture and drafted.
 *
 * Nothing here rewrites an active definition: drafts only become active once a sign-in (or a
 * test) worked with them.
 */
import {
  BridgeError,
  type Capture,
  checkSession,
  type CheckOutcome,
  checkSignInDomains,
  credentialDomainsOf,
  type CredentialField,
  describeStep,
  detectCandidates,
  detectChallenge,
  detectLoginForm,
  draftSignIn as detectedSignIn,
  findLoginEntry,
  hostInDomains,
  manualSignIn,
  outlineSnapshot,
  type PageSnapshot,
  parseSignIn,
  redactCapture,
  type Session,
  SessionError,
  sessionFromState,
  type SessionState,
  type SignInDefinition,
  type SignInStep,
  storageStateSchema,
  stripUrl,
  totp,
  urlInDomains,
} from "@scrapeloom/sites";
import { badRequest, conflict } from "../api-error.ts";
import { emitRunChange } from "../connect/events.ts";
import { type BridgeConnection, bridges } from "../bridge/registry.ts";
import { guardedFetch } from "../connections/fetch.ts";
import {
  type LoginCredential,
  openLoginCredential,
  ownedConnection,
} from "../connections/store.ts";
import { db } from "../db/database.ts";
import type { SiteRow, SiteRunRow } from "../db/schema.ts";
import { newId } from "../ids.ts";
import { browserSessionCheck } from "./checks.ts";
import { credentialSecrets } from "./scrub.ts";
import {
  aiUnavailable,
  draftFromRecording,
  draftSignIn,
  type PageObservation,
} from "./proposer.ts";
import { loadSession, persistCookies, saveSession, siteDomains } from "./sessions.ts";
import {
  ACTIVE_RUN_STATUSES,
  ensureRunRoom,
  getRun,
  markSignInTested,
  resolveSite,
  saveCapabilityVersion,
  saveSignInVersion,
  signInForRun,
} from "./store.ts";
import type { RecordedCandidate, SiteRun, SiteRunLogEntry } from "./types.ts";

/** Timings; tests shorten them. */
export const runnerOptions = {
  /** How often a waiting run looks for success and the web app's signals. */
  pollMs: 2_000,
  /** How long a sign-in waits for the person. */
  signInWaitMs: 10 * 60_000,
  /** How long a recording waits for the person to finish the task. */
  recordWaitMs: 20 * 60_000,
  /** After the steps, how long to wait for success before asking the person. */
  settleMs: 15_000,
  /** Scales the short pauses that let pages settle (0 in tests). */
  pauseScale: 1,
};

class Cancelled extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const gone = (e: unknown) =>
  e instanceof BridgeError && (e.code === "closed" || e.code === "no_session");

/** Writes a run's progress as it happens, so the web app can follow along. */
class RunRecorder {
  readonly row: SiteRunRow;
  readonly log: SiteRunLogEntry[];
  readonly observations: Record<string, unknown>;

  constructor(row: SiteRunRow) {
    this.row = row;
    this.log = JSON.parse(row.log) as SiteRunLogEntry[];
    this.observations = JSON.parse(row.observations) as Record<string, unknown>;
  }

  async patch(fields: Partial<Omit<SiteRunRow, "id" | "log" | "observations">>) {
    await db.updateTable("siteRun").set(fields).where("id", "=", this.row.id).execute();
    // A connect session repairing this login follows its status (`connect/store.ts`).
    if ("status" in fields || "waitingFor" in fields) emitRunChange(this.row.id);
  }

  async note(message: string, level: SiteRunLogEntry["level"] = "info") {
    this.log.push({ at: new Date().toISOString(), level, message: message.slice(0, 1_000) });
    await db
      .updateTable("siteRun")
      .set({ log: JSON.stringify(this.log.slice(-300)) })
      .where("id", "=", this.row.id)
      .execute();
  }

  async observe(key: string, value: unknown) {
    this.observations[key] = value;
    await db
      .updateTable("siteRun")
      .set({ observations: JSON.stringify(this.observations) })
      .where("id", "=", this.row.id)
      .execute();
  }

  async screenshot(bridge: BridgeConnection, session: string) {
    try {
      const shot = await bridge.command({ op: "screenshot", session });
      await this.patch({ screenshot: shot.image, url: stripUrl(shot.url) });
    } catch {
      // A screenshot is a nicety; the run goes on without it.
    }
  }

  /** Forgets a `confirm` once it's been acted on (a `cancel` stays until the run ends). */
  async clearConfirm() {
    await db
      .updateTable("siteRun")
      .set({ control: null })
      .where("id", "=", this.row.id)
      .where("control", "=", "confirm")
      .execute();
  }

  /** The web app's latest signal (`confirm` / `cancel`), if any. */
  async control(): Promise<"confirm" | "cancel" | null> {
    const row = await db
      .selectFrom("siteRun")
      .select("control")
      .where("id", "=", this.row.id)
      .executeTakeFirst();
    return row?.control ?? null;
  }

  async finish(status: "succeeded" | "failed" | "cancelled", error: string | null = null) {
    if (error) await this.note(error, status === "failed" ? "error" : "warn");
    await this.patch({
      status,
      error,
      waitingFor: null,
      control: null,
      finishedAt: Date.now(),
    });
  }
}

/** Runs the runs started in this process. */
export class SiteRunner {
  readonly #running = new Map<string, Promise<void>>();

  /** Starts a queued run (without waiting for it). */
  start(runId: string): void {
    if (this.#running.has(runId)) return;
    const done = runSiteRun(runId)
      .catch((error: unknown) => console.error(`[sites] Run ${runId} failed:`, error))
      .finally(() => this.#running.delete(runId));
    this.#running.set(runId, done);
  }

  /** Resolves when every run started here has finished (tests). */
  async idle(): Promise<void> {
    while (this.#running.size) await Promise.all(this.#running.values());
  }

  get active(): number {
    return this.#running.size;
  }
}

const store = globalThis as { __scrapeWeaverSiteRunner?: SiteRunner };
/** The process's runner. On `globalThis`, so runs keep one home across dev reloads. */
export const runner: SiteRunner = (store.__scrapeWeaverSiteRunner ??= new SiteRunner());

export interface StartRunInput {
  kind: "inspect" | "sign-in" | "record";
  connection?: string | null;
  /** Sign-ins: test this version instead of the active one. */
  versionId?: string | null;
  mode?: "auto" | "manual";
  useAi?: boolean;
  /** Recordings: the page to start on (default: the start URL). */
  url?: string | null;
}

/** Checks a run can start, stores it as queued, and starts it. */
export async function startSiteRun(
  ownerId: string,
  siteIdOrSlug: string,
  input: StartRunInput,
): Promise<SiteRun> {
  const site = await resolveSite(ownerId, siteIdOrSlug);
  const domains = siteDomains(site);
  // Fail now rather than in the run when there's no browser to drive.
  bridges.require(ownerId);
  await ensureRunRoom(ownerId);
  let connectionId: string | null = null;
  let signInVersionId: string | null = null;
  if (input.connection) {
    const connection = await ownedConnection(ownerId, input.connection);
    if (connection.kind !== "site" || connection.siteId !== site.id) {
      throw badRequest(`"${connection.label}" isn't a login for ${site.name}`);
    }
    connectionId = connection.id;
  }
  if (input.kind === "sign-in") {
    if (!connectionId) throw badRequest("Pick the login to sign in");
    // One sign-in per login at a time; one being cancelled doesn't count (it's on its way out).
    const busy = await db
      .selectFrom("siteRun")
      .select("id")
      .where("connectionId", "=", connectionId)
      .where("kind", "=", "sign-in")
      .where("status", "in", [...ACTIVE_RUN_STATUSES])
      .where((eb) => eb.or([eb("control", "is", null), eb("control", "!=", "cancel")]))
      .executeTakeFirst();
    if (busy) throw conflict("This login is already signing in");
    let def = await signInForRun(site.id, input.versionId);
    // By hand needs no steps: without a definition, sign in with the generic manual one.
    if (!def && !input.versionId && input.mode === "manual") {
      def = await manualSignInVersion(ownerId, site);
    }
    if (!def) {
      throw badRequest(
        `${site.name} has no sign-in definition yet: sign in by hand, or inspect it (or save one) and test it`,
      );
    }
    const issues = checkSignInDomains(def.definition, domains);
    if (issues.length) throw badRequest(`Fix the definition first: ${issues[0]!.message}`);
    signInVersionId = def.id;
  }
  if (input.kind === "record") {
    if (input.url && !urlInDomains(input.url, domains)) {
      throw badRequest("Start the recording on a page of the site");
    }
    if (connectionId) {
      const loaded = await loadSession(connectionId);
      if (!loaded || loaded.row.status !== "authenticated") {
        throw badRequest("Sign this login in first: the recording starts signed in");
      }
    }
  }
  const id = newId();
  await db
    .insertInto("siteRun")
    .values({
      id,
      siteId: site.id,
      ownerId,
      connectionId,
      signInVersionId,
      capabilityVersionId: null,
      kind: input.kind,
      mode: input.kind === "sign-in" ? (input.mode ?? "auto") : null,
      status: "queued",
      waitingFor: null,
      control: null,
      log: "[]",
      observations: JSON.stringify(
        input.kind === "inspect"
          ? { useAi: input.useAi !== false }
          : input.kind === "record"
            ? { useAi: input.useAi !== false, url: input.url ?? null }
            : {},
      ),
      screenshot: null,
      url: null,
      error: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
    })
    .execute();
  runner.start(id);
  return getRun(ownerId, id);
}

/**
 * The draft a sign-in by hand uses when the site has no definition: `manualSignIn` (the person
 * signs in in the bridge window; success is leaving the sign-in page, or a sign-out link). An
 * identical draft is reused, so trying again doesn't pile up versions. Once a sign-in with it
 * works it's tested, and active when nothing else is.
 */
async function manualSignInVersion(ownerId: string, site: SiteRow) {
  const parsed = parseSignIn(manualSignIn({ startUrl: site.startUrl }));
  if (!parsed.ok) return null;
  const text = JSON.stringify(parsed.definition);
  const same = await db
    .selectFrom("siteSignInVersion")
    .select("id")
    .where("siteId", "=", site.id)
    .where("status", "!=", "retired")
    .where("definition", "=", text)
    .orderBy("version", "desc")
    .executeTakeFirst();
  const id =
    same?.id ??
    (
      await saveSignInVersion(ownerId, site.id, {
        definition: parsed.definition,
        source: "manual",
        note: "Signed in by hand",
      })
    ).id;
  return signInForRun(site.id, id);
}

/** Runs a queued run to the end. Only queued runs start, so calling it twice is harmless. */
export async function runSiteRun(runId: string): Promise<void> {
  const row = await db.selectFrom("siteRun").selectAll().where("id", "=", runId).executeTakeFirst();
  if (!row || row.status !== "queued") return;
  const claimed = await db
    .updateTable("siteRun")
    .set({ status: "running", startedAt: Date.now() })
    .where("id", "=", runId)
    .where("status", "=", "queued")
    .executeTakeFirst();
  if (Number(claimed.numUpdatedRows) !== 1) return;
  const rec = new RunRecorder(row);
  const session = `run-${runId}`;
  let bridge: BridgeConnection | null = null;
  try {
    const site = await db
      .selectFrom("site")
      .selectAll()
      .where("id", "=", row.siteId)
      .executeTakeFirstOrThrow();
    bridge = bridges.require(row.ownerId);
    if (row.kind === "inspect") await inspect(rec, bridge, session, site);
    else if (row.kind === "record") await recordTask(rec, bridge, session, site);
    else await signIn(rec, bridge, session, site);
  } catch (e) {
    if (e instanceof Cancelled) await rec.finish("cancelled", "Cancelled");
    else if (gone(e)) await rec.finish("failed", `The browser went away: ${errorText(e)}`);
    else await rec.finish("failed", errorText(e));
  } finally {
    if (bridge?.isOpen) await bridge.command({ op: "close", session }).catch(() => {});
  }
}

const AUTH_PATH = /log-?in|sign-?in|sign_in|session|auth|token|oauth|account|password|2fa|mfa/i;

/** Sign-in related requests the page made, without values (query strings stripped). */
async function authRequests(bridge: BridgeConnection, session: string) {
  try {
    const { entries } = await bridge.command({ op: "network", session });
    return entries
      .filter(
        (e) =>
          e.resourceType === "document" || e.resourceType === "fetch" || e.resourceType === "xhr",
      )
      .filter((e) => {
        try {
          return AUTH_PATH.test(new URL(e.url).pathname) || e.method !== "GET";
        } catch {
          return false;
        }
      })
      .slice(-30)
      .map((e) => ({
        method: e.method,
        url: stripUrl(e.url),
        status: e.status,
        type: e.resourceType,
      }));
  } catch {
    return [];
  }
}

const pageObservation = (role: string, s: PageSnapshot): PageObservation => ({
  role,
  url: stripUrl(s.url),
  title: s.title,
  outline: outlineSnapshot(s),
  challenge: detectChallenge(s)?.detail ?? null,
});

async function settle(bridge: BridgeConnection, session: string, ms = 1_500) {
  await sleep(ms * runnerOptions.pauseScale);
  return bridge.command({ op: "snapshot", session });
}

// ---------------------------------------------------------------------------
// Inspect
// ---------------------------------------------------------------------------

async function inspect(rec: RunRecorder, bridge: BridgeConnection, session: string, site: SiteRow) {
  const { startUrl } = site;
  const domains = siteDomains(site);
  await bridge.command({ op: "open", session, domains });
  await rec.note(`Opening ${stripUrl(startUrl)}`);
  await bridge.command({ op: "navigate", session, url: startUrl });
  const start = await settle(bridge, session, 800);
  await rec.screenshot(bridge, session);
  const pages = [pageObservation("start", start)];

  let formPage = start;
  let form = detectLoginForm(start);
  let entry: { page: PageSnapshot; selector: string } | null = null;
  if (form) {
    await rec.note("The start page has a sign-in form");
  } else {
    const found = findLoginEntry(start);
    if (found) {
      await rec.note(`Found "${found.text}"; following it`);
      try {
        await bridge.command({ op: "click", session, target: { css: found.selector } });
        formPage = await settle(bridge, session);
        form = detectLoginForm(formPage);
        if (!form) {
          formPage = await settle(bridge, session, 3_000);
          form = detectLoginForm(formPage);
        }
        entry = { page: start, selector: found.selector };
        pages.push(pageObservation("login", formPage));
        await rec.screenshot(bridge, session);
      } catch (e) {
        if (gone(e)) throw e;
        await rec.note(`Couldn't follow it: ${errorText(e)}`, "warn");
      }
    } else {
      await rec.note("No sign-in link or form on the start page", "warn");
    }
  }
  const challenge = detectChallenge(formPage);
  if (challenge) await rec.note(`${challenge.detail}: sign-ins will need you`, "warn");
  await rec.observe("pages", pages);
  await rec.observe("detection", {
    form: form?.kind ?? null,
    entry: entry ? entry.selector : null,
    challenge: challenge?.detail ?? null,
  });
  const requests = await authRequests(bridge, session);
  await rec.observe("authRequests", requests);

  const created: { version: number; source: string }[] = [];
  const save = async (definition: SignInDefinition, note: string) => {
    try {
      const v = await saveSignInVersion(site.ownerId, site.id, {
        definition,
        source: "detected",
        note,
      });
      created.push({ version: v.version, source: "detected" });
      await rec.note(`Saved draft v${v.version} (detected): ${note}`);
    } catch (e) {
      await rec.note(`The detected draft was refused: ${errorText(e)}`, "warn");
    }
  };
  if (form) {
    await save(
      detectedSignIn({ startUrl, siteDomains: domains, formPage, form, entry }),
      form.kind === "password" ? "Username and password form" : "Username first, then password",
    );
  } else {
    const url = new URL(formPage.url);
    await save(
      manualSignIn({
        startUrl,
        loginUrl: formPage !== start && !url.search ? `${url.origin}${url.pathname}` : null,
      }),
      "No form found: sign in by hand",
    );
  }

  if (rec.observations.useAi !== false) {
    const why = await aiUnavailable(site.ownerId);
    if (why) {
      await rec.note(why, "warn");
    } else {
      await rec.note("Asking the AI proposer for a draft");
      try {
        const v = await draftSignIn(
          site.ownerId,
          site,
          { pages, authRequests: requests },
          "AI proposal",
        );
        created.push({ version: v.version, source: "ai" });
        await rec.note(`Saved draft v${v.version} (ai): ${v.note ?? "AI proposal"}`);
      } catch (e) {
        await rec.note(`The AI draft failed: ${errorText(e)}`, "warn");
      }
    }
  }
  await rec.observe("versions", created);
  await rec.finish("succeeded");
}

// ---------------------------------------------------------------------------
// Record a task
// ---------------------------------------------------------------------------

const MAX_STORED_BODY = 20_000;

/** What a recording keeps: bodies cut short, at most the last 150 exchanges. */
function storedCapture(capture: Capture): Capture {
  const cut = (b: string | null) =>
    b && b.length > MAX_STORED_BODY ? b.slice(0, MAX_STORED_BODY) : b;
  return {
    actions: capture.actions.slice(-200),
    exchanges: capture.exchanges.slice(-150).map((e) => ({
      ...e,
      requestBody: cut(e.requestBody),
      responseBody: cut(e.responseBody),
      truncated: e.truncated || (e.responseBody?.length ?? 0) > MAX_STORED_BODY,
    })),
  };
}

async function waitForPerson(
  rec: RunRecorder,
  bridge: BridgeConnection,
  session: string,
  waitingFor: string,
  waitMs: number,
  done?: () => Promise<boolean>,
): Promise<void> {
  // A cancel asked for before the wait still stands; only an old confirm is cleared.
  await rec.patch({ status: "waiting", waitingFor });
  await rec.clearConfirm();
  await rec.note(`Waiting for you: ${waitingFor}`);
  await bridge.command({ op: "focus", session }).catch(() => {});
  await rec.screenshot(bridge, session);
  const deadline = Date.now() + waitMs;
  let polls = 0;
  for (;;) {
    const control = await rec.control();
    if (control === "cancel") throw new Cancelled();
    if (control === "confirm") {
      await rec.note(done ? "You confirmed the sign-in" : "You pressed Done");
      break;
    }
    if (done && (await done())) {
      await rec.note("Signed in");
      break;
    }
    if (Date.now() > deadline) throw new Error("Timed out waiting for you");
    if (++polls % 3 === 0) await rec.screenshot(bridge, session);
    await sleep(runnerOptions.pollMs);
  }
  await rec.patch({ status: "running", waitingFor: null });
  await rec.clearConfirm();
}

/**
 * Opens the site (signed in when a login is given), records while the person does a task once,
 * then detects candidates in the capture and saves drafts: one per candidate from detection,
 * and the AI proposer's.
 */
async function recordTask(
  rec: RunRecorder,
  bridge: BridgeConnection,
  session: string,
  site: SiteRow,
) {
  const row = rec.row;
  const domains = siteDomains(site);
  const url = (typeof rec.observations.url === "string" && rec.observations.url) || site.startUrl;
  let state: SessionState | null = null;
  if (row.connectionId) {
    const loaded = await loadSession(row.connectionId);
    if (!loaded) throw new Error("The login has no session; sign it in first");
    state = loaded.state;
  }
  await bridge.command({
    op: "open",
    session,
    domains,
    storageState: state?.storageState ?? null,
    userAgent: state?.userAgent ?? null,
  });
  await bridge.command({ op: "record", session, on: true });
  await rec.note(`Recording on ${stripUrl(url)}${row.connectionId ? " (signed in)" : ""}`);
  await bridge.command({ op: "navigate", session, url });
  await waitForPerson(
    rec,
    bridge,
    session,
    "Do the task once in the browser window, then press Done",
    runnerOptions.recordWaitMs,
  );
  await rec.screenshot(bridge, session);

  const { capture: raw } = await bridge.command({ op: "capture", session });
  const captured = await bridge.command({ op: "storageState", session }).catch(() => null);
  // The bridge redacted it already; again here by value: every cookie the session has, and
  // every stored password, TOTP secret and current code of the site's logins (the person may
  // have typed one where the capture doesn't mask it). What's stored, drafted and sent to the
  // AI all comes from this capture.
  const secretValues = [
    ...(state?.storageState.cookies ?? []).map((c) => c.value),
    ...(captured?.state.cookies ?? []).map((c) => c.value),
    ...(await siteLoginSecrets(site)),
  ];
  const capture = storedCapture(redactCapture(raw, secretValues));
  if (row.connectionId && state && captured) {
    // The recording kept the session alive: keep what the site rotated.
    await persistCookies(row.connectionId, captured.state.cookies);
  }
  await rec.observe("capture", capture);
  await rec.note(
    `Captured ${capture.actions.length} actions and ${capture.exchanges.length} requests`,
  );

  const candidates = detectCandidates(capture, domains);
  const found: RecordedCandidate[] = [];
  for (const c of candidates) {
    try {
      const v = await saveCapabilityVersion(site.ownerId, site.id, {
        definition: c.draft,
        source: "detected",
        note: `Detected: ${c.label}`,
      });
      found.push({
        label: c.label,
        kind: c.kind,
        key: v.key,
        version: v.version,
        effect: c.effect,
        error: null,
      });
      await rec.note(`Drafted ${v.key} v${v.version} from ${c.label}`);
    } catch (e) {
      found.push({
        label: c.label,
        kind: c.kind,
        key: c.draft.key,
        version: null,
        effect: c.effect,
        error: errorText(e),
      });
      await rec.note(`${c.label} couldn't be drafted: ${errorText(e)}`, "warn");
    }
  }
  if (!candidates.length) {
    await rec.note(
      "Detection found no same-site JSON, GraphQL or form request; a browser workflow may fit (ask the AI, or write one)",
      "warn",
    );
  }
  await rec.observe("candidates", found);

  if (rec.observations.useAi !== false) {
    const why = await aiUnavailable(site.ownerId);
    if (why) {
      await rec.note(why, "warn");
    } else {
      await rec.note("Asking the AI proposer for drafts");
      try {
        const out = await draftFromRecording(site.ownerId, site, { capture, candidates });
        if (out.error) await rec.note(`The AI proposer failed: ${out.error}`, "warn");
        for (const v of out.saved)
          await rec.note(`Saved AI draft ${v.key} v${v.version}: ${v.note ?? ""}`);
        for (const r of out.refused) await rec.note(`An AI draft was refused: ${r}`, "warn");
        await rec.observe(
          "aiDrafts",
          out.saved.map((v) => ({ key: v.key, version: v.version, note: v.note })),
        );
      } catch (e) {
        await rec.note(`The AI proposer failed: ${errorText(e)}`, "warn");
      }
    }
  }
  await rec.finish("succeeded");
}

/** The stored secrets of every login the owner has for the site. */
async function siteLoginSecrets(site: SiteRow): Promise<string[]> {
  const logins = await db
    .selectFrom("connection")
    .select("id")
    .where("ownerId", "=", site.ownerId)
    .where("siteId", "=", site.id)
    .where("kind", "=", "site")
    .execute();
  const values: string[] = [];
  for (const { id } of logins) {
    const opened = await openLoginCredential(site.ownerId, id).catch(() => null);
    values.push(...(await credentialSecrets(opened?.credential ?? null)));
  }
  return values;
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

async function credentialValue(
  credential: LoginCredential,
  field: CredentialField,
): Promise<string | null> {
  if (field === "username") return credential.username || null;
  if (field === "password") return credential.password || null;
  return credential.totpSecret ? totp(credential.totpSecret) : null;
}

async function httpCheck(
  def: SignInDefinition,
  state: SessionState,
  domains: string[],
): Promise<CheckOutcome> {
  let session: Session;
  try {
    session = sessionFromState(state, def, domains);
  } catch (error) {
    if (!(error instanceof SessionError)) throw error;
    return {
      outcome: "expired",
      detail: error.message,
      url: def.check.url,
      status: null,
      cookies: state.storageState.cookies,
      cookiesChanged: false,
    };
  }
  return checkSession({ check: def.check, session, fetch: guardedFetch() });
}

async function signIn(rec: RunRecorder, bridge: BridgeConnection, session: string, site: SiteRow) {
  const row = rec.row;
  if (!row.connectionId) throw new Error("The login was deleted");
  const found = await signInForRun(site.id, row.signInVersionId);
  if (!found) throw new Error(`${site.name} has no sign-in definition`);
  const def = found.definition;
  const domains = siteDomains(site);
  const credentialDomains = credentialDomainsOf(def, domains);
  const { row: connection, credential } = await openLoginCredential(row.ownerId, row.connectionId);
  const previous = (await loadSession(connection.id))?.state ?? null;

  await bridge.command({
    op: "open",
    session,
    domains: [...new Set([...domains, ...credentialDomains])],
    storageState: previous?.storageState ?? null,
    userAgent: previous?.userAgent ?? null,
  });
  await rec.note(
    `Signing in "${connection.label}" with v${found.version}${previous ? " (from the last session)" : ""}`,
  );
  await bridge.command({ op: "navigate", session, url: def.loginUrl });
  await rec.screenshot(bridge, session);

  /**
   * Signed in: the success check holds on a page of the site itself, and the page asks for
   * nothing more (no password field, no code or CAPTCHA). A loose success check, like "not on
   * the sign-in path", would otherwise pass on a verification page.
   */
  const signedIn = async (): Promise<boolean> => {
    try {
      const res = await bridge.command({ op: "check", session, check: def.success });
      if (!res.ok || !hostInDomains(new URL(res.url).hostname, domains)) return false;
      const snap = await bridge.command({ op: "snapshot", session });
      return detectLoginForm(snap)?.kind !== "password" && !detectChallenge(snap);
    } catch (e) {
      if (gone(e)) throw e;
      return false;
    }
  };
  const checkControl = async () => {
    const control = await rec.control();
    if (control === "cancel") throw new Cancelled();
    return control;
  };

  let handOver: string | null = null;
  const manual = def.strategy === "manual" || row.mode === "manual";
  const alreadyIn = manual ? false : await signedIn();
  if (alreadyIn) {
    await rec.note("Already signed in from the last session");
  } else if (row.mode === "manual") {
    handOver = "Sign in in the browser window";
  } else {
    handOver = await runSteps(
      rec,
      bridge,
      session,
      def,
      credential,
      credentialDomains,
      checkControl,
    );
    if (!handOver && def.strategy === "manual") handOver = "Sign in in the browser window";
    if (!handOver) {
      // Give the site a moment to finish; then look for a challenge before asking for help.
      const until = Date.now() + runnerOptions.settleMs;
      let done = await signedIn();
      while (!done && Date.now() < until) {
        await checkControl();
        await sleep(Math.min(runnerOptions.pollMs, 1_000));
        done = await signedIn();
      }
      if (!done) {
        const snap = await bridge.command({ op: "snapshot", session }).catch(() => null);
        const challenge = snap ? detectChallenge(snap) : null;
        if (snap) await rec.observe("pages", [pageObservation("after steps", snap)]);
        handOver = challenge
          ? `${challenge.detail}: finish signing in in the browser window`
          : "The steps ran but the sign-in didn't finish: check the browser window";
        if (snap?.alerts.length) {
          await rec.note(`The page says: ${snap.alerts.slice(0, 3).join(" | ")}`, "warn");
        }
      }
    }
  }

  if (handOver) {
    await waitForPerson(rec, bridge, session, handOver, runnerOptions.signInWaitMs, signedIn);
  }

  // Capture the session and prove it works with the definition's check.
  const captured = await bridge.command({ op: "storageState", session, indexedDB: def.indexedDB });
  const parsed = storageStateSchema.safeParse(captured.state);
  if (!parsed.success) throw new Error("The bridge sent an unreadable browser state");
  let state: SessionState = { storageState: parsed.data, userAgent: captured.userAgent || null };
  await rec.note(
    `Captured ${state.storageState.cookies.length} cookies; checking ${stripUrl(def.check.url)} (${def.check.mode})`,
  );
  let outcome: CheckOutcome;
  if (def.check.mode === "http") {
    outcome = await httpCheck(def, state, domains);
    if (outcome.cookiesChanged) {
      state = { ...state, storageState: { ...state.storageState, cookies: outcome.cookies } };
    }
  } else {
    // Same window, already signed in: open the check page there.
    await bridge.command({ op: "close", session }).catch(() => {});
    const res = await browserSessionCheck(bridge, { session, def, state, domains });
    outcome = res;
    state = res.state;
  }
  await rec.observe("check", {
    outcome: outcome.outcome,
    detail: outcome.detail,
    url: stripUrl(outcome.url),
    status: outcome.status,
  });
  const ok = outcome.outcome === "authenticated";
  await saveSession({
    connection,
    state,
    signInVersionId: found.id,
    signIn: def,
    status: ok ? "authenticated" : "error",
    checkError: ok ? null : outcome.detail,
  });
  if (!ok) {
    await rec.observe("authRequests", await authRequests(bridge, session));
    const hint =
      outcome.outcome === "inconclusive" && def.check.mode === "http"
        ? " The site may block requests from the server: try the browser check mode."
        : " The session is kept: fix the check, then check the session again.";
    throw new Error(`Signed in, but the check failed: ${outcome.detail}.${hint}`);
  }
  await markSignInTested(row.ownerId, site.id, found.id, row.id);
  await rec.note("Signed in and checked; the session is saved");
  await rec.finish("succeeded");
}

/**
 * Runs the definition's steps. Returns why the person should take over, or null when the steps
 * all ran. Credentials go only through `fillSecret`, which the bridge refuses off the
 * credential domains.
 */
async function runSteps(
  rec: RunRecorder,
  bridge: BridgeConnection,
  session: string,
  def: SignInDefinition,
  credential: LoginCredential,
  credentialDomains: string[],
  checkControl: () => Promise<string | null>,
): Promise<string | null> {
  for (const [i, step] of def.steps.entries()) {
    if ((await checkControl()) === "confirm") return null;
    const label = `Step ${i + 1}: ${describeStep(step)}`;
    try {
      const handed = await runStep(bridge, session, def, step, credential, credentialDomains);
      if (handed) return handed;
      await rec.note(label);
    } catch (e) {
      if (e instanceof BridgeError && e.code === "domain") {
        throw new Error(
          `${label} refused: the page isn't on the credential domains (${credentialDomains.join(", ")}). ${e.message}`,
        );
      }
      if (gone(e)) throw e;
      if (step.op === "click" && step.optional) {
        await rec.note(`${label}: not there, skipped`);
        continue;
      }
      await rec.note(`${label} didn't work: ${errorText(e)}`, "warn");
      const snap = await bridge.command({ op: "snapshot", session }).catch(() => null);
      if (snap) await rec.observe("pages", [pageObservation(`stuck at step ${i + 1}`, snap)]);
      const challenge = snap ? detectChallenge(snap) : null;
      return challenge
        ? `${challenge.detail}: finish signing in in the browser window`
        : `Step ${i + 1} (${describeStep(step)}) didn't work: finish signing in in the browser window`;
    } finally {
      await rec.screenshot(bridge, session);
    }
  }
  return null;
}

async function runStep(
  bridge: BridgeConnection,
  session: string,
  def: SignInDefinition,
  step: SignInStep,
  credential: LoginCredential,
  credentialDomains: string[],
): Promise<string | null> {
  switch (step.op) {
    case "goto":
      await bridge.command({ op: "navigate", session, url: step.url });
      return null;
    case "click":
      await bridge.command({ op: "click", session, target: step.target });
      return null;
    case "fill": {
      if (step.value !== undefined) {
        await bridge.command({ op: "fill", session, target: step.target, value: step.value });
        return null;
      }
      const field = step.credential!;
      const value = await credentialValue(credential, field);
      if (!value) {
        return `The login has no ${field === "totp" ? "TOTP secret" : field}: type it in the browser window`;
      }
      await bridge.command({
        op: "fillSecret",
        session,
        target: step.target,
        value,
        domains: credentialDomains,
      });
      return null;
    }
    case "press":
      await bridge.command({ op: "press", session, key: step.key, target: step.target });
      return null;
    case "waitFor":
      await bridge.command({
        op: "waitFor",
        session,
        target: step.target,
        urlIncludes: step.urlIncludes,
        timeoutMs: step.timeoutMs ?? 15_000,
      });
      return null;
    case "handOver":
      return step.reason || `Over to you (${def.strategy})`;
  }
}
