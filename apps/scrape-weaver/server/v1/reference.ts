/**
 * The content of the API reference: the page (`/docs/api`) and the OpenAPI document
 * (`openapi.ts`). The page bundles this module, so it only imports types. Example bodies are checked against
 * `@scrapeloom/client`'s types, and `tests/api-reference.test.ts` checks that every
 * `/api/v1` route is documented here, and nothing else.
 *
 * Text may use `backticks` for code. `EXAMPLE_ORIGIN` is replaced with the server's address.
 */
import type {
  AccessToken,
  Capability,
  CapabilityRunInput,
  CapabilityRunResult,
  Connection,
  ConnectionUpdate,
  ConnectSession,
  ConnectSessionCreated,
  ConnectSessionInput,
  Me,
  OAuthApp,
  ProxyRequest,
  ProxyResponse,
  SavedScraper,
  ScraperPage,
  ScraperRunInput,
  ScraperRunResult,
  Site,
  SiteConnectionInput,
  SiteInput,
  WeaverErrorCode,
} from "@scrapeloom/client";

export const EXAMPLE_ORIGIN = "https://weaver.example.com";

export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export interface ApiField {
  name: string;
  type: string;
  required?: boolean;
  text: string;
}

/**
 * Who may call an endpoint: any API token, personal or scoped tokens only, no token at all
 * (pairing), or the token that made a connect session (or its poll token).
 */
export type ApiAccess = "any" | "personal" | "scoped" | "optional" | "session";

export interface ApiEndpoint {
  id: string;
  method: HttpMethod;
  /** Under `/api/v1`, with Hono's `:params`. */
  path: string;
  title: string;
  text: string[];
  access: ApiAccess;
  pathParams?: ApiField[];
  query?: ApiField[];
  body?: ApiField[];
  /** Notable fields of the answer. */
  returns?: ApiField[];
  errors?: WeaverErrorCode[];
  example: {
    /** Path and query with real-looking values. Default: `path`. */
    path?: string;
    body?: unknown;
    /** The same call with `@scrapeloom/client`. */
    ts: string;
    status?: 200 | 201;
    response: unknown;
  };
}

export interface ApiGroup {
  id: string;
  title: string;
  text: string;
  endpoints: ApiEndpoint[];
}

// ---------------------------------------------------------------------------
// Example resources
// ---------------------------------------------------------------------------

const LOGIN_ID = "Yk3vQ9tLw2ZsXa7P";
const GITHUB_ID = "b8RnT4cJmE1uHd6K";
const SITE_ID = "pW5xGf0sVq9NzL2y";
const APP_ID = "Jt7aKe3UoB6iRm1C";
const SESSION_ID = "Qm2hZr8dXv5TnY4w";

const login = {
  id: LOGIN_ID,
  kind: "site",
  label: "Ann",
  site: { id: SITE_ID, slug: "shop", name: "Shop" },
  app: null,
  status: "ready",
  statusDetail: null,
  hint: "ann@example.com · password saved · TOTP",
  scopes: [],
  expiresAt: null,
  session: {
    status: "authenticated",
    authenticatedAt: "2026-05-04T09:12:00.000Z",
    checkedAt: "2026-05-04T11:00:00.000Z",
    checkError: null,
    expiresAt: null,
  },
  domains: ["shop.example"],
  url: `${EXAMPLE_ORIGIN}/app/connections/${LOGIN_ID}`,
  createdAt: "2026-05-01T08:00:00.000Z",
  updatedAt: "2026-05-04T09:12:00.000Z",
} satisfies Connection;

const newLogin = {
  ...login,
  status: "signed_out",
  statusDetail: "Not signed in yet",
  session: null,
  updatedAt: "2026-05-01T08:00:00.000Z",
} satisfies Connection;

const capability = {
  key: "orders.list",
  name: "List orders",
  description: "The account's orders, newest first",
  effect: "read",
  kind: "http",
  input: { type: "object", properties: { page: { type: "integer" } } },
  output: { type: "array", items: { type: "object" } },
  version: 3,
  health: "ok",
  healthError: null,
} satisfies Capability;

const site = {
  id: SITE_ID,
  slug: "shop",
  name: "Shop",
  startUrl: "https://shop.example/",
  domains: ["shop.example"],
  signIn: { version: 2, strategy: "form" },
  capabilities: [capability],
  connections: { total: 2, ready: 1, expired: 1 },
  url: `${EXAMPLE_ORIGIN}/app/sites/${SITE_ID}`,
  createdAt: "2026-05-01T07:55:00.000Z",
  updatedAt: "2026-05-03T16:20:00.000Z",
} satisfies Site;

