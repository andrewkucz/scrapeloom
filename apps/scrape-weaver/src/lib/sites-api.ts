import type { CapabilityRunResult } from "@scrapeloom/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CapabilityCurl,
  CapabilityVersion,
  FixtureReplay,
  ProposeBody,
  RecordBody,
  SignInBody,
  SignInVersion,
  SiteCapability,
  SiteCreateBody,
  SiteInfo,
  SiteLogin,
  SiteRun,
  SiteRunStatus,
  SiteRunSummary,
  SiteUpdateBody,
  TestBody,
  VersionBody,
} from "../../server/sites/types.ts";
import { request } from "../api.ts";

const enc = encodeURIComponent;
const site = (id: string, rest = "") => `sites/${enc(id)}${rest}`;

// ---- Sites ------------------------------------------------------------------

export const listSites = (signal?: AbortSignal) =>
  request<{ sites: SiteInfo[] }>("GET", "sites", undefined, signal).then((r) => r.sites);

export const getSite = (id: string, signal?: AbortSignal) =>
  request<{ site: SiteInfo }>("GET", site(id), undefined, signal).then((r) => r.site);

export const createSite = (body: SiteCreateBody) =>
  request<{ site: SiteInfo }>("POST", "sites", body).then((r) => r.site);

export const updateSite = (id: string, body: SiteUpdateBody) =>
  request<{ site: SiteInfo }>("PATCH", site(id), body).then((r) => r.site);

/** Deletes the site with its logins, sessions, definitions and runs. */
export const deleteSite = (id: string) => request<object>("DELETE", site(id));

// ---- Sign-in definitions -----------------------------------------------------

export const listSignIns = (id: string, signal?: AbortSignal) =>
  request<{ versions: SignInVersion[] }>("GET", site(id, "/sign-ins"), undefined, signal).then(
    (r) => r.versions,
  );

export const saveSignIn = (id: string, body: VersionBody) =>
  request<{ version: SignInVersion }>("POST", site(id, "/sign-ins"), body).then((r) => r.version);

export const proposeSignIn = (id: string, body: ProposeBody) =>
  request<{ version: SignInVersion }>("POST", site(id, "/sign-ins/propose"), body).then(
    (r) => r.version,
  );

export const activateSignIn = (id: string, versionId: string, force = false) =>
  request<{ version: SignInVersion }>(
    "POST",
    site(id, `/sign-ins/${enc(versionId)}/activate`),
    force ? { force } : {},
  ).then((r) => r.version);

export const retireSignIn = (id: string, versionId: string) =>
  request<{ version: SignInVersion }>("POST", site(id, `/sign-ins/${enc(versionId)}/retire`)).then(
    (r) => r.version,
  );

export const deleteSignIn = (id: string, versionId: string) =>
  request<object>("DELETE", site(id, `/sign-ins/${enc(versionId)}`));

// ---- Runs in the bridge ------------------------------------------------------

export const startInspect = (id: string, useAi: boolean) =>
  request<{ run: SiteRun }>("POST", site(id, "/inspect"), { useAi }).then((r) => r.run);

export const startSignIn = (id: string, body: SignInBody) =>
  request<{ run: SiteRun }>("POST", site(id, "/sign-in"), body).then((r) => r.run);

export const startRecord = (id: string, body: RecordBody) =>
  request<{ run: SiteRun }>("POST", site(id, "/record"), body).then((r) => r.run);

export const listRuns = (id: string, signal?: AbortSignal) =>
  request<{ runs: SiteRunSummary[] }>("GET", site(id, "/runs"), undefined, signal).then(
    (r) => r.runs,
  );

export const getRun = (runId: string, signal?: AbortSignal) =>
  request<{ run: SiteRun }>("GET", `sites/runs/${enc(runId)}`, undefined, signal).then(
    (r) => r.run,
  );

/** `confirm`: "I've signed in" / "I'm done". `cancel`: stop the run. */
export const controlRun = (runId: string, action: "confirm" | "cancel") =>
  request<{ run: SiteRun }>("POST", `sites/runs/${enc(runId)}/control`, { action }).then(
    (r) => r.run,
  );

