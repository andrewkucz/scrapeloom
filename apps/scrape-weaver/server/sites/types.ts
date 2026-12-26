/**
 * What the internal sites API (`/api/sites`) returns to the web app. Timestamps are ISO 8601
 * strings, like the public API's (`@scrapeloom/client`), whose `Site`, `Capability` and
 * `Connection` these build on. Every body is wrapped in the internal envelope:
 * `{ok: true, ...fields}` or `{ok: false, error}`.
 *
 * Definitions are returned as plain objects: a `SignInDefinition` or a `CapabilityDefinition`
 * from `@scrapeloom/sites` when they parse, whatever was saved otherwise (with `issues`).
 */
import type { Capability, CapabilityEffect, Connection, Site } from "@scrapeloom/client";

export type { Capability, CapabilityEffect, Connection, Site };

export type VersionStatus = "draft" | "tested" | "active" | "retired";
/** `detected`: drafted by detection (inspect, record). `import`: given when the site was added. */
export type VersionSource = "manual" | "detected" | "ai" | "import";

/** A problem with a definition, by dotted path (`steps.2.target`). */
export interface Issue {
  path: string;
  message: string;
}

export type SiteRunKind = "inspect" | "sign-in" | "record" | "test";
export type SiteRunStatus = "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";

export interface SiteRunLogEntry {
  at: string;
  level: "info" | "warn" | "error";
  message: string;
}

/** A run as lists show it. */
export interface SiteRunSummary {
  id: string;
  siteId: string;
  /**
   * `inspect`: find the way in and draft sign-in definitions. `sign-in`: sign a login in
   * (or test a draft). `record`: the person does a task once and capabilities are drafted
   * from it. `test`: a capability version's live test.
   */
  kind: SiteRunKind;
  /** Sign-ins: `auto` runs the steps, `manual` waits for the person from the start. */
  mode: "auto" | "manual" | null;
  status: SiteRunStatus;
  /** While `waiting`: what the person is asked to do in the bridge's browser window. */
  waitingFor: string | null;
  connectionId: string | null;
  connectionLabel: string | null;
  /** The sign-in version the run used (sign-ins). */
  signInVersion: number | null;
  /** The capability version it tested (tests). */
  capability: { key: string; version: number } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/**
 * A run with everything it recorded. `observations` by kind (all optional):
 *
 * - inspect: `pages` (`{role, url, title, outline, challenge}[]`, value-free), `detection`,
 *   `authRequests` (`{method, url, status, type}[]`), `versions` (`{version, source}[]`).
 * - sign-in: `pages` (when it got stuck), `check` (`{outcome, detail, url, status}`).
 * - record: `capture` (redacted actions and requests), `candidates` (`RecordedCandidate[]`),
 *   `aiDrafts` (`{key, version, note}[]`).
 * - test: `key`, `version`, `input`, `statuses`, then `output` or `reason` and `shape`.
 */
export interface SiteRun extends SiteRunSummary {
  signInVersionId: string | null;
  capabilityVersionId: string | null;
  log: SiteRunLogEntry[];
  observations: Record<string, unknown>;
  /** The latest screenshot of the bridge's window (a JPEG data URL). */
  screenshot: string | null;
  /** The page the run was last on. */
  url: string | null;
  startedAt: string | null;
}

/** A site in the web app: the public `Site` plus what its page shows. */
export interface SiteInfo extends Site {
  /** The active sign-in version's id (to tell it apart in the list of versions). */
  activeSignInId: string | null;
  signInVersions: number;
  /** Sessions of the site's logins by status. */
  sessions: { authenticated: number; expired: number; error: number };
  /** Active capabilities that are degraded (drift). */
  degraded: number;
  /** Capability keys with only draft or tested versions (none active yet). */
  draftCapabilities: number;
  lastRun: SiteRunSummary | null;
}

/** A version of a site's sign-in definition. */
export interface SignInVersion {
  id: string;
  version: number;
  status: VersionStatus;
  source: VersionSource;
  /** The `SignInDefinition`. */
  definition: Record<string, unknown>;
  note: string | null;
  aiGenerationId: string | null;
  testedAt: string | null;
  /** The sign-in run it succeeded with. */
  testRunId: string | null;
  /** Problems with the definition (schema or domains). A version with issues can't run. */
  issues: Issue[];
  createdAt: string;
  updatedAt: string;
}

/** A version of one capability (key) of a site. */
export interface CapabilityVersion {
  id: string;
  key: string;
  version: number;
  status: VersionStatus;
  source: VersionSource;
  /** The `CapabilityDefinition`, fixtures included. */
  definition: Record<string, unknown>;
  note: string | null;
  aiGenerationId: string | null;
  testedAt: string | null;
  testRunId: string | null;
  health: "ok" | "degraded";
  /** Why it's degraded: the output stopped matching its schema, or a status that worked fails. */
  healthError: string | null;
  /** The failing response's shape (types only, no values). */
  healthShape: unknown;
  healthAt: string | null;
  lastRunAt: string | null;
  lastOkAt: string | null;
  /** Problems (schema, domains, fixtures that no longer replay). A version with issues can't run. */
  issues: Issue[];
  createdAt: string;
  updatedAt: string;
}

/** One capability key of a site, with its versions (newest first). */
export interface SiteCapability {
  key: string;
  /** From the active version, or the newest one. */
  name: string;
  description: string | null;
  effect: CapabilityEffect;
  kind: "http" | "browser";
  active: CapabilityVersion | null;
  versions: CapabilityVersion[];
}

/** A login of the site, with the sign-in run that's still going (if any). */
export interface SiteLogin extends Connection {
  activeRunId: string | null;
  /** The sign-in version its session came from. */
  signInVersion: number | null;
}

/** A candidate found in a recorded task, and the draft saved for it. */
export interface RecordedCandidate {
  label: string;
  kind: "json" | "graphql" | "form";
  key: string;
  /** The draft's version; null when it was refused (see `error`). */
  version: number | null;
  effect: CapabilityEffect;
  error: string | null;
}

/** "Copy as curl": session cookies and prelude values as shell variables. */
export interface CapabilityCurl {
  curl: string | null;
  error: string | null;
}

/** Each recorded fixture of a version, replayed offline. */
export interface FixtureReplay {
  index: number;
  ok: boolean;
  error: string | null;
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

export interface SiteCreateBody {
  name: string;
  startUrl: string;
  /** Default: the start URL's host. */
  domains?: string[];
  /** Default: from the name. */
  slug?: string;
  /** A sign-in definition exported elsewhere: saved as a draft to test. */
  signIn?: Record<string, unknown>;
}

export interface SiteUpdateBody {
  name?: string;
  startUrl?: string;
  domains?: string[];
  slug?: string;
}

export interface VersionBody {
  definition: Record<string, unknown>;
  note?: string | null;
}

export interface ProposeBody {
  /** Sign-ins: a failed sign-in run to learn from. Capabilities: a recording to draft from. */
  runId?: string | null;
  /** Revise (sign-ins) or repair (capabilities) this version. */
  versionId?: string | null;
}

export interface SignInBody {
  connection: string;
  /** Test this version instead of the active one. */
  versionId?: string | null;
  mode?: "auto" | "manual";
}

export interface RecordBody {
  /** Record signed in as this login (it must have a session). */
  connection?: string | null;
  /** The page to start on (default: the site's start URL). */
  url?: string | null;
  useAi?: boolean;
}

export interface TestBody {
  connection?: string | null;
  input?: Record<string, unknown>;
  /** Writes and destructive capabilities change real data: they only run with this. */
  confirm?: boolean;
}
