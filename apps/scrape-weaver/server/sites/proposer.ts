/**
 * The AI proposers for sites: drafts of sign-in definitions (from an inspection, or a revision
 * after a failed sign-in) and of capabilities (from a recorded task, or a repair after drift).
 *
 * Each draft is one tool-less call with a strict JSON schema, logged in `aiGeneration`
 * (purpose `site-sign-in` or `site-capability`) and counted against the user's daily AI limit.
 * What comes back is data: it's validated (schema, domains, fixtures) and saved as a draft that
 * only a successful sign-in or test can make active.
 *
 * What the model sees: value-free page outlines (`outlineSnapshot`), sign-in requests as method,
 * URL without its query, and status; for recordings, the person's actions as targets (what they
 * typed only as a length) and requests as method, URL with query keys, header names and body
 * shapes: types, never values (`exchangeForModel` without samples). Repairs get the definition
 * and the shapes of the failing and the working response. Never cookies, header values, session
 * state, credentials or response values. Page text still reaches it, so a draft that would type
 * credentials on a host no inspected page was on is refused.
 */
import {
  atLeastEffect,
  CAPABILITY_VERSION,
  type Candidate,
  type Capture,
  type CapabilityDefinition,
  detectCandidates,
  effectFloor,
  exchangeForModel,
  parseCapability,
  parseSignIn,
  shapeOf,
  stripUrl,
  type Target,
  unobservedCredentialDomains,
} from "@scrapeloom/sites";
import { ApiError, badRequest, notFound } from "../api-error.ts";
import { DAILY_LIMIT, usedToday } from "../ai/generate.ts";
import { chat, openRouterConfig, type OpenRouterConfig } from "../ai/openrouter.ts";
import { db } from "../db/database.ts";
import type { AiPurpose, SiteRow } from "../db/schema.ts";
import { newId } from "../ids.ts";
import { siteDomains } from "./sessions.ts";
import {
  capabilityVersionRow,
  resolveSite,
  saveCapabilityVersion,
  saveSignInVersion,
} from "./store.ts";
import type { CapabilityVersion, SignInVersion, SiteRunLogEntry } from "./types.ts";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const TIMEOUT_MS = 120_000;

/** The model for site drafts: `SCRAPE_WEAVER_SITES_MODEL`, else `OPENROUTER_MODEL`. */
export function sitesAiConfig(): OpenRouterConfig | null {
  const config = openRouterConfig();
  if (!config) return null;
  const model = process.env.SCRAPE_WEAVER_SITES_MODEL?.trim();
  return model ? { ...config, model } : config;
}

/** Why the proposer can't run for this user now, or null when it can. */
export async function aiUnavailable(userId: string): Promise<string | null> {
  if (!sitesAiConfig()) {
    return "AI isn't set up on this server (OPENROUTER_API_KEY and OPENROUTER_MODEL), so there's no AI draft";
  }
  if ((await usedToday(userId)) >= DAILY_LIMIT) {
    return `You have used today's ${DAILY_LIMIT} AI generations, so there's no AI draft`;
  }
  return null;
}

async function requireAi(userId: string): Promise<OpenRouterConfig> {
  const why = await aiUnavailable(userId);
  if (why) {
    throw sitesAiConfig()
      ? new ApiError(429, "RATE_LIMITED", why, { retryable: true })
      : new ApiError(503, "NOT_CONFIGURED", why);
  }
  return sitesAiConfig()!;
}

/**
 * One strict-JSON call, recorded in `aiGeneration`. Returns the parsed answer, or an error
 * saying why there's none.
 */