// ---- Logins ------------------------------------------------------------------

export const listLogins = (id: string, signal?: AbortSignal) =>
  request<{ connections: SiteLogin[] }>("GET", site(id, "/connections"), undefined, signal).then(
    (r) => r.connections,
  );

export interface NewLogin {
  label: string;
  username?: string;
  password?: string;
  totpSecret?: string;
}

export const createLogin = (id: string, body: NewLogin) =>
  request<{ connection: SiteLogin }>("POST", site(id, "/connections"), body).then(
    (r) => r.connection,
  );

// ---- Capabilities ------------------------------------------------------------

export const listCapabilities = (id: string, signal?: AbortSignal) =>
  request<{ capabilities: SiteCapability[] }>(
    "GET",
    site(id, "/capabilities"),
    undefined,
    signal,
  ).then((r) => r.capabilities);

export const saveCapability = (id: string, body: VersionBody) =>
  request<{ version: CapabilityVersion }>("POST", site(id, "/capabilities"), body).then(
    (r) => r.version,
  );

export const proposeCapabilities = (id: string, body: ProposeBody) =>
  request<{ versions: CapabilityVersion[] }>("POST", site(id, "/capabilities/propose"), body).then(
    (r) => r.versions,
  );

const capVersion = (id: string, versionId: string, rest = "") =>
  site(id, `/capabilities/versions/${enc(versionId)}${rest}`);

export const activateCapability = (id: string, versionId: string, force = false) =>
  request<{ version: CapabilityVersion }>(
    "POST",
    capVersion(id, versionId, "/activate"),
    force ? { force } : {},
  ).then((r) => r.version);

export const retireCapability = (id: string, versionId: string) =>
  request<{ version: CapabilityVersion }>("POST", capVersion(id, versionId, "/retire")).then(
    (r) => r.version,
  );

export const deleteCapability = (id: string, versionId: string) =>
  request<object>("DELETE", capVersion(id, versionId));

/** A live test of a version; browser capabilities come back running in the bridge. */
export const testCapability = (id: string, versionId: string, body: TestBody) =>
  request<{ run: SiteRun }>("POST", capVersion(id, versionId, "/test"), body).then((r) => r.run);

export const capabilityCurl = (id: string, versionId: string, input: Record<string, unknown>) =>
  request<CapabilityCurl & { ok: true }>("POST", capVersion(id, versionId, "/curl"), {
    input,
  }).then(({ curl, error }) => ({ curl, error }));

export const replayFixtures = (id: string, versionId: string) =>
  request<{ results: FixtureReplay[] }>("POST", capVersion(id, versionId, "/replay")).then(
    (r) => r.results,
  );

/** Runs the active version of a capability as a login. */
export const runCapability = (
  id: string,
  key: string,
  body: { connection: string; input?: Record<string, unknown> },
) =>
  request<{ result: CapabilityRunResult }>(
    "POST",
    site(id, `/capabilities/${enc(key)}/run`),
    body,
  ).then((r) => r.result);

// ---- Hooks -------------------------------------------------------------------

export function useSites() {
  return useQuery({ queryKey: ["sites", "list"], queryFn: ({ signal }) => listSites(signal) });
}

export function useSite(id: string) {
  return useQuery({
    queryKey: ["sites", id, "info"],
    queryFn: ({ signal }) => getSite(id, signal),
  });
}

export function useSignIns(id: string) {
  return useQuery({
    queryKey: ["sites", id, "sign-ins"],
    queryFn: ({ signal }) => listSignIns(id, signal),
  });
}

/** The site's logins; polled while one of them has a sign-in going. */
export function useLogins(id: string) {
  return useQuery({
    queryKey: ["sites", id, "logins"],
    queryFn: ({ signal }) => listLogins(id, signal),
    refetchInterval: (query) => (query.state.data?.some((l) => l.activeRunId) ? 3_000 : false),
  });
}

export function useCapabilities(id: string) {
  return useQuery({
    queryKey: ["sites", id, "capabilities"],
    queryFn: ({ signal }) => listCapabilities(id, signal),
  });
}

