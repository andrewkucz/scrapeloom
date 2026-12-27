/**
 * Table types for Kysely. better-auth owns `user`, `session`, `account` and
 * `verification` (camelCase columns); the app's own tables follow the same
 * naming so one Kysely instance serves both. Timestamps are epoch milliseconds.
 */
import type { Generated, Insertable, Selectable, Updateable } from "kysely";

export type Visibility = "private" | "unlisted" | "public";
export type CheckMode = "shape" | "subset" | "exact";
export type CheckStatus = "ok" | "degraded" | "broken" | "blocked" | "unreachable" | "invalid";
export type CheckTrigger = "manual" | "schedule";
export type DefinitionFormat = "json" | "yaml";

/** The columns of better-auth's `user` table that the app reads. */
export interface UserTable {
  id: string;
  name: string;
  email: string;
}

/** A saved definition, owned by one user. */
export interface ScraperTable {
  id: string;
  ownerId: string;
  /** From the definition's `name`, unique per owner. */
  slug: string;
  /** Display name. */
  title: string;
  description: string;
  visibility: Visibility;
  /** The definition as the editor holds it (JSON or YAML). */
  format: DefinitionFormat;
  text: string;
  /** The parsed definition, as JSON. */
  definition: string;
  /** `urlPattern` as a JSON array (empty when it has none), for URL matching. */
  urlPatterns: string;
  /** Host of the source URL template, when it has a literal one. */
  sourceHost: string | null;
  sourceType: string;
  /** Tags from `metadata.tags`, as a JSON array. */
  tags: string;
  /** The current revision number; each saved change of the text adds one. */
  revision: number;
  forkedFrom: string | null;
  /** Minutes between scheduled health checks; null when not scheduled. */
  checkInterval: number | null;
  checkMode: CheckMode;
  minCoverage: number | null;
  /** When the scheduler should next check it (also set by "check all"). */
  nextCheckAt: number | null;
  lastCheckId: string | null;
  lastCheckStatus: CheckStatus | null;
  lastCheckedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** An immutable snapshot of a scraper's definition. */
export interface ScraperRevisionTable {
  scraperId: string;
  revision: number;
  format: DefinitionFormat;
  text: string;
  message: string;
  authorId: string;
  createdAt: number;
}

/** One health check of a saved scraper. */
export interface CheckRunTable {
  id: string;
  scraperId: string;
  revision: number;
  trigger: CheckTrigger;
  status: CheckStatus;
  message: string;
  mode: CheckMode;
  /** Overall field coverage (0–1), when the run produced output. */
  coverage: number | null;
  durationMs: number;
  /** The full `ScraperCheckResult` as JSON (output data left out). */
  result: string;
  checkedAt: number;
}

/** One AI generation, kept for usage limits and cost reporting. */
export interface AiGenerationTable {
  id: string;
  userId: string;
  /** `definition` (a scraper), `site-sign-in` or `site-capability` (drafts for sites). */
  purpose: Generated<AiPurpose>;
  url: string;
  intent: string;
  model: string;
  status: "running" | "succeeded" | "failed" | "cancelled";
  error: string | null;
  /** The verified definition, as JSON. */
  definition: string | null;
  steps: number;
  promptTokens: number;
  completionTokens: number;
  /** OpenRouter credits, when it reported them. */
  cost: number | null;
  durationMs: number | null;
  createdAt: number;
}

export type AiPurpose = "definition" | "site-sign-in" | "site-capability";

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/**
 * A token for the API (`/api/v1`, `swk_…`) or for a bridge (the WebSocket, `swb_…`). Only a
 * SHA-256 hash is stored; the token itself is shown once, when it's made.
 */
export interface TokenTable {
  id: string;
  userId: string;
  kind: "api" | "bridge";
  name: string;
  /** The token's first characters, e.g. `swk_AbC1x2`, to tell tokens apart. */
  prefix: string;
  tokenHash: string;
  /** Bridges: what it said about itself when it last connected (JSON `BridgeHello`). */
  lastHello: string | null;
  lastUsedAt: number | null;
  /** API tokens: when it stops working; null for never. */
  expiresAt: number | null;
  createdAt: number;
  /**
   * 1 for a scoped API token: one an app got by pairing (a connect session). It can use only
   * the connections in its grant (`tokenConnection`), up to `maxEffect`. 0 for personal tokens.
   */
  scoped: Generated<number>;
  /** Scoped tokens: the app, as it named itself when pairing (not verified). */
  clientName: string | null;
  clientDetail: string | null;
  /** Scoped tokens: `read`, `write` or `destructive`. */
  maxEffect: CapabilityEffect | null;
}

/** A scoped token's grant: one row per connection it may use. */
export interface TokenConnectionTable {
  tokenId: string;
  connectionId: string;
  createdAt: number;
}

export type CapabilityEffect = "read" | "write" | "destructive";

export type ConnectSessionKind = "pair" | "oauth" | "site" | "repair";
export type ConnectSessionStatus =
  | "pending"
  | "working"
  | "waiting"
  | "completed"
  | "declined"
  | "failed"
  | "expired"
  | "cancelled";

/**
 * A connect session (`/api/v1/connect-sessions`): an app hands a person to Scrape Weaver's page
 * (`/connect/:id`) to pair, pick or add connections, or repair one, then polls for the result.
 */
export interface ConnectSessionTable {
  /** Random, 144 bits: the page's URL is the only way to it. */
  id: string;
  kind: ConnectSessionKind;
  status: Generated<ConnectSessionStatus>;
  /** Who it's for: the creating token's user, or (pairing) whoever approved it. */
  userId: string | null;
  /** The API token that made it; null for pairing. */
  tokenId: string | null;
  /** Pairing: SHA-256 of the poll token (`swp_…`). */
  pollTokenHash: string | null;
  clientName: string;
  clientDetail: string | null;
  /** JSON `StoredWant` (resolved against the user's apps and sites); null for a plain pairing. */
  want: string | null;
  /** Pairing: the effect ceiling asked for. */
  maxEffect: Generated<CapabilityEffect>;
  /** `XXXX-XXXX`, shown on both sides. */
  code: string;
  /** JSON array of connection ids: the result, once completed. */
  connections: Generated<string>;
  /** JSON array of connection ids added during the session (OAuth accounts connected on it). */
  added: Generated<string>;
  /** Repairs: the sign-in run it follows. */
  runId: string | null;
  /**
   * 1 when the session started `runId` (it may cancel it); 0 when it joined a sign-in already
   * going for the login, which it only follows.
   */
  runOwned: number;
  waitingFor: string | null;
  error: string | null;
  /** Pairing: the scoped token it minted. */
  issuedTokenId: string | null;
  /** Pairing: the minted token, sealed, until it's delivered once; then null. */
  sealedToken: string | null;
  deliveredAt: number | null;
  /** Pairing: the client address that made it (rate limits). */
  ip: string | null;
  /** Bumped on every change, so long polls can tell. */
  version: Generated<number>;
  expiresAt: number;
  settledAt: number | null;
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Sites
// ---------------------------------------------------------------------------

export type VersionStatus = "draft" | "tested" | "active" | "retired";
export type VersionSource = "manual" | "detected" | "ai" | "import";

/** A website its owner signs in to: a set of domains. */
export interface SiteTable {
  id: string;
  ownerId: string;
  /** Unique per owner; the API accepts it wherever a site id goes. */
  slug: string;
  name: string;
  startUrl: string;
  /** JSON array of domains; each covers its subdomains. */
  domains: string;
  createdAt: number;
  updatedAt: number;
}

/** A version of a site's sign-in definition (`SignInDefinition` from `@scrapeloom/sites`). */
export interface SiteSignInVersionTable {
  id: string;
  siteId: string;
  version: number;
  status: VersionStatus;
  /** JSON. */
  definition: string;
  source: VersionSource;
  note: string | null;
  aiGenerationId: string | null;
  testedAt: number | null;
  /** The sign-in run it succeeded with. */
  testRunId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** A version of one capability of a site (`CapabilityDefinition`, fixtures included). */
export interface SiteCapabilityVersionTable {
  id: string;
  siteId: string;
  key: string;
  version: number;
  status: VersionStatus;
  /** JSON. */
  definition: string;
  source: VersionSource;
  note: string | null;
  aiGenerationId: string | null;
  testedAt: number | null;
  testRunId: string | null;
  /** `degraded`: drift (the output stopped matching, or a status that worked fails). */
  health: "ok" | "degraded";
  healthError: string | null;
  /** JSON: the failing response's shape (no values), for the person and the AI repair. */
  healthShape: string | null;
  healthAt: number | null;
  lastRunAt: number | null;
  lastOkAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * A run in the owner's bridge: `inspect` (find the sign-in), `sign-in`, `record` (a task, to
 * draft capabilities) or `test` (a capability version).
 */
export interface SiteRunTable {
  id: string;
  siteId: string;
  ownerId: string;
  connectionId: string | null;
  signInVersionId: string | null;
  capabilityVersionId: string | null;
  kind: "inspect" | "sign-in" | "record" | "test";
  /** Sign-ins: `auto` runs the steps, `manual` waits for the person. */
  mode: "auto" | "manual" | null;
  /** queued → running → waiting (for the person) → succeeded | failed | cancelled. */
  status: "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  /** What the person is asked to do while waiting. */
  waitingFor: string | null;
  /** Set by the UI: `confirm` (I'm signed in, or I'm done) or `cancel`. */
  control: "confirm" | "cancel" | null;
  /** JSON `[{at, level, message}]`, without secrets. */
  log: string;
  /** JSON: page outlines, detection notes, check results, drafted versions. */
  observations: string;
  /** The latest screenshot (JPEG data URL), for watching a run. */
  screenshot: string | null;
  url: string | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

/** An OAuth 2 client its owner connects accounts with (authorization code + PKCE, Arctic). */
export interface OAuthAppTable {
  id: string;
  ownerId: string;
  slug: string;
  name: string;
  clientId: string;
  /** Sealed; null for public clients. */
  clientSecret: string | null;
  authorizationUrl: string;
  tokenUrl: string;
  /** JSON array. */
  scopes: string;
  /** JSON object: extra authorization parameters. */
  authParams: string;
  /** JSON array: hosts the proxy may send its tokens to. */
  apiDomains: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * An account requests are made as: a site login (`kind: "site"`, sealed
 * `{username, password, totpSecret}`; its session is in `siteSession`) or an OAuth account
 * (`kind: "oauth"`, sealed `{accessToken, refreshToken, tokenUrl}`).
 */
export interface ConnectionTable {
  id: string;
  ownerId: string;
  kind: "site" | "oauth";
  siteId: string | null;
  oauthAppId: string | null;
  label: string;
  /** Sealed JSON; never returned by any API. */
  credentials: string;
  /** What's stored, without secrets, for lists. */
  hint: string;
  /** JSON array (OAuth). */
  scopes: string;
  /** OAuth: when the access token expires. */
  expiresAt: number | null;
  /** OAuth: set when a refresh failed for good (the person must connect again). */
  oauthError: string | null;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** A site login's signed-in browser state, sealed. One per connection. */
export interface SiteSessionTable {
  connectionId: string;
  siteId: string;
  /** `authenticated`, `expired`, or `error` (signed in, but the check never passed). */
  status: "authenticated" | "expired" | "error";
  /** Sealed `SessionState` (`{storageState, userAgent}`). */
  state: string;
  signInVersionId: string | null;
  authenticatedAt: number;
  checkedAt: number | null;
  /** Why the last check failed or was inconclusive. */
  checkError: string | null;
  /** The check cookie's expiry: a hint, not the truth. */
  expiresAt: number | null;
  /** When the scheduler checks it next (HTTP checks only). */
  nextCheckAt: number | null;
  updatedAt: number;
}

export interface Database {
  user: UserTable;
  scraper: ScraperTable;
  scraperRevision: ScraperRevisionTable;
  checkRun: CheckRunTable;
  aiGeneration: AiGenerationTable;
  token: TokenTable;
  tokenConnection: TokenConnectionTable;
  connectSession: ConnectSessionTable;
  site: SiteTable;
  siteSignInVersion: SiteSignInVersionTable;
  siteCapabilityVersion: SiteCapabilityVersionTable;
  siteRun: SiteRunTable;
  oauthApp: OAuthAppTable;
  connection: ConnectionTable;
  siteSession: SiteSessionTable;
}

export type Scraper = Selectable<ScraperTable>;
export type NewScraper = Insertable<ScraperTable>;
export type ScraperUpdate = Updateable<ScraperTable>;
export type CheckRun = Selectable<CheckRunTable>;
export type AiGeneration = Selectable<AiGenerationTable>;
export type Token = Selectable<TokenTable>;
export type ConnectSessionRow = Selectable<ConnectSessionTable>;
export type SiteRow = Selectable<SiteTable>;
export type SiteSignInVersionRow = Selectable<SiteSignInVersionTable>;
export type SiteCapabilityVersionRow = Selectable<SiteCapabilityVersionTable>;
export type SiteRunRow = Selectable<SiteRunTable>;
export type OAuthAppRow = Selectable<OAuthAppTable>;
export type ConnectionRow = Selectable<ConnectionTable>;
export type SiteSessionRow = Selectable<SiteSessionTable>;
