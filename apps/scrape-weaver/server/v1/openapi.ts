/**
 * `/api/v1/openapi.json`: the public API as an OpenAPI 3.1 document. Paths, texts and examples
 * come from the reference (`reference.ts`), request schemas from the validators the routes use,
 * and response schemas from here, checked against `@scrapeloom/client`'s types.
 */
import type * as Api from "@scrapeloom/client";
import { z } from "zod";
import {
  connectionFilter,
  connectionUpdate,
  proxyRequestInput,
  siteConnectionInput,
} from "../connections/routes.ts";
import { capabilityRunInput } from "../sites/routes.ts";
import { appOrigin } from "../urls.ts";
import { connectSessionInput, connectSessionQuery } from "./connect-sessions.ts";
import {
  API_ERRORS,
  API_GROUPS,
  type ApiEndpoint,
  type ApiField,
  EXAMPLE_ORIGIN,
} from "./reference.ts";
import { scraperListInput, scraperRunInput } from "./scrapers.ts";
import { siteInput } from "./sites.ts";

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

/** Accepts a schema only when it describes exactly `T`: same fields, same types. */
const exactly =
  <T>() =>
  <S extends z.ZodType<T>>(
    schema: S &
      ([T] extends [z.output<S>]
        ? [keyof T] extends [keyof z.output<S>]
          ? unknown
          : never
        : never),
  ): S =>
    schema;

const time = z.iso.datetime();
const jsonObject = z.record(z.string(), z.unknown());
const jsonSchema = jsonObject.describe("A JSON Schema");
const strings = z.array(z.string());
const effect = z.enum(["read", "write", "destructive"]);
const ref = z.object({ id: z.string(), slug: z.string(), name: z.string() });