const newSite = {
  ...site,
  signIn: null,
  capabilities: [],
  connections: { total: 0, ready: 0, expired: 0 },
  updatedAt: "2026-05-01T07:55:00.000Z",
} satisfies Site;

const oauthApp = {
  id: APP_ID,
  slug: "github",
  name: "GitHub",
  clientId: "Iv1.0123456789abcdef",
  hasClientSecret: true,
  authorizationUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  scopes: ["repo"],
  authParams: {},
  apiDomains: ["api.github.com"],
  redirectUri: `${EXAMPLE_ORIGIN}/api/oauth/callback`,
  connectionCount: 1,
  createdAt: "2026-05-02T10:00:00.000Z",
  updatedAt: "2026-05-02T10:00:00.000Z",
} satisfies OAuthApp;

const scraper = {
  id: "Rf6uNq1WjX8bSe0D",
  slug: "npm-package",
  title: "npm package",
  description: "A package's name, version and license",
  visibility: "private",
  owner: { id: "u4DqXs9LbN7eWc2F", name: "Ann" },
  mine: true,
  inputs: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  urlPatterns: ["https://www.npmjs.com/package/:name"],
  sourceHost: "registry.npmjs.org",
  tags: ["packages"],
  revision: 4,
  lastCheck: { status: "ok", at: "2026-05-04T06:00:00.000Z" },
  url: `${EXAMPLE_ORIGIN}/app/scrapers/Rf6uNq1WjX8bSe0D`,
  createdAt: "2026-04-20T14:00:00.000Z",
  updatedAt: "2026-05-02T09:30:00.000Z",
} satisfies SavedScraper;

const pairing = {
  id: SESSION_ID,
  kind: "pair",
  status: "pending",
  url: `${EXAMPLE_ORIGIN}/connect/${SESSION_ID}`,
  code: "K7QM-2XHD",
  waitingFor: null,
  error: null,
  connections: [],
  token: null,
  user: null,
  expiresAt: "2026-05-04T12:10:00.000Z",
  createdAt: "2026-05-04T12:00:00.000Z",
  pollToken: "swp_…",
} satisfies ConnectSessionCreated;

const { pollToken: _pollToken, ...pendingSession } = pairing;

// ---------------------------------------------------------------------------
// Fields used by several endpoints
// ---------------------------------------------------------------------------

const connectionId: ApiField = {
  name: "id",
  type: "string",
  required: true,
  text: "The connection's id.",
};
const siteParam: ApiField = {
  name: "site",
  type: "string",
  required: true,
  text: "The site's id or slug.",
};
const sessionId: ApiField = {
  name: "id",
  type: "string",
  required: true,
  text: "The connect session's id.",
};

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