async function callJson<T>(input: {
  userId: string;
  purpose: Exclude<AiPurpose, "definition">;
  site: SiteRow;
  intent: string;
  system: string;
  prompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
}): Promise<{ value: T | null; error: string | null; generationId: string }> {
  const config = await requireAi(input.userId);
  const id = newId();
  const started = Date.now();
  await db
    .insertInto("aiGeneration")
    .values({
      id,
      userId: input.userId,
      purpose: input.purpose,
      url: input.site.startUrl,
      intent: input.intent.slice(0, 1_000),
      model: config.model,
      status: "running",
      error: null,
      definition: null,
      steps: 0,
      promptTokens: 0,
      completionTokens: 0,
      cost: null,
      durationMs: null,
      createdAt: started,
    })
    .execute();
  let value: T | null = null;
  let error: string | null = null;
  let model = config.model;
  let usage = { promptTokens: 0, completionTokens: 0, cost: 0 };
  try {
    const response = await chat(config, {
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.prompt },
      ],
      responseFormat: { name: input.schemaName, schema: input.schema },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    model = response.model;
    usage = response.usage;
    const content = response.message.content ?? "";
    value = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")) as T;
  } catch (e) {
    error = `The model call failed: ${errorText(e)}`;
  }
  await db
    .updateTable("aiGeneration")
    .set({
      status: value ? "succeeded" : "failed",
      error,
      definition: value ? JSON.stringify(value).slice(0, 200_000) : null,
      model,
      steps: 1,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      cost: usage.cost || null,
      durationMs: Date.now() - started,
    })
    .where("id", "=", id)
    .execute();
  return { value, error, generationId: id };
}

// ---------------------------------------------------------------------------
// Sign-in definitions
// ---------------------------------------------------------------------------

const SIGN_IN_SYSTEM = `You write sign-in definitions for a browser automation runner. A definition is data, not code: the runner opens loginUrl, runs the steps, then checks the sign-in worked.

Rules:
- Use only elements from the page outlines. Prefer the css selectors they give; otherwise target by role and accessible name, label, placeholder or text.
- Never invent credential values. A fill step either types a credential field ("username", "password", "totp") or a literal, non-secret value.
- Steps: goto (url on the site), click (optional: true for things that may not appear, like cookie banners), fill, press (Enter, Tab, Escape, Space), waitFor (an element and/or urlIncludes), handOver (a person must do something: a CAPTCHA, an emailed code, a passkey).
- If signing in needs a third-party account ("Sign in with Google/Apple"), a CAPTCHA every time, or a passkey, use strategy "manual" and no credential fills.
- When the sign-in form lives on another domain (an identity provider), list that domain in credentialDomains; otherwise leave it empty.
- success is checked repeatedly on the current page while signing in: something true only once signed in, e.g. urlExcludes with the sign-in path.
- check proves a stored session still works later: a page on the site (url), mode "http" (fetched without a browser; use a pattern that matches text only signed-in pages contain, like a sign-out link) or "browser" (for apps that render client-side; may use a selector).
- When a previous attempt failed, fix what the evidence points to and keep what worked.
- reason: one or two sentences on what you changed or assumed.`;

const nullable = (type: string) => ({ type: [type, "null"] });

const PAGE_CHECK_PROPS = {
  urlExcludes: { type: "array", items: { type: "string" } },
  urlIncludes: nullable("string"),
  selector: nullable("string"),
  pattern: nullable("string"),
  cookie: nullable("string"),
};

const SIGN_IN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["strategy", "loginUrl", "credentialDomains", "steps", "success", "check", "reason"],
  properties: {
    strategy: { type: "string", enum: ["form", "manual"] },
    loginUrl: { type: "string" },
    credentialDomains: { type: "array", items: { type: "string" } },
    steps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "op",
          "target",
          "credential",
          "value",
          "key",
          "url",
          "urlIncludes",
          "optional",
          "timeoutMs",
          "reason",
        ],
        properties: {
          op: { type: "string", enum: ["goto", "click", "fill", "press", "waitFor", "handOver"] },
          target: {
            anyOf: [
              { type: "null" },
              {
                type: "object",
                additionalProperties: false,
                required: ["by", "value", "name"],
                properties: {
                  by: { type: "string", enum: ["css", "role", "label", "placeholder", "text"] },
                  value: { type: "string" },
                  name: nullable("string"),
                },
              },
            ],
          },
          credential: { type: ["string", "null"], enum: ["username", "password", "totp", null] },
          value: nullable("string"),
          key: { type: ["string", "null"], enum: ["Enter", "Tab", "Escape", "Space", null] },
          url: nullable("string"),
          urlIncludes: nullable("string"),
          optional: { type: "boolean" },
          timeoutMs: nullable("integer"),
          reason: nullable("string"),
        },
      },
    },
    success: {
      type: "object",
      additionalProperties: false,
      required: Object.keys(PAGE_CHECK_PROPS),
      properties: PAGE_CHECK_PROPS,
    },
    check: {
      type: "object",
      additionalProperties: false,
      required: [...Object.keys(PAGE_CHECK_PROPS), "mode", "url", "status"],
      properties: {
        ...PAGE_CHECK_PROPS,
        mode: { type: "string", enum: ["http", "browser"] },
        url: { type: "string" },
        status: nullable("integer"),
      },
    },
    reason: { type: "string" },
  },
};

