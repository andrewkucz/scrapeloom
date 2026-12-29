/**
 * The resources of the Scrape Weaver API (`/api/v1`). Timestamps are ISO 8601 strings. These
 * types are the API's contract: the server builds its responses from them.
 */

export type JsonSchema = Record<string, unknown>;

/** `read` changes nothing; `write` changes data on the site; `destructive` deletes it. */
export type CapabilityEffect = "read" | "write" | "destructive";

export interface WeaverUser {
  id: string;
  name: string;
  email: string;
}

/** Who a token acts for. */
export interface Me {
  user: WeaverUser;
  /** The API token used; null when signed in with a browser session. */
  token: { id: string; name: string; scope: TokenScope | null } | null;
}

/**
 * What a scoped token (one an app got by pairing with a connect session) may use. A personal
 * token, made under Settings › API tokens, has no scope: it can do everything its user can.
 *
 * A scoped token sees only the connections in its grant (any other id answers 404) and the
 * sites they belong to, can't create, change or delete anything, and runs capabilities only up
 * to `maxEffect`. With `read`, the proxy sends only GET and HEAD requests.
 */
export interface TokenScope {
  /** The app, as it named itself when pairing (not verified). */
  client: { name: string; detail: string | null };
  /** The connections in the grant. */
  connections: string[];
  maxEffect: CapabilityEffect;
}

export interface SiteRef {
  id: string;
  /** Unique per user; usable wherever an id is (`/sites/:site`). */
  slug: string;
  name: string;
}

/** One active capability of a site: a named, tested operation (`orders.list`). */
export interface Capability {
  key: string;
  name: string;
  description: string | null;
  effect: CapabilityEffect;
  /** `http` runs on the server; `browser` runs in the owner's bridge, which must be connected. */
  kind: "http" | "browser";
  /** JSON Schema of the input object. */
  input: JsonSchema;
  /** JSON Schema every output is checked against. */
  output: JsonSchema;
  /** The active version's number. */
  version: number;
  /** `degraded`: its output stopped matching its schema, or a status that used to work fails. */
  health: "ok" | "degraded";
  healthError: string | null;
}