const User = exactly<Api.WeaverUser>()(
  z.object({ id: z.string(), name: z.string(), email: z.string() }),
);
const Me = exactly<Api.Me>()(
  z.object({
    user: User,
    token: z
      .object({
        id: z.string(),
        name: z.string(),
        scope: z
          .object({
            client: z.object({ name: z.string(), detail: z.string().nullable() }),
            connections: strings.describe("Ids of the connections in the grant"),
            maxEffect: effect,
          })
          .nullable()
          .describe("Null for a personal token"),
      })
      .nullable()
      .describe("Null when signed in with a browser session"),
  }),
);
const Connection = exactly<Api.Connection>()(
  z.object({
    id: z.string(),
    kind: z.enum(["site", "oauth"]),
    label: z.string(),
    site: ref.nullable().describe("Site logins only"),
    app: ref.nullable().describe("OAuth accounts only"),
    status: z
      .enum(["ready", "signed_out", "expired", "error", "needs_reauth"])
      .describe("Only `ready` is usable now"),
    statusDetail: z.string().nullable().describe("Why it isn't ready"),
    hint: z.string().describe("What's stored, without secrets"),
    scopes: strings,
    expiresAt: time.nullable(),
    session: z
      .object({
        status: z.enum(["authenticated", "expired", "error"]),
        authenticatedAt: time,
        checkedAt: time.nullable(),
        checkError: z.string().nullable(),
        expiresAt: time.nullable(),
      })
      .nullable(),
    domains: strings.describe("Where its requests may go, subdomains included"),
    url: z.string().describe("Its page in Scrape Weaver"),
    createdAt: time,
    updatedAt: time,
  }),
);
const Capability = exactly<Api.Capability>()(
  z.object({
    key: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    effect,
    kind: z
      .enum(["http", "browser"])
      .describe("`browser` needs the account's bridge to be connected"),
    input: jsonSchema,
    output: jsonSchema,
    version: z.int(),
    health: z.enum(["ok", "degraded"]),
    healthError: z.string().nullable(),
  }),
);
const Site = exactly<Api.Site>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    startUrl: z.string(),
    domains: strings.describe("Where its sessions may go, subdomains included"),
    signIn: z
      .object({ version: z.int(), strategy: z.enum(["form", "manual"]) })
      .nullable()
      .describe("Null until a sign-in is active"),
    capabilities: z.array(Capability).describe("Active capabilities only"),
    connections: z.object({ total: z.int(), ready: z.int(), expired: z.int() }),
    url: z.string().describe("Its page in Scrape Weaver"),
    createdAt: time,
    updatedAt: time,
  }),
);
const OAuthApp = exactly<Api.OAuthApp>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    clientId: z.string(),
    hasClientSecret: z.boolean(),
    authorizationUrl: z.string(),
    tokenUrl: z.string(),
    scopes: strings,
    authParams: z.record(z.string(), z.string()),
    apiDomains: strings.describe("Where its tokens may be sent, subdomains included"),
    redirectUri: z.string(),
    connectionCount: z.int(),
    createdAt: time,
    updatedAt: time,
  }),
);
const AccessToken = exactly<Api.AccessToken>()(
  z.object({
    accessToken: z.string(),
    tokenType: z.literal("bearer"),
    expiresAt: time.nullable(),
    scopes: strings,
  }),
);
const ProxyResponse = exactly<Api.ProxyResponse>()(
  z.object({
    status: z.int(),
    statusText: z.string(),
    url: z.string().describe("The final URL, after redirects"),
    headers: z.record(z.string(), z.string()),
    body: z.string(),
    bodyEncoding: z.enum(["utf8", "base64"]),
  }),
);
const CapabilityRunResult = exactly<Api.CapabilityRunResult>()(
  z.object({
    output: z.unknown(),
    status: z.int().nullable().describe("The site's last HTTP status"),
    version: z.int(),
    durationMs: z.number(),
  }),
);
const SavedScraper = exactly<Api.SavedScraper>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    description: z.string(),
    visibility: z.enum(["private", "unlisted", "public"]),
    owner: z.object({ id: z.string(), name: z.string() }),
    mine: z.boolean(),
    inputs: jsonSchema.nullable().describe("JSON Schema of the inputs a run takes"),
    urlPatterns: strings.describe("Page URLs it accepts as a run's `url`"),
    sourceHost: z.string().nullable(),
    tags: strings,
    revision: z.int(),
    lastCheck: z
      .object({
        status: z.enum(["ok", "degraded", "broken", "blocked", "unreachable", "invalid"]),
        at: time,
      })
      .nullable(),
    url: z.string().describe("Its page in Scrape Weaver"),
    createdAt: time,
    updatedAt: time,
  }),
);
const ScraperPage = exactly<Api.ScraperPage>()(
  z.object({
    scrapers: z.array(SavedScraper),
    nextCursor: z.string().nullable().describe("Null on the last page"),
  }),
);
const ScraperRunResult = exactly<Api.ScraperRunResult>()(
  z.object({
    data: z.unknown(),
    diagnostics: z.array(
      z.object({
        level: z.string(),
        code: z.string(),
        message: z.string(),
        path: z.string().optional(),
        url: z.string().optional(),
      }),
    ),
    requests: z.array(
      z.object({
        method: z.string(),
        url: z.string(),
        status: z.int().optional(),
        durationMs: z.number(),
        error: z.string().optional(),
      }),
    ),
    durationMs: z.number(),
  }),
);
const connectSession = {
  id: z.string(),
  kind: z.enum(["pair", "oauth", "site", "repair"]),
  status: z.enum([
    "pending",
    "working",
    "waiting",
    "completed",
    "declined",
    "failed",
    "expired",
    "cancelled",
  ]),
  url: z.string().describe("Send the person here"),
  code: z.string().describe("Show it to the person, to compare with the page"),
  waitingFor: z.string().nullable(),
  error: z.string().nullable(),
  connections: z.array(Connection),
  token: z.string().nullable().describe("Pairing: the new API token, in one answer only"),
  user: User.nullable(),
  expiresAt: time,
  createdAt: time,
};
const ConnectSession = exactly<Api.ConnectSession>()(z.object(connectSession));
const ConnectSessionCreated = exactly<Api.ConnectSessionCreated>()(
  z.object({
    ...connectSession,
    pollToken: z
      .string()
      .nullable()
      .describe("Pairing: the bearer token to poll or cancel this session with"),
  }),
);
const Ok = z.object({ ok: z.literal(true) });
const ErrorBody = exactly<Api.ErrorBody>()(
  z.object({
    error: z.object({
      code: z.enum(Object.keys(API_ERRORS) as [Api.WeaverErrorCode, ...Api.WeaverErrorCode[]]),
      message: z.string(),
      reason: z.string().optional(),
      retryable: z.boolean().optional().describe("Trying again later may work"),
      status: z.int().optional().describe("The site's status, when it answered"),
      issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    }),
  }),
);