type ProposedTarget = { by: string; value: string; name: string | null } | null;
interface ProposedStep {
  op: string;
  target: ProposedTarget;
  credential: string | null;
  value: string | null;
  key: string | null;
  url: string | null;
  urlIncludes: string | null;
  optional: boolean;
  timeoutMs: number | null;
  reason: string | null;
}
interface ProposedCheck {
  urlExcludes: string[];
  urlIncludes: string | null;
  selector: string | null;
  pattern: string | null;
  cookie: string | null;
}
export interface SignInProposal {
  strategy: "form" | "manual";
  loginUrl: string;
  credentialDomains: string[];
  steps: ProposedStep[];
  success: ProposedCheck;
  check: ProposedCheck & { mode: "http" | "browser"; url: string; status: number | null };
  reason: string;
}

const compact = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0),
    ),
  );

function toTarget(t: ProposedTarget): Target | undefined {
  if (!t) return undefined;
  switch (t.by) {
    case "css":
      return { css: t.value };
    case "role":
      return { role: t.value as never, ...(t.name ? { name: t.name } : {}) };
    case "label":
      return { label: t.value };
    case "placeholder":
      return { placeholder: t.value };
    default:
      return { text: t.value };
  }
}

/** The model's answer as a definition (unvalidated: saving checks it). */
export function proposalToSignIn(p: SignInProposal): Record<string, unknown> {
  const steps = p.steps.map((s) =>
    compact({
      op: s.op,
      target: s.op === "goto" || s.op === "handOver" ? undefined : toTarget(s.target),
      credential: s.op === "fill" ? s.credential : undefined,
      value: s.op === "fill" && !s.credential ? s.value : undefined,
      key: s.op === "press" ? s.key : undefined,
      url: s.op === "goto" ? s.url : undefined,
      urlIncludes: s.op === "waitFor" ? s.urlIncludes : undefined,
      optional: s.op === "click" && s.optional ? true : undefined,
      timeoutMs:
        s.op === "waitFor" && s.timeoutMs
          ? Math.min(60_000, Math.max(500, s.timeoutMs))
          : undefined,
      reason: s.op === "handOver" ? (s.reason ?? "Finish signing in") : undefined,
    }),
  );
  return compact({
    version: 1,
    strategy: p.strategy,
    loginUrl: p.loginUrl,
    credentialDomains: p.credentialDomains,
    steps,
    success: compact({ ...p.success }),
    check: compact({ ...p.check }),
  });
}

/** A page a run looked at, as the model sees it (no values). */
export interface PageObservation {
  role: string;
  url: string;
  title: string;
  outline: string;
  challenge: string | null;
}

/** Hosts of the pages a run saw. */
export function observedHosts(pages: readonly unknown[]): string[] {
  const hosts = new Set<string>();
  for (const page of pages) {
    const url = (page as { url?: unknown } | null)?.url;
    if (typeof url !== "string") continue;
    try {
      hosts.add(new URL(url).hostname);
    } catch {
      // Not a URL.
    }
  }
  return [...hosts];
}

/**
 * Page text reaches the model, so a page could ask it to send the password somewhere else. An
 * AI draft may only type credentials on the site or on hosts the bridge actually visited.
 */
function refuseUnseenCredentialDomains(
  definition: Record<string, unknown>,
  domains: string[],
  hosts: string[],
): void {
  const parsed = parseSignIn(definition);
  if (!parsed.ok) return; // Saving reports what's wrong.
  const unseen = unobservedCredentialDomains(parsed.definition, domains, hosts);
  if (unseen.length) {
    throw badRequest(
      `The AI draft would type credentials on ${unseen.join(", ")}, which no inspected page was on; it was refused`,
    );
  }
}

export interface SignInEvidence {
  pages: readonly unknown[];
  authRequests?: readonly unknown[];
  current?: Record<string, unknown> | null;
  attempt?: {
    error: string | null;
    log: string[];
    pages: readonly unknown[];
    check: unknown;
  } | null;
}