/** A website you sign in to: a set of domains with a sign-in definition and capabilities. */
export interface Site extends SiteRef {
  startUrl: string;
  /** Each domain covers its subdomains. Sessions and capabilities never leave them. */
  domains: string[];
  /** The active sign-in definition; null until one has been tested and activated. */
  signIn: { version: number; strategy: "form" | "manual" } | null;
  /** Active capabilities only. */
  capabilities: Capability[];
  connections: { total: number; ready: number; expired: number };
  /** The site's page in Scrape Weaver. */
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface SiteInput {
  name: string;
  startUrl: string;
  /** Default: the start URL's host. */
  domains?: string[];
  /** Default: from the name. */
  slug?: string;
}

export type ConnectionKind = "site" | "oauth";

/**
 * - `ready`: usable now.
 * - `signed_out`: a site login that hasn't signed in yet.
 * - `expired`: a site session that expired; sign in again.
 * - `error`: a site session that never passed its check.
 * - `needs_reauth`: an OAuth token that can't be refreshed; connect again.
 */
export type ConnectionStatus = "ready" | "signed_out" | "expired" | "error" | "needs_reauth";

export interface OAuthAppRef {
  id: string;
  slug: string;
  name: string;
}

/**
 * An account requests can be made as: a site login (username, optional password and TOTP, and
 * the session its sign-ins capture) or an OAuth account (tokens from an OAuth app). Secrets
 * never leave Scrape Weaver, except an OAuth access token asked for with `token()`.
 */
export interface Connection {
  id: string;
  kind: ConnectionKind;
  label: string;
  /** Site logins. */
  site: SiteRef | null;
  /** OAuth accounts. */
  app: OAuthAppRef | null;
  status: ConnectionStatus;
  /** Why it isn't ready. */
  statusDetail: string | null;
  /** What's stored, without secrets: `ann@example.com · password saved · TOTP`, `OAuth (repo)`. */
  hint: string;
  scopes: string[];
  /** When the OAuth token, or the site session's check cookie, expires (a hint). */
  expiresAt: string | null;
  session: {
    status: "authenticated" | "expired" | "error";
    authenticatedAt: string;
    checkedAt: string | null;
    checkError: string | null;
    expiresAt: string | null;
  } | null;
  /** Where its requests may go: the site's domains, or the OAuth app's API domains. */
  domains: string[];
  /** The connection's page in Scrape Weaver (sign in, check, edit). */
  url: string;
  createdAt: string;
  updatedAt: string;
}

/** A new site login. Without a password, every sign-in waits for the person. */
export interface SiteConnectionInput {
  site: string;
  label: string;
  username?: string;
  password?: string;
  /** A base32 secret or an `otpauth://` URI. */
  totpSecret?: string;
}

/** Omitted fields keep their value; `""` clears one. */
export interface ConnectionUpdate {
  label?: string;
  username?: string;
  password?: string;
  totpSecret?: string;
}

/** An OAuth 2 client (authorization code + PKCE) that connections are made with. */
export interface OAuthApp extends OAuthAppRef {
  clientId: string;
  hasClientSecret: boolean;
  authorizationUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** Extra authorization parameters, e.g. `{"access_type": "offline", "prompt": "consent"}`. */
  authParams: Record<string, string>;
  /** Hosts the proxy may send this app's tokens to (each covers its subdomains). */
  apiDomains: string[];
  /** Register this callback URL with the provider. */
  redirectUri: string;
  connectionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AccessToken {
  accessToken: string;
  tokenType: "bearer";
  expiresAt: string | null;
  scopes: string[];
}

// ---------------------------------------------------------------------------
// Connect sessions
// ---------------------------------------------------------------------------

/**
 * What a connect session asks the person to do, on Scrape Weaver's own page:
 * - `oauth`: pick OAuth accounts, or connect a new one (with an existing OAuth app, or one the
 *   person adds there; `suggest` prefills a new app, but the client secret is only ever typed
 *   into Scrape Weaver).
 * - `site`: pick logins of a site, or add one (and a new site, prefilled from `suggest`), and
 *   sign them in through the person's bridge.
 * - `repair`: sign a site login in again (it starts at once; the person is needed only for a
 *   CAPTCHA or a code), or authorize an OAuth account again.
 */
export type ConnectWant =
  | { kind: "oauth"; app?: string; label?: string; suggest?: OAuthAppSuggestion }
  | { kind: "site"; site?: string; suggest?: { name: string; startUrl: string } }
  | { kind: "repair"; connection: string; mode?: "auto" | "manual" };

/** A new OAuth app's settings, as a client knows them. Never a secret. */
export interface OAuthAppSuggestion {
  name: string;
  authorizationUrl: string;
  tokenUrl: string;
  scopes?: string[];
  authParams?: Record<string, string>;
  apiDomains?: string[];
}

export interface ConnectSessionInput {
  /**
   * Who is asking, shown to the person (marked "not verified"). Required when pairing: a
   * session made without a token pairs the app with the Scrape Weaver account that approves it.
   */
  client?: { name: string; detail?: string };
  /** What to do. Optional when pairing (then it only pairs); required with a token. */
  want?: ConnectWant;
  /** Pairing: the most the granted connections' capabilities may do. Default `write`. */
  maxEffect?: CapabilityEffect;
}

/**
 * - `pending`: waiting for the person on `url`.
 * - `working`: a sign-in is running (repairs).
 * - `waiting`: it needs the person on `url` (`waitingFor` says what for).
 * - `completed`, `declined`, `failed` (`error` says why), `expired`, `cancelled`: settled.
 */
export type ConnectSessionStatus =
  | "pending"
  | "working"
  | "waiting"
  | "completed"
  | "declined"
  | "failed"
  | "expired"
  | "cancelled";

export interface ConnectSession {
  id: string;
  /** `pair` for a session made without a token, else the want's kind. */
  kind: "pair" | ConnectWant["kind"];
  status: ConnectSessionStatus;
  /** Send the person here (a page in Scrape Weaver). */
  url: string;
  /** Shown on both sides, so the person can tell the request is theirs. */
  code: string;
  waitingFor: string | null;
  error: string | null;
  /** `completed`: the connections picked, added or repaired (and granted, for scoped tokens). */
  connections: Connection[];
  /**
   * Pairing: the new scoped API token. Only in the first answer after completion; store it then.
   */
  token: string | null;
  /** Pairing: the Scrape Weaver account that approved it. */
  user: WeaverUser | null;
  expiresAt: string;
  createdAt: string;
}

export interface ConnectSessionCreated extends ConnectSession {
  /** Pairing: the bearer for polling and cancelling this session (no API token exists yet). */
  pollToken: string | null;
}

export interface CapabilityRunInput {
  /** The connection (a login for the capability's site) to run it as. */
  connection: string;
  input?: Record<string, unknown>;
}

export interface CapabilityRunResult {
  output: unknown;
  /** The last HTTP status (http capabilities). */
  status: number | null;
  version: number;
  durationMs: number;
}

export interface ProxyRequest {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** How `body` is encoded (default `utf8`). */
  bodyEncoding?: "utf8" | "base64";
  /** `follow` (default) follows redirects inside the allowed domains; `manual` returns them. */
  redirect?: "follow" | "manual";
}

export interface ProxyResponse {
  status: number;
  statusText: string;
  /** The final URL, after redirects. */
  url: string;
  /** Response headers, without `set-cookie` (cookies stay with the session). */
  headers: Record<string, string>;
  body: string;
  /** `utf8` for text, `base64` for anything else. */
  bodyEncoding: "utf8" | "base64";
}

/** A saved scraper: yours, or one someone on this server made public. */
export interface SavedScraper {
  id: string;
  /** Unique per owner. Your own scrapers run by id or slug, others' by id. */
  slug: string;
  title: string;
  description: string;
  /** `private`: only its owner. `unlisted`: anyone with the link. `public`: listed for everyone. */
  visibility: "private" | "unlisted" | "public";
  owner: { id: string; name: string };
  /** Whether it's yours. */
  mine: boolean;
  /** JSON Schema of the `inputs` a run takes; null when it takes none. */
  inputs: JsonSchema | null;
  /** Page URLs it accepts as a run's `url`. */
  urlPatterns: string[];
  /** The host it reads from, when that's fixed. */
  sourceHost: string | null;
  tags: string[];
  /** Goes up each time its definition changes. */
  revision: number;
  /** The latest health check; null when it was never checked. */
  lastCheck: {
    status: "ok" | "degraded" | "broken" | "blocked" | "unreachable" | "invalid";
    at: string;
  } | null;
  /** The scraper's page in Scrape Weaver. */
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScraperFilter {
  /** `mine` (default): your scrapers. `public`: everyone's public ones, yours included. */
  scope?: "mine" | "public";
  /** Only with this visibility. Not with `scope: "public"`. */
  visibility?: SavedScraper["visibility"];
  /** Matches the title, description, slug, host and tags. */
  q?: string;
}

export interface ScraperListInput extends ScraperFilter {
  /** Scrapers per page, 1 to 100. Default 50. */
  limit?: number;
  /** The previous page's `nextCursor`. Keep the other parameters the same. */
  cursor?: string;
}

/** Newest first, by when they were created. */
export interface ScraperPage {
  scrapers: SavedScraper[];
  /** Pass it as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

export interface ScraperRunInput {
  inputs?: Record<string, unknown>;
  /** A page URL, turned into inputs by the definition. */
  url?: string;
  /** Run as this site connection: requests to the site's domains carry its session. */
  connection?: string;
}

export interface ScraperRunResult {
  data: unknown;
  diagnostics: { level: string; code: string; message: string; path?: string; url?: string }[];
  requests: { method: string; url: string; status?: number; durationMs: number; error?: string }[];
  durationMs: number;
}

export type WeaverErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHENTICATED"
  | "NOT_ALLOWED"
  | "NOT_FOUND"
  | "CONFLICT"
  /** The site connection has no usable session: sign in again. */
  | "SIGN_IN_REQUIRED"
  /** It needs the owner's bridge, and none is connected. */
  | "NO_BRIDGE"
  /** The capability ran and failed; see `reason` and `retryable`. */
  | "CAPABILITY_FAILED"
  /** The URL is outside the connection's domains. */
  | "OUTSIDE_DOMAINS"
  /** The site couldn't be reached, or the OAuth provider refused a refresh. */
  | "UPSTREAM_FAILED"
  | "RATE_LIMITED"
  /** The server isn't set up for this (no secrets key, no AI). */
  | "NOT_CONFIGURED"
  | "INTERNAL";

/** The body of every error response. */
export interface ErrorBody {
  error: {
    code: WeaverErrorCode;
    message: string;
    /** `CAPABILITY_FAILED`: input, mapping, prelude, step, status, output, session, network, refused. */
    reason?: string;
    /** True when trying again later may work (rate limits, outages). */
    retryable?: boolean;
    /** The site's status, when it answered. */
    status?: number;
    /** `BAD_REQUEST`: what's wrong, by dotted path. */
    issues?: { path: string; message: string }[];
  };
}