export function useRuns(id: string) {
  return useQuery({
    queryKey: ["sites", id, "runs"],
    queryFn: ({ signal }) => listRuns(id, signal),
    refetchInterval: (query) =>
      query.state.data?.some((r) => isActiveRun(r.status)) ? 3_000 : false,
  });
}

/** A run, polled while it's queued, running or waiting for the person. */
export function useRun(runId: string) {
  return useQuery({
    queryKey: ["site-run", runId],
    queryFn: ({ signal }) => getRun(runId, signal),
    // Stops once the run ends, or when it can't be read (gone, or not this user's).
    refetchInterval: (query) =>
      query.state.status === "error" || (query.state.data && !isActiveRun(query.state.data.status))
        ? false
        : 1_500,
  });
}

/** Refreshes everything about sites (and connections, which include site logins). */
export function useInvalidateSites() {
  const client = useQueryClient();
  return async () => {
    await client.invalidateQueries({ queryKey: ["sites"] });
    await client.invalidateQueries({ queryKey: ["connections"] });
  };
}

// ---- Helpers -----------------------------------------------------------------

const ACTIVE: ReadonlySet<SiteRunStatus> = new Set(["queued", "running", "waiting"]);

/** A run that's still going. */
export function isActiveRun(status: SiteRunStatus): boolean {
  return ACTIVE.has(status);
}

export function runLabel(run: Pick<SiteRunSummary, "kind" | "mode" | "capability">): string {
  switch (run.kind) {
    case "inspect":
      return "Inspection";
    case "record":
      return "Recording";
    case "test":
      return run.capability
        ? `Test of ${run.capability.key} v${run.capability.version}`
        : "Capability test";
    default:
      return run.mode === "manual" ? "Sign-in by hand" : "Sign-in";
  }
}

export const RUN_STATUS_CLASS: Record<SiteRunStatus, string> = {
  queued: "status-unreachable",
  running: "status-pending",
  waiting: "status-pending",
  succeeded: "status-ok",
  failed: "status-error",
  cancelled: "status-unreachable",
};

export const VERSION_SOURCE_LABEL: Record<SignInVersion["source"], string> = {
  manual: "written",
  detected: "detected",
  ai: "AI",
  import: "imported",
};

export const VERSION_STATUS_CLASS: Record<SignInVersion["status"], string> = {
  draft: "status-unreachable",
  tested: "status-pending",
  active: "status-ok",
  retired: "status-unreachable",
};

/** "a.test, b.test" → ["a.test", "b.test"]. */
export function parseDomains(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/** The host of a URL, or "" when it isn't one. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** A starter sign-in definition for the editor. */
export function exampleSignIn(startUrl: string): Record<string, unknown> {
  let origin = "https://example.com";
  try {
    origin = new URL(startUrl).origin;
  } catch {
    // Keep the example origin.
  }
  return {
    version: 1,
    strategy: "form",
    loginUrl: `${origin}/login`,
    steps: [
      { op: "fill", target: { label: "Email" }, credential: "username" },
      { op: "fill", target: { label: "Password" }, credential: "password" },
      { op: "click", target: { role: "button", name: "Sign in" } },
      { op: "waitFor", urlIncludes: "/account" },
    ],
    success: { urlExcludes: ["/login"] },
    check: { mode: "http", url: `${origin}/account`, urlExcludes: ["/login"] },
  };
}

/** A starter capability definition for the editor. */
export function exampleCapability(startUrl: string): Record<string, unknown> {
  let origin = "https://example.com";
  try {
    origin = new URL(startUrl).origin;
  } catch {
    // Keep the example origin.
  }
  return {
    version: 1,
    key: "orders.list",
    name: "List orders",
    effect: "read",
    input: { type: "object", properties: { page: { type: "integer" } } },
    output: { type: "array", items: { type: "object" } },
    execution: {
      kind: "http",
      request: { method: "GET", url: `${origin}/api/orders`, query: { page: "{{input.page}}" } },
      response: { output: "body.orders" },
    },
  };
}