function signInPrompt(site: SiteRow, input: SignInEvidence): string {
  const parts = [
    `Site: ${site.name}`,
    `Domains: ${siteDomains(site).join(", ")}`,
    `Start URL: ${stripUrl(site.startUrl)}`,
    "",
    "Pages seen while looking for the sign-in (value-free outlines):",
  ];
  for (const p of input.pages as PageObservation[]) parts.push(`--- ${p.role} ---`, p.outline);
  if (input.authRequests?.length) {
    parts.push("", "Sign-in related requests (no values):");
    for (const r of input.authRequests as {
      method: string;
      url: string;
      status: number | null;
    }[]) {
      parts.push(`- ${r.method} ${r.url} → ${r.status ?? "?"}`);
    }
  }
  if (input.current) parts.push("", "Current definition:", JSON.stringify(input.current, null, 2));
  if (input.attempt) {
    parts.push("", "What happened when signing in with it:");
    for (const line of input.attempt.log.slice(-25)) parts.push(`- ${line}`);
    if (input.attempt.error) parts.push(`Result: ${input.attempt.error}`);
    if (input.attempt.check) parts.push(`Check: ${JSON.stringify(input.attempt.check)}`);
    for (const p of input.attempt.pages as PageObservation[]) {
      parts.push(`--- ${p.role} ---`, p.outline);
    }
  }
  parts.push("", input.current ? "Write a corrected definition." : "Write the definition.");
  return parts.join("\n");
}

/** Asks for a sign-in draft and saves it. Throws when there's none or it's refused. */
export async function draftSignIn(
  userId: string,
  site: SiteRow,
  evidence: SignInEvidence,
  note: string,
): Promise<SignInVersion> {
  const result = await callJson<SignInProposal>({
    userId,
    purpose: "site-sign-in",
    site,
    intent: note,
    system: SIGN_IN_SYSTEM,
    prompt: signInPrompt(site, evidence),
    schemaName: "sign_in_definition",
    schema: SIGN_IN_SCHEMA,
  });
  if (!result.value) {
    throw new ApiError(502, "UPSTREAM_FAILED", `The AI proposal was unusable: ${result.error}`);
  }
  const definition = proposalToSignIn(result.value);
  refuseUnseenCredentialDomains(
    definition,
    siteDomains(site),
    observedHosts([...evidence.pages, ...(evidence.attempt?.pages ?? [])]),
  );
  return saveSignInVersion(userId, site.id, {
    definition,
    source: "ai",
    note: (typeof result.value.reason === "string" && result.value.reason) || note,
    aiGenerationId: result.generationId,
  });
}