/** The document's named schemas (`#/components/schemas/…`). */
const COMPONENTS = {
  User,
  Me,
  Connection,
  Capability,
  CapabilityRunResult,
  Site,
  OAuthApp,
  AccessToken,
  ProxyResponse,
  SavedScraper,
  ScraperPage,
  ScraperRunResult,
  ConnectSession,
  ConnectSessionCreated,
  Ok,
  Error: ErrorBody,
};

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export interface OperationSchemas {
  query?: z.ZodType;
  body?: z.ZodType;
  response: z.ZodType;
}

/** The schemas of each endpoint, by its id in the reference. */
export const OPERATIONS: Record<string, OperationSchemas> = {
  "get-me": { response: Me },
  "list-connections": {
    query: connectionFilter,
    response: z.object({ connections: z.array(Connection) }),
  },
  "get-connection": { response: Connection },
  "create-connection": { body: siteConnectionInput, response: Connection },
  "update-connection": { body: connectionUpdate, response: Connection },
  "delete-connection": { response: Ok },
  "check-connection": { response: Connection },
  "fetch-as-connection": { body: proxyRequestInput, response: ProxyResponse },
  "get-access-token": { response: AccessToken },
  "list-sites": { response: z.object({ sites: z.array(Site) }) },
  "get-site": { response: Site },
  "create-site": { body: siteInput, response: Site },
  "list-capabilities": { response: z.object({ capabilities: z.array(Capability) }) },
  "run-capability": { body: capabilityRunInput, response: CapabilityRunResult },
  "list-scrapers": { query: scraperListInput, response: ScraperPage },
  "run-scraper": { body: scraperRunInput, response: ScraperRunResult },
  "list-oauth-apps": { response: z.object({ apps: z.array(OAuthApp) }) },
  "get-oauth-app": { response: OAuthApp },
  "create-connect-session": { body: connectSessionInput, response: ConnectSessionCreated },
  "get-connect-session": { query: connectSessionQuery, response: ConnectSession },
  "cancel-connect-session": { response: ConnectSession },
  "release-connection": { response: Ok },
  "revoke-grant": { response: Ok },
};

interface ObjectSchema {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  [key: string]: unknown;
}

/** A request schema as JSON Schema: what a caller may send. */
export function requestSchema(schema: z.ZodType): ObjectSchema {
  const { $schema: _, ...json } = z.toJSONSchema(schema, { io: "input" });
  return json as ObjectSchema;
}

const components = z.registry<{ id: string }>();
for (const [id, schema] of Object.entries(COMPONENTS)) components.add(schema, { id });