export const API_GROUPS: ApiGroup[] = [
  {
    id: "account",
    title: "Account",
    text: "Check a token, and see whose account it acts for.",
    endpoints: [
      {
        id: "get-me",
        method: "GET",
        path: "/me",
        title: "Who am I",
        text: ["The user the token acts for, and what a scoped token may use."],
        access: "any",
        returns: [
          {
            name: "token.scope",
            type: "object | null",
            text: "`null` for a personal token. For a scoped one: the app (`client`), the ids of its `connections`, and its `maxEffect`.",
          },
        ],
        example: {
          ts: "const me = await weaver.me();",
          response: {
            user: { id: "u4DqXs9LbN7eWc2F", name: "Ann", email: "ann@example.com" },
            token: { id: "t0PzVj5HgA8rMk3S", name: "Nightly export", scope: null },
          } satisfies Me,
        },
      },
    ],
  },
  {
    id: "connections",
    title: "Connections",
    text: "Accounts that requests are made as: logins on sites, and OAuth accounts. Answers never include passwords or sessions. A scoped token sees only the connections it was granted; any other id answers 404.",
    endpoints: [
      {
        id: "list-connections",
        method: "GET",
        path: "/connections",
        title: "List connections",
        text: ["Every connection the token can use, optionally filtered."],
        access: "any",
        query: [
          { name: "site", type: "string", text: "Only logins of this site (id or slug)." },
          { name: "app", type: "string", text: "Only accounts of this OAuth app (id or slug)." },
          { name: "kind", type: '"site" | "oauth"', text: "Only this kind of connection." },
        ],
        returns: [
          {
            name: "status",
            type: "string",
            text: "`ready` is usable now. `signed_out`, `expired` and `error` are site logins that need a sign-in. `needs_reauth` is an OAuth account to connect again.",
          },
          {
            name: "domains",
            type: "string[]",
            text: "Where its requests may go. Each domain covers its subdomains.",
          },
        ],
        errors: ["NOT_FOUND"],
        example: {
          path: "/connections?site=shop",
          ts: 'const logins = await weaver.connections.list({ site: "shop" });',
          response: { connections: [login] } satisfies { connections: Connection[] },
        },
      },
      {
        id: "get-connection",
        method: "GET",
        path: "/connections/:id",
        title: "Get a connection",
        text: ["One connection, with its current status."],
        access: "any",
        pathParams: [connectionId],
        errors: ["NOT_FOUND"],
        example: {
          path: `/connections/${LOGIN_ID}`,
          ts: `const login = await weaver.connections.get("${LOGIN_ID}");`,
          response: login,
        },
      },
      {
        id: "create-connection",
        method: "POST",
        path: "/connections",
        title: "Add a site login",
        text: [
          "Saves a login for a site. It starts `signed_out`: sign it in with a `repair` [connect session](#create-connect-session).",
          "OAuth accounts can't be added here, because a person has to approve them. Use an `oauth` connect session.",
        ],
        access: "personal",
        body: [
          { name: "site", type: "string", required: true, text: "The site's id or slug." },
          { name: "label", type: "string", required: true, text: "A name for the login." },
          { name: "username", type: "string", text: "The username or email to sign in with." },
          {
            name: "password",
            type: "string",
            text: "Stored encrypted. Without one, every sign-in waits for a person.",
          },
          {
            name: "totpSecret",
            type: "string",
            text: "For two-factor codes: a base32 secret or an `otpauth://` URI.",
          },
        ],
        errors: ["BAD_REQUEST", "NOT_FOUND", "NOT_CONFIGURED"],
        example: {
          body: {
            site: "shop",
            label: "Ann",
            username: "ann@example.com",
            password: "…",
          } satisfies SiteConnectionInput,
          ts: `const login = await weaver.connections.create({
  site: "shop",
  label: "Ann",
  username: "ann@example.com",
  password: process.env.SHOP_PASSWORD!,
});`,
          status: 201,
          response: { ...newLogin, hint: "ann@example.com · password saved" } satisfies Connection,
        },
      },
      {
        id: "update-connection",
        method: "PATCH",
        path: "/connections/:id",
        title: "Update a connection",
        text: [
          'Fields you leave out keep their value. An empty string (`""`) clears a username, password or TOTP secret.',
          "Changing the username signs the login out. OAuth accounts only have a `label` to change.",
        ],
        access: "personal",
        pathParams: [connectionId],
        body: [
          { name: "label", type: "string", text: "A new name. Can't be empty." },
          { name: "username", type: "string", text: "Site logins only." },
          { name: "password", type: "string", text: "Site logins only." },
          { name: "totpSecret", type: "string", text: "Site logins only." },
        ],
        errors: ["BAD_REQUEST", "NOT_FOUND"],
        example: {
          path: `/connections/${LOGIN_ID}`,
          body: { label: "Ann (work)" } satisfies ConnectionUpdate,
          ts: `await weaver.connections.update("${LOGIN_ID}", {
  label: "Ann (work)",
});`,
          response: { ...login, label: "Ann (work)" } satisfies Connection,
        },
      },
      {
        id: "delete-connection",
        method: "DELETE",
        path: "/connections/:id",
        title: "Delete a connection",
        text: [
          "Deletes the connection with its saved credentials and session. It can't be undone.",
        ],
        access: "personal",
        pathParams: [connectionId],
        errors: ["NOT_FOUND"],
        example: {
          path: `/connections/${LOGIN_ID}`,
          ts: `await weaver.connections.delete("${LOGIN_ID}");`,
          response: { ok: true },
        },
      },
      {
        id: "check-connection",
        method: "POST",
        path: "/connections/:id/check",
        title: "Check a connection",
        text: [
          "Checks now whether a site login is still signed in, and answers with the updated connection. For an OAuth account, it refreshes the access token if needed.",
          "An expired session is not an error here: read `status` in the answer.",
        ],
        access: "any",
        pathParams: [connectionId],
        errors: ["NOT_FOUND", "SIGN_IN_REQUIRED", "CONFLICT", "UPSTREAM_FAILED"],
        example: {
          path: `/connections/${LOGIN_ID}/check`,
          ts: `const { status } = await weaver.connections.check("${LOGIN_ID}");`,
          response: login,
        },
      },
      {
        id: "fetch-as-connection",
        method: "POST",
        path: "/connections/:id/fetch",
        title: "Send a request as a connection",
        text: [
          "Sends one HTTP request with the login's session or the account's access token, which you never see. It only goes to the connection's `domains`.",
          "The call answers 200 whenever the site answered: the site's own status is in the body. Requests time out after 60 seconds, and responses can be up to 10 MB.",
          "A scoped token's `maxEffect` limits the method: `GET` and `HEAD` need `read`, `DELETE` needs `destructive`, and every other method needs `write`.",
        ],
        access: "any",
        pathParams: [connectionId],
        body: [
          { name: "url", type: "string", required: true, text: "The full URL to request." },
          {
            name: "method",
            type: "string",
            text: "`GET` (default), `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` or `OPTIONS`.",
          },
          {
            name: "headers",
            type: "object",
            text: "Up to 50 headers. `Cookie`, `Host` and connection headers are dropped.",
          },
          { name: "body", type: "string", text: "The request body. Not with `GET` or `HEAD`." },
          {
            name: "bodyEncoding",
            type: '"utf8" | "base64"',
            text: "How `body` is encoded. Default `utf8`.",
          },
          {
            name: "redirect",
            type: '"follow" | "manual"',
            text: "`follow` (default) follows redirects inside the allowed domains. `manual` returns them.",
          },
        ],
        returns: [
          { name: "url", type: "string", text: "The final URL, after redirects." },
          {
            name: "bodyEncoding",
            type: '"utf8" | "base64"',
            text: "`base64` when the response isn't text.",
          },
        ],
        errors: [
          "BAD_REQUEST",
          "NOT_ALLOWED",
          "NOT_FOUND",
          "OUTSIDE_DOMAINS",
          "SIGN_IN_REQUIRED",
          "UPSTREAM_FAILED",
        ],
        example: {
          path: `/connections/${LOGIN_ID}/fetch`,
          body: { url: "https://shop.example/api/orders" } satisfies ProxyRequest,
          ts: `import { connectionFetch } from "@scrapeloom/client";

// A drop-in fetch that sends everything as the login.
const fetch = connectionFetch(weaver, "${LOGIN_ID}");
const res = await fetch("https://shop.example/api/orders");
const orders = await res.json();`,
          response: {
            status: 200,
            statusText: "OK",
            url: "https://shop.example/api/orders",
            headers: { "content-type": "application/json" },
            body: '[{"id":"A-1042","total":59.9}]',
            bodyEncoding: "utf8",
          } satisfies ProxyResponse,
        },
      },
      {
        id: "get-access-token",
        method: "POST",
        path: "/connections/:id/token",
        title: "Get an OAuth access token",
        text: [
          "A fresh access token for an OAuth account, to call the provider yourself. It is refreshed first when it's about to expire. Site logins have no token: use [fetch](#fetch-as-connection).",
          "Once you hold the token, `maxEffect` and `domains` no longer limit what it can do. Only the provider does.",
        ],
        access: "any",
        pathParams: [connectionId],
        errors: ["BAD_REQUEST", "NOT_FOUND", "UPSTREAM_FAILED"],
        example: {
          path: `/connections/${GITHUB_ID}/token`,
          ts: `const { accessToken } = await weaver.connections.token(
  "${GITHUB_ID}",
);`,
          response: {
            accessToken: "gho_…",
            tokenType: "bearer",
            expiresAt: "2026-05-04T20:00:00.000Z",
            scopes: ["repo"],
          } satisfies AccessToken,
        },
      },
    ],
  },
  {
    id: "sites",
    title: "Sites and capabilities",
    text: "A site is a website you sign in to. Its capabilities are named, tested operations, such as `orders.list`, that run as one of its logins. A scoped token sees only the sites its granted logins belong to.",
    endpoints: [
      {
        id: "list-sites",
        method: "GET",
        path: "/sites",
        title: "List sites",
        text: ["Sites with their active sign-in, capabilities and login counts."],
        access: "any",
        example: {
          ts: "const sites = await weaver.sites.list();",
          response: { sites: [site] } satisfies { sites: Site[] },
        },
      },
      {
        id: "get-site",
        method: "GET",
        path: "/sites/:site",
        title: "Get a site",
        text: ["One site, by id or slug."],
        access: "any",
        pathParams: [siteParam],
        errors: ["NOT_FOUND"],
        example: {
          path: "/sites/shop",
          ts: 'const site = await weaver.sites.get("shop");',
          response: site,
        },
      },
      {
        id: "create-site",
        method: "POST",
        path: "/sites",
        title: "Create a site",
        text: [
          "Adds a site without a sign-in or capabilities. Record and test those in Scrape Weaver, on the page at the site's `url`.",
        ],
        access: "personal",
        body: [
          { name: "name", type: "string", required: true, text: "Up to 100 characters." },
          {
            name: "startUrl",
            type: "string",
            required: true,
            text: "Where a sign-in starts.",
          },
          {
            name: "domains",
            type: "string[]",
            text: "Where its sessions may go, subdomains included. Default: the start URL's host.",
          },
          { name: "slug", type: "string", text: "A readable id. Default: made from the name." },
        ],
        errors: ["BAD_REQUEST", "CONFLICT"],
        example: {
          body: { name: "Shop", startUrl: "https://shop.example/" } satisfies SiteInput,
          ts: `const site = await weaver.sites.create({
  name: "Shop",
  startUrl: "https://shop.example/",
});`,
          status: 201,
          response: newSite,
        },
      },
      {
        id: "list-capabilities",
        method: "GET",
        path: "/sites/:site/capabilities",
        title: "List capabilities",
        text: ["The site's active capabilities, with JSON Schemas for their input and output."],
        access: "any",
        pathParams: [siteParam],
        returns: [
          {
            name: "effect",
            type: "string",
            text: "`read`, `write` or `destructive`: the most it may do on the site.",
          },
          {
            name: "kind",
            type: "string",
            text: "`http` runs on the server. `browser` needs the account's bridge to be connected.",
          },
          {
            name: "health",
            type: "string",
            text: "`degraded` when it recently stopped working as tested. `healthError` says why.",
          },
        ],
        errors: ["NOT_FOUND"],
        example: {
          path: "/sites/shop/capabilities",
          ts: 'const capabilities = await weaver.capabilities.list("shop");',
          response: { capabilities: [capability] } satisfies { capabilities: Capability[] },
        },
      },
      {
        id: "run-capability",
        method: "POST",
        path: "/sites/:site/capabilities/:key/run",
        title: "Run a capability",
        text: [
          "Runs a capability as one of the site's logins and answers with its output, checked against its schema. The call waits until the run finishes.",
          "A scoped token can only run capabilities up to its `maxEffect`.",
        ],
        access: "any",
        pathParams: [
          siteParam,
          {
            name: "key",
            type: "string",
            required: true,
            text: "The capability's key, such as `orders.list`.",
          },
        ],
        body: [
          {
            name: "connection",
            type: "string",
            required: true,
            text: "The id of a login for this site.",
          },
          { name: "input", type: "object", text: "Matches the capability's `input` schema." },
        ],
        returns: [
          { name: "output", type: "any", text: "What the capability returned." },
          {
            name: "status",
            type: "number | null",
            text: "The site's last HTTP status, for `http` capabilities.",
          },
        ],
        errors: [
          "BAD_REQUEST",
          "NOT_ALLOWED",
          "NOT_FOUND",
          "SIGN_IN_REQUIRED",
          "NO_BRIDGE",
          "CAPABILITY_FAILED",
        ],
        example: {
          path: "/sites/shop/capabilities/orders.list/run",
          body: { connection: LOGIN_ID, input: { page: 1 } } satisfies CapabilityRunInput,
          ts: `const { output } = await weaver.capabilities.run(
  "shop",
  "orders.list",
  { connection: "${LOGIN_ID}", input: { page: 1 } },
);`,
          response: {
            output: [{ id: "A-1042", total: 59.9 }],
            status: 200,
            version: 3,
            durationMs: 412,
          } satisfies CapabilityRunResult,
        },
      },
    ],
  },
  {
    id: "scrapers",
    title: "Scrapers",
    text: "Find and run the scrapers you saved in the Studio, and the ones others on this server made public.",
    endpoints: [
      {
        id: "list-scrapers",
        method: "GET",
        path: "/scrapers",
        title: "List scrapers",
        text: [
          "Your scrapers, or everyone's public ones, newest first.",
          "Results come in pages. While `nextCursor` isn't `null`, pass it as `cursor` with the same other parameters to get the next page. In TypeScript, `listAll` does this for you.",
        ],
        access: "personal",
        query: [
          {
            name: "scope",
            type: '"mine" | "public"',
            text: "`mine` (default) is your scrapers, whatever their visibility. `public` is every public scraper, yours included.",
          },
          {
            name: "visibility",
            type: "string",
            text: "Only your `private`, `unlisted` or `public` scrapers. Not with `scope=public`.",
          },
          {
            name: "q",
            type: "string",
            text: "Search the title, description, slug, host and tags.",
          },
          { name: "limit", type: "number", text: "Scrapers per page, 1 to 100. Default 50." },
          { name: "cursor", type: "string", text: "The previous page's `nextCursor`." },
        ],
        returns: [
          {
            name: "inputs",
            type: "object | null",
            text: "JSON Schema of the `inputs` to [run it](#run-scraper) with.",
          },
          {
            name: "urlPatterns",
            type: "string[]",
            text: "Page URLs it accepts as a run's `url`.",
          },
          {
            name: "lastCheck",
            type: "object | null",
            text: "The latest health check: `ok`, `degraded`, `broken`, `blocked`, `unreachable` or `invalid`.",
          },
          {
            name: "nextCursor",
            type: "string | null",
            text: "Where the next page starts. `null` on the last page.",
          },
        ],
        errors: ["BAD_REQUEST"],
        example: {
          path: "/scrapers?q=npm&limit=20",
          ts: `const { scrapers, nextCursor } = await weaver.scrapers.list({
  q: "npm",
  limit: 20,
});

// Or go through every page:
for await (const scraper of weaver.scrapers.listAll({ scope: "public" })) {
  console.log(scraper.title);
}`,
          response: { scrapers: [scraper], nextCursor: null } satisfies ScraperPage,
        },
      },
      {
        id: "run-scraper",
        method: "POST",
        path: "/scrapers/:id/run",
        title: "Run a scraper",
        text: [
          "Runs a saved scraper and waits for its data. Closing the request cancels the run.",
          "You can run your own scrapers by id or slug, and shared ones by id. Only your own can run as a `connection`: fork a shared one first.",
        ],
        access: "personal",
        pathParams: [
          { name: "id", type: "string", required: true, text: "The scraper's id, or your slug." },
        ],
        body: [
          { name: "inputs", type: "object", text: "Values for the definition's inputs." },
          {
            name: "url",
            type: "string",
            text: "A page URL, which the definition turns into inputs.",
          },
          {
            name: "connection",
            type: "string",
            text: "Run as this connection: requests to its domains carry its session or token.",
          },
        ],
        returns: [
          { name: "data", type: "any", text: "What the scraper extracted." },
          {
            name: "diagnostics",
            type: "object[]",
            text: "Warnings from the run, each with a `code` and `message`.",
          },
          { name: "requests", type: "object[]", text: "Every request the run made." },
        ],
        errors: [
          "BAD_REQUEST",
          "NOT_FOUND",
          "CONFLICT",
          "SIGN_IN_REQUIRED",
          "RATE_LIMITED",
          "UPSTREAM_FAILED",
        ],
        example: {
          path: "/scrapers/npm-package/run",
          body: { inputs: { name: "left-pad" } } satisfies ScraperRunInput,
          ts: `const { data } = await weaver.scrapers.run("npm-package", {
  inputs: { name: "left-pad" },
});`,
          response: {
            data: { name: "left-pad", version: "1.3.0", license: "WTFPL" },
            diagnostics: [],
            requests: [
              {
                method: "GET",
                url: "https://registry.npmjs.org/left-pad",
                status: 200,
                durationMs: 183,
              },
            ],
            durationMs: 201,
          } satisfies ScraperRunResult,
        },
      },
    ],
  },
  {
    id: "oauth-apps",
    title: "OAuth apps",
    text: "The OAuth clients that accounts are connected with. You add and change them in Settings › OAuth apps; the API only reads them, and never returns the client secret.",
    endpoints: [
      {
        id: "list-oauth-apps",
        method: "GET",
        path: "/oauth-apps",
        title: "List OAuth apps",
        text: ["All your OAuth apps."],
        access: "personal",
        example: {
          ts: "const apps = await weaver.oauthApps.list();",
          response: { apps: [oauthApp] } satisfies { apps: OAuthApp[] },
        },
      },
      {
        id: "get-oauth-app",
        method: "GET",
        path: "/oauth-apps/:app",
        title: "Get an OAuth app",
        text: ["One OAuth app, by id or slug."],
        access: "personal",
        pathParams: [
          { name: "app", type: "string", required: true, text: "The app's id or slug." },
        ],
        errors: ["NOT_FOUND"],
        example: {
          path: "/oauth-apps/github",
          ts: 'const app = await weaver.oauthApps.get("github");',
          response: oauthApp,
        },
      },
    ],
  },
  {
    id: "connect-sessions",
    title: "Connect sessions",
    text: "Hand a person to Scrape Weaver to pair your app, pick or add accounts, or sign one in again. Create a session, send the person to its `url`, and poll until it settles. Passwords and client secrets are only typed into Scrape Weaver.",
    endpoints: [
      {
        id: "create-connect-session",
        method: "POST",
        path: "/connect-sessions",
        title: "Create a connect session",
        text: [
          "Without a token, this pairs your app: the person who approves it gives your app a scoped token. Show them the `code`, so they can tell the request is yours. A pairing lasts 10 minutes, and each client address can only start a few at a time.",
          "With a token, `want` says what the person should do, and the session lasts 30 minutes. Connections a scoped token's session adds or picks join its grant.",
        ],
        access: "optional",
        body: [
          {
            name: "client",
            type: "{ name, detail? }",
            text: "Your app, as shown to the person. Required when pairing.",
          },
          {
            name: "want",
            type: "object",
            text: "What the person should do. Required with a token, optional when pairing. Its `kind` is `oauth`, `site` or `repair`.",
          },
          {
            name: 'want.kind: "oauth"',
            type: "{ app?, label?, suggest? }",
            text: "Pick or connect OAuth accounts. `suggest` prefills a new OAuth app.",
          },
          {
            name: 'want.kind: "site"',
            type: "{ site?, suggest? }",
            text: "Pick or add a site's logins. `suggest` prefills a new site.",
          },
          {
            name: 'want.kind: "repair"',
            type: "{ connection, mode? }",
            text: "Sign a login in again, or authorize an OAuth account again. `mode` is `auto` (default) or `manual`. Not when pairing.",
          },
          {
            name: "maxEffect",
            type: "string",
            text: "Pairing only: the most your app asks to do, `read`, `write` (default) or `destructive`.",
          },
        ],
        returns: [
          {
            name: "pollToken",
            type: "string | null",
            text: "Pairing only: use it as the bearer token to poll or cancel this session.",
          },
        ],
        errors: ["BAD_REQUEST", "NOT_FOUND", "RATE_LIMITED", "NOT_CONFIGURED"],
        example: {
          body: {
            client: { name: "My app", detail: "Acme workspace" },
          } satisfies ConnectSessionInput,
          ts: `const anonymous = createWeaverClient({ url: "${EXAMPLE_ORIGIN}" });
const pairing = await anonymous.connectSessions.create({
  client: { name: "My app", detail: "Acme workspace" },
});
// Send the person to pairing.url, and show pairing.code.`,
          status: 201,
          response: pairing,
        },
      },
      {
        id: "get-connect-session",
        method: "GET",
        path: "/connect-sessions/:id",
        title: "Poll a connect session",
        text: [
          "The session now, or with `wait`, as soon as it changes. Keep polling while `status` is `pending`, `working` or `waiting`.",
          "When a pairing completes, the new token is in one answer only. Store it then.",
        ],
        access: "session",
        pathParams: [sessionId],
        query: [
          {
            name: "wait",
            type: "number",
            text: "Seconds to wait for a change before answering, up to 25. Default 0.",
          },
        ],
        returns: [
          {
            name: "status",
            type: "string",
            text: "Unsettled: `pending`, `working`, or `waiting` (see `waitingFor`). Settled: `completed`, `declined`, `failed` (see `error`), `expired` or `cancelled`.",
          },
          {
            name: "token",
            type: "string | null",
            text: "Pairing only: your app's new API token, once.",
          },
          {
            name: "connections",
            type: "Connection[]",
            text: "When completed: the accounts that were picked, added or repaired.",
          },
        ],
        errors: ["NOT_FOUND"],
        example: {
          path: `/connect-sessions/${SESSION_ID}?wait=20`,
          ts: `const session = await anonymous.connectSessions.get(pairing.id, {
  wait: 20,
  pollToken: pairing.pollToken!,
});
if (session.token) await saveSecret(session.token);`,
          response: {
            ...pendingSession,
            status: "completed",
            connections: [login],
            token: "swk_…",
            user: { id: "u4DqXs9LbN7eWc2F", name: "Ann", email: "ann@example.com" },
          } satisfies ConnectSession,
        },
      },
      {
        id: "cancel-connect-session",
        method: "DELETE",
        path: "/connect-sessions/:id",
        title: "Cancel a connect session",
        text: [
          "Cancels an unsettled session. Cancelling a completed pairing before you collected its token revokes that token.",
        ],
        access: "session",
        pathParams: [sessionId],
        errors: ["NOT_FOUND"],
        example: {
          path: `/connect-sessions/${SESSION_ID}`,
          ts: `await anonymous.connectSessions.cancel(pairing.id, {
  pollToken: pairing.pollToken!,
});`,
          response: { ...pendingSession, status: "cancelled" } satisfies ConnectSession,
        },
      },
    ],
  },
  {
    id: "grant",
    title: "Grant",
    text: "For paired apps: give back access you no longer need. The person can do the same under Settings › Connected apps.",
    endpoints: [
      {
        id: "release-connection",
        method: "DELETE",
        path: "/grant/connections/:id",
        title: "Release a connection",
        text: ["Removes one connection from the token's grant. The connection itself stays."],
        access: "scoped",
        pathParams: [connectionId],
        errors: ["NOT_FOUND"],
        example: {
          path: `/grant/connections/${LOGIN_ID}`,
          ts: `await weaver.grant.release("${LOGIN_ID}");`,
          response: { ok: true },
        },
      },
      {
        id: "revoke-grant",
        method: "DELETE",
        path: "/grant",
        title: "Unpair",
        text: ["Revokes the token making the call. It stops working at once."],
        access: "scoped",
        example: {
          ts: "await weaver.grant.revoke();",
          response: { ok: true },
        },
      },
    ],
  },
];