const parseJson = <T>(text: string | null | undefined, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/**
 * A sign-in draft from the latest inspection's page outlines and, with `runId`, what happened
 * in that sign-in; with `versionId`, a revision of that version. It still has to pass a sign-in.
 */
export async function proposeSignIn(
  userId: string,
  siteIdOrSlug: string,
  input: { runId?: string | null; versionId?: string | null },
): Promise<SignInVersion> {
  await requireAi(userId);
  const site = await resolveSite(userId, siteIdOrSlug);
  const inspection = await db
    .selectFrom("siteRun")
    .select("observations")
    .where("siteId", "=", site.id)
    .where("kind", "=", "inspect")
    .where("status", "=", "succeeded")
    .orderBy("createdAt", "desc")
    .executeTakeFirst();
  let attempt: SignInEvidence["attempt"] = null;
  let versionId = input.versionId ?? null;
  if (input.runId) {
    const run = await db
      .selectFrom("siteRun")
      .selectAll()
      .where("id", "=", input.runId)
      .where("siteId", "=", site.id)
      .where("kind", "=", "sign-in")
      .executeTakeFirst();
    if (!run) throw notFound("Sign-in run");
    const obs = parseJson<{ pages?: unknown[]; check?: unknown }>(run.observations, {});
    attempt = {
      error: run.error,
      log: parseJson<SiteRunLogEntry[]>(run.log, []).map((l) => `${l.level}: ${l.message}`),
      pages: obs.pages ?? [],
      check: obs.check ?? null,
    };
    versionId ??= run.signInVersionId;
  }
  if (!inspection && !attempt) {
    throw badRequest("Inspect the site first, so the proposer has pages to look at");
  }
  let current: Record<string, unknown> | null = null;
  if (versionId) {
    const row = await db
      .selectFrom("siteSignInVersion")
      .select("definition")
      .where("id", "=", versionId)
      .where("siteId", "=", site.id)
      .executeTakeFirst();
    if (!row) throw notFound("Sign-in version");
    current = parseJson<Record<string, unknown> | null>(row.definition, null);
  }
  const obs = parseJson<{ pages?: unknown[]; authRequests?: unknown[] }>(
    inspection?.observations,
    {},
  );
  return draftSignIn(
    userId,
    site,
    { pages: obs.pages ?? [], authRequests: obs.authRequests, current, attempt },
    attempt ? "AI revision after a failed sign-in" : "AI proposal",
  );
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

const CAPABILITY_SYSTEM = `You write capability definitions for a website integration service. A capability is one operation on a site the owner is signed in to, as JSON data (never code). The service runs it with the owner's session.

Definition (JSON):
{
  "version": 1,
  "key": "orders.list",            // lower case, dot-separated, stable
  "name": "List orders", "description": "…",
  "effect": "read" | "write" | "destructive",   // GET and GraphQL queries read; DELETE is destructive; other methods write
  "input": JSON Schema (type object) of what a caller passes, e.g. {"type":"object","properties":{"page":{"type":"integer","default":1}}},
  "output": JSON Schema the output always matches; be loose (types, few required keys) so it holds for every answer,
  "execution": one of
    {"kind":"http",
     "request": {"method":"GET|POST|PUT|PATCH|DELETE","url":"https://host/path/{{input.id}}","query":{"q":"{{input.query}}"},"headers":{"x-requested-with":"XMLHttpRequest"},"body":"<JSONata over {input, prelude}>","bodyType":"json|form"},
     "prelude": {"url":"https://host/page","values":[{"from":"html","name":"csrf","selector":"meta[name=csrf-token]","attribute":"content"}]},   // optional; from: html|json(path)|cookie|header|regex
     "response": {"status":[200],"output":"<JSONata over {body, status, headers, input}>"},
     "pagination": {"next":"<JSONata over {body,input,output,page} giving input changes, or nothing to stop>","maxPages":5}}   // optional; each page's output must be an array
    {"kind":"browser","url":"https://host/page","steps":[...],"output":"<JSONata over {extracted, input, url}>"}
       steps: {"op":"goto","url"}, {"op":"click","target"}, {"op":"fill","target","value":"{{input.q}}"}, {"op":"select","target","value"}, {"op":"press","key":"Enter"}, {"op":"waitFor","target"}, {"op":"extract","name":"rows","container":"css for each item","fields":[{"name":"title","css":"h2"},{"name":"link","css":"a","attribute":"href"}]}
       targets: {"css":"…"} | {"role":"button","name":"…"} | {"label":"…"} | {"placeholder":"…"} | {"text":"…"}
}

Rules:
- Only use requests and pages that appear in the evidence. URLs start with a literal https://host on the site's domains; templates ({{input.x}}, {{prelude.y}}) only fill the path, query, headers and fill values.
- Prefer "http" when the task's data came from a JSON (or GraphQL) request. Use "browser" only when the data is in server-rendered HTML and no request carries it.
- Never put cookies, tokens, passwords or header values in a definition: the session supplies them. If a request needed a CSRF header, take it from a prelude (a meta tag, a cookie, a JSON field).
- Inputs are what would change between runs (a search term, an id, a page). Keep defaults only when the evidence shows a full value.
- Map the output to what the task was after (e.g. the list of items), not the whole envelope.
- why: one sentence per capability on what it does and what you assumed.`;

const CAPABILITY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["capabilities", "reason"],
  properties: {
    capabilities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["definition_json", "why"],
        properties: {
          definition_json: {
            type: "string",
            description: "The capability definition as a JSON string",
          },
          why: { type: "string" },
        },
      },
    },
    reason: { type: "string" },
  },
};

interface CapabilityProposal {
  capabilities: { definition_json: string; why: string }[];
  reason: string;
}

/**
 * One proposed definition as a draft: parsed, its effect raised to what its request implies (a
 * model can't call a POST a read), fixtures dropped (it can't have recorded any).
 */