/** A response schema, with `$ref`s to the named ones. New fields may be added to any object. */
const responseOptions = {
  metadata: components,
  uri: (id: string) => `#/components/schemas/${id}`,
  override: ({ jsonSchema }: { jsonSchema: Record<string, unknown> }) => {
    if (jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
  },
};

function componentSchemas(): Record<string, unknown> {
  const { schemas } = z.toJSONSchema(components, responseOptions);
  return Object.fromEntries(
    Object.entries(schemas).map(([id, { $schema: _s, $id: _i, id: _d, ...schema }]) => [
      id,
      schema,
    ]),
  );
}

function responseSchema(schema: z.ZodType): Record<string, unknown> {
  const id = components.get(schema)?.id;
  if (id) return { $ref: `#/components/schemas/${id}` };
  // The lists: `{name: Resource[]}`.
  const shape = (schema as z.ZodObject).shape as Record<string, z.ZodArray<z.ZodType>>;
  return {
    type: "object",
    properties: Object.fromEntries(
      Object.entries(shape).map(([name, list]) => [
        name,
        { type: "array", items: responseSchema(list.element) },
      ]),
    ),
    required: Object.keys(shape),
  };
}

const TOKENS: Record<ApiEndpoint["access"], { text: string | null; security: object[] }> = {
  any: { text: null, security: [{ apiToken: [] }] },
  personal: { text: "Personal tokens only.", security: [{ apiToken: [] }] },
  scoped: { text: "Scoped tokens only.", security: [{ apiToken: [] }] },
  optional: { text: "Works without a token, to pair an app.", security: [{}, { apiToken: [] }] },
  session: {
    text: "Takes the API token that created the session, or a pairing's poll token.",
    security: [{ apiToken: [] }, { pollToken: [] }],
  },
};

/** Error answers by status, each listing its codes. */
function errorResponses(endpoint: ApiEndpoint): Record<string, object> {
  const codes = new Set<Api.WeaverErrorCode>(["UNAUTHENTICATED", ...(endpoint.errors ?? [])]);
  if (endpoint.access === "personal" || endpoint.access === "scoped") codes.add("NOT_ALLOWED");
  const byStatus: Record<string, string[]> = {};
  for (const code of codes) {
    for (const status of API_ERRORS[code].status.split(", ")) {
      // Too large a body needs a body.
      if (status === "413" && !endpoint.body) continue;
      (byStatus[status] ??= []).push(`\`${code}\`: ${API_ERRORS[code].text}`);
    }
  }
  const answer = (description: string) => ({
    description,
    content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
  });
  return {
    ...Object.fromEntries(
      Object.entries(byStatus).map(([status, texts]) => [status, answer(texts.join("\n\n"))]),
    ),
    default: answer("Any other error."),
  };
}

function operation(endpoint: ApiEndpoint, tag: string) {
  const schemas = OPERATIONS[endpoint.id];
  if (!schemas) throw new Error(`No schemas for ${endpoint.id}`);
  const { example, access } = endpoint;

  const parameters: object[] = (endpoint.pathParams ?? []).map((field) => ({
    name: field.name,
    in: "path",
    required: true,
    description: field.text,
    schema: { type: "string" },
  }));
  if (schemas.query) {
    const query = requestSchema(schemas.query);
    for (const [name, schema] of Object.entries(query.properties ?? {})) {
      parameters.push({
        name,
        in: "query",
        required: query.required?.includes(name) ?? false,
        description: textOf(endpoint.query, name),
        schema,
      });
    }
  }

  let requestBody: object | undefined;
  if (schemas.body) {
    const schema = requestSchema(schemas.body);
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      property.description = textOf(endpoint.body, name);
    }
    requestBody = {
      required: true,
      content: { "application/json": { schema, example: example.body } },
    };
  }

  return {
    operationId: endpoint.id.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()),
    tags: [tag],
    summary: endpoint.title,
    description: [...endpoint.text, TOKENS[access].text].filter(Boolean).join("\n\n"),
    externalDocs: { url: `${EXAMPLE_ORIGIN}/docs/api#${endpoint.id}` },
    security: TOKENS[access].security,
    ...(parameters.length ? { parameters } : {}),
    ...(requestBody ? { requestBody } : {}),
    responses: {
      [example.status ?? 200]: {
        description: "Success",
        content: {
          "application/json": {
            schema: responseSchema(schemas.response),
            example: example.response,
          },
        },
      },
      ...errorResponses(endpoint),
    },
  };
}

const textOf = (fields: ApiField[] | undefined, name: string) =>
  fields?.find((field) => field.name === name)?.text;

function build(): string {
  const paths: Record<string, Record<string, object>> = {};
  for (const group of API_GROUPS) {
    for (const endpoint of group.endpoints) {
      const path = endpoint.path.replace(/:(\w+)/g, "{$1}");
      (paths[path] ??= {})[endpoint.method.toLowerCase()] = operation(endpoint, group.title);
    }
  }
  const document = {
    openapi: "3.1.0",
    info: {
      title: "Scrape Weaver API",
      version: "1",
      description:
        "Run your saved scrapers and site capabilities, and make requests as your connected accounts.",
    },
    externalDocs: { description: "API reference", url: `${EXAMPLE_ORIGIN}/docs/api` },
    servers: [{ url: `${EXAMPLE_ORIGIN}/api/v1` }],
    tags: API_GROUPS.map((group) => ({ name: group.title, description: group.text })),
    paths,
    components: {
      schemas: componentSchemas(),
      securitySchemes: {
        apiToken: {
          type: "http",
          scheme: "bearer",
          description: "A personal or scoped API token (`swk_…`).",
        },
        pollToken: {
          type: "http",
          scheme: "bearer",
          description: "A pairing's poll token (`swp_…`): it only reads and cancels its session.",
        },
      },
    },
  };
  // Links between endpoints lead to the reference page.
  return JSON.stringify(document).replaceAll("](#", `](${EXAMPLE_ORIGIN}/docs/api#`);
}

let built: string | undefined;

/** The document as JSON, with this server's address. */
export function openApiJson(requestUrl?: string): string {
  built ??= build();
  return built.replaceAll(EXAMPLE_ORIGIN, appOrigin(requestUrl));
}