/** Every error code, with the statuses it comes with. */
export const API_ERRORS: Record<WeaverErrorCode, { status: string; text: string }> = {
  BAD_REQUEST: {
    status: "400, 413",
    text: "The request is invalid; `issues` lists what's wrong when it's a field. 413: the body is over 16 MB.",
  },
  UNAUTHENTICATED: {
    status: "401",
    text: "The token is missing, unknown, revoked or expired, or its user lost access. Make a new token, or pair again.",
  },
  NOT_ALLOWED: {
    status: "403",
    text: "This kind of token can't do that, or it exceeds its `maxEffect`.",
  },
  NOT_FOUND: { status: "404", text: "It doesn't exist, or it's outside a scoped token's grant." },
  CONFLICT: { status: "409", text: "It can't be done in the current state; `message` says why." },
  SIGN_IN_REQUIRED: {
    status: "409",
    text: "The login has no usable session. Sign it in with a `repair` connect session.",
  },
  NO_BRIDGE: {
    status: "409",
    text: "It needs a browser, and the account's bridge isn't connected.",
  },
  CAPABILITY_FAILED: {
    status: "422, 502",
    text: "The capability ran and failed; `reason` says at which point. 502: the site failed or couldn't be reached.",
  },
  OUTSIDE_DOMAINS: { status: "400", text: "The URL is outside the connection's domains." },
  UPSTREAM_FAILED: {
    status: "502, 409",
    text: "The site or OAuth provider failed or couldn't be reached. 409: an OAuth account must be connected again.",
  },
  RATE_LIMITED: {
    status: "429, 503",
    text: "Too many requests or runs at once, or the server is busy. Try again later.",
  },
  NOT_CONFIGURED: { status: "503", text: "This server isn't set up for it." },
  INTERNAL: { status: "500, 503", text: "Something went wrong on the server." },
};

/** The endpoint as a curl command. */
export function curlExample(endpoint: ApiEndpoint): string {
  const { method, access, example } = endpoint;
  const url = `${EXAMPLE_ORIGIN}/api/v1${example.path ?? endpoint.path}`;
  const lines = [
    `curl ${method === "GET" ? "" : `-X ${method} `}"${url}"`,
    ...(access === "optional"
      ? []
      : [
          `-H "Authorization: Bearer ${access === "session" ? "$POLL_TOKEN" : "$SCRAPE_WEAVER_TOKEN"}"`,
        ]),
  ];
  if (example.body !== undefined) {
    lines.push(`-H "Content-Type: application/json"`);
    lines.push(`-d '${JSON.stringify(example.body, null, 2)}'`);
  }
  return lines.join(" \\\n  ");
}