export function proposedCapability(
  json: string,
  overrides: { key?: string } = {},
): { ok: true; definition: CapabilityDefinition } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { ok: false, error: "The draft isn't JSON" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "The draft isn't an object" };
  }
  const { fixtures: _fixtures, ...rest } = value as Record<string, unknown>;
  const parsed = parseCapability({
    ...rest,
    version: CAPABILITY_VERSION,
    ...(overrides.key ? { key: overrides.key } : {}),
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.issues
        .slice(0, 3)
        .map((i) => `${i.path}: ${i.message}`)
        .join("; "),
    };
  }
  const def = parsed.definition;
  return { ok: true, definition: { ...def, effect: atLeastEffect(def.effect, effectFloor(def)) } };
}

async function saveProposals(
  userId: string,
  site: SiteRow,
  result: { value: CapabilityProposal | null; generationId: string },
  opts: { key?: string; note: string; limit: number },
): Promise<{ saved: CapabilityVersion[]; refused: string[] }> {
  const saved: CapabilityVersion[] = [];
  const refused: string[] = [];
  const list = Array.isArray(result.value?.capabilities) ? result.value.capabilities : [];
  for (const c of list.slice(0, opts.limit)) {
    const draft = proposedCapability(String(c.definition_json), { key: opts.key });
    if (!draft.ok) {
      refused.push(draft.error);
      continue;
    }
    try {
      saved.push(
        await saveCapabilityVersion(userId, site.id, {
          definition: draft.definition,
          source: "ai",
          note: (c.why || opts.note).slice(0, 500),
          aiGenerationId: result.generationId,
        }),
      );
    } catch (e) {
      refused.push(errorText(e));
    }
  }
  return { saved, refused };
}

/** The evidence of a recorded task, as the model sees it. */
export function recordingPrompt(
  site: SiteRow,
  input: { capture: Capture; candidates: Candidate[] },
): string {
  const domains = siteDomains(site);
  const parts = [
    `Site: ${site.name}`,
    `Domains: ${domains.join(", ")}`,
    `Start URL: ${stripUrl(site.startUrl)}`,
    "",
    "What the person did (in order):",
  ];
  for (const a of input.capture.actions.slice(-60)) {
    const t = a.target;
    const target = t
      ? [
          t.role,
          t.name ? `"${t.name}"` : null,
          t.label ? `label "${t.label}"` : null,
          `css ${t.css}`,
        ]
          .filter(Boolean)
          .join(" ")
      : "";
    // What the person typed is theirs: the model learns only that they typed something.
    const value = a.value === null ? "" : ` (typed ${a.value.length} characters)`;
    parts.push(
      `- ${a.kind} ${target}${value}${a.key ? ` key ${a.key}` : ""} on ${stripUrl(a.url)}`,
    );
  }
  parts.push(
    "",
    "Requests the page made (same-site; header names only; bodies as shapes, without values):",
  );
  const relevant = input.capture.exchanges.filter(
    (e) => e.resourceType === "fetch" || e.resourceType === "xhr" || e.resourceType === "document",
  );
  for (const e of relevant.slice(-40)) {
    let host = "";
    try {
      host = new URL(e.url).hostname;
    } catch {
      continue;
    }
    if (!domains.some((d) => host === d || host.endsWith(`.${d}`))) continue;
    parts.push(JSON.stringify(exchangeForModel(e, { samples: 0 })));
  }
  if (input.candidates.length) {
    parts.push("", "Detection already drafted these (improve on them, or cover what they miss):");
    for (const c of input.candidates) parts.push(`- ${c.draft.key}: ${c.label} (${c.effect})`);
  }
  parts.push("", "Write the capabilities this task shows (at most 3; usually 1).");
  return parts.join("\n");
}

/** Drafts capabilities from a recorded task's capture. */
export async function draftFromRecording(
  userId: string,
  site: SiteRow,
  input: { capture: Capture; candidates: Candidate[] },
): Promise<{ saved: CapabilityVersion[]; refused: string[]; error: string | null }> {
  const result = await callJson<CapabilityProposal>({
    userId,
    purpose: "site-capability",
    site,
    intent: "Capabilities from a recorded task",
    system: CAPABILITY_SYSTEM,
    prompt: recordingPrompt(site, input),
    schemaName: "site_capabilities",
    schema: CAPABILITY_SCHEMA,
  });
  if (!result.value) return { saved: [], refused: [], error: result.error };
  const out = await saveProposals(userId, site, result, {
    note: result.value.reason || "AI proposal",
    limit: 3,
  });
  return { ...out, error: null };
}

/**
 * Capability drafts: from a recorded task (`runId`), or, with `versionId`, a repair of that
 * version from its drift (or its last failed test).
 */
export async function proposeCapabilities(
  userId: string,
  siteIdOrSlug: string,
  input: { runId?: string | null; versionId?: string | null },
): Promise<CapabilityVersion[]> {
  await requireAi(userId);
  const site = await resolveSite(userId, siteIdOrSlug);
  const domains = siteDomains(site);
  if (input.versionId) {
    const row = await capabilityVersionRow(site.id, input.versionId);
    const parsed = parseCapability(parseJson<unknown>(row.definition, null));
    if (!parsed.ok) throw badRequest("This version's definition is invalid; fix it by hand");
    const { fixtures, ...current } = parsed.definition;
    const lastTest = await db
      .selectFrom("siteRun")
      .select(["error", "log", "observations"])
      .where("capabilityVersionId", "=", row.id)
      .orderBy("createdAt", "desc")
      .executeTakeFirst();
    const recorded = fixtures?.[0]?.responses?.at(-1);
    const recordedShape = (() => {
      if (!recorded) return null;
      try {
        return shapeOf(JSON.parse(recorded.body));
      } catch {
        return `${recorded.contentType ?? "text"} (${recorded.body.length} bytes)`;
      }
    })();
    const lastShape = parseJson<{ shape?: unknown }>(lastTest?.observations, {}).shape ?? null;
    const prompt = [
      `Site: ${site.name}`,
      `Domains: ${domains.join(", ")}`,
      `Start URL: ${stripUrl(site.startUrl)}`,
      "",
      "This capability worked before and now fails. Write a corrected definition with the same key, input and effect; keep what still works.",
      "",
      "Current definition:",
      JSON.stringify(current, null, 2),
      "",
      `What fails: ${row.healthError ?? lastTest?.error ?? "unknown"}`,
      `Shape of the failing response: ${row.healthShape ?? JSON.stringify(lastShape)}`,
      ...(recordedShape
        ? [`Shape of the response when it worked: ${JSON.stringify(recordedShape)}`]
        : []),
      ...(lastTest
        ? [
            "",
            "Last test run:",
            ...parseJson<SiteRunLogEntry[]>(lastTest.log, [])
              .slice(-15)
              .map((l) => `- ${l.message}`),
          ]
        : []),
    ].join("\n");
    const result = await callJson<CapabilityProposal>({
      userId,
      purpose: "site-capability",
      site,
      intent: `Repair ${row.key} v${row.version}`,
      system: CAPABILITY_SYSTEM,
      prompt,
      schemaName: "site_capabilities",
      schema: CAPABILITY_SCHEMA,
    });
    if (!result.value) {
      throw new ApiError(502, "UPSTREAM_FAILED", `The AI proposal was unusable: ${result.error}`);
    }
    const out = await saveProposals(userId, site, result, {
      key: row.key,
      note: result.value.reason || `AI repair of v${row.version}`,
      limit: 1,
    });
    if (!out.saved.length) {
      throw badRequest(`The AI repair was refused: ${out.refused[0] ?? "no draft came back"}`);
    }
    return out.saved;
  }
  if (!input.runId) throw badRequest("Pick a recording or a version to repair");
  const run = await db
    .selectFrom("siteRun")
    .select("observations")
    .where("id", "=", input.runId)
    .where("siteId", "=", site.id)
    .where("kind", "=", "record")
    .executeTakeFirst();
  if (!run) throw notFound("Recording");
  const capture = parseJson<{ capture?: Capture }>(run.observations, {}).capture;
  if (!capture) throw badRequest("That recording has no capture");
  const out = await draftFromRecording(userId, site, {
    capture,
    candidates: detectCandidates(capture, domains),
  });
  if (out.error) throw new ApiError(502, "UPSTREAM_FAILED", out.error);
  if (!out.saved.length) {
    throw badRequest(`The AI drafts were refused: ${out.refused[0] ?? "none came back"}`);
  }
  return out.saved;
}
