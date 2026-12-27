/**
 * Test helpers: users, tokens, sites and sessions in the test's in-memory database, and a
 * `fetch` stub. Every test file gets its own database (`SCRAPE_WEAVER_DATABASE=:memory:`).
 */
import type { SessionState, StorageCookie } from "@scrapeloom/sites";
import { vi } from "vite-plus/test";
import app from "../server/app.ts";
import { auth, ensureSchema } from "../server/auth.ts";
import { db } from "../server/db/database.ts";
import type { ConnectionRow } from "../server/db/schema.ts";
import { newId } from "../server/ids.ts";
import { saveSession } from "../server/sites/sessions.ts";
import { createToken } from "../server/tokens/store.ts";

// `vite.config.ts` sets the test environment: an in-memory database, a secrets key,
// BETTER_AUTH_URL=https://weaver.test and an access list of @example.com.

let n = 0;

export async function makeUser(email = `user${++n}-${Date.now()}@example.com`) {
  await ensureSchema();
  const { user } = await auth.api.signUpEmail({
    body: { email, password: "correct horse battery staple", name: `User ${n}` },
  });
  return user;
}

/** A signed-in cookie for the internal API. */
export async function sessionCookie(email: string): Promise<string> {
  const res = await auth.api.signInEmail({
    body: { email, password: "correct horse battery staple" },
    asResponse: true,
  });
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

export async function apiToken(userId: string, expiresInDays?: number): Promise<string> {
  return (await createToken(userId, { kind: "api", name: "test", expiresInDays })).token;
}

/** Calls the app with a bearer token (or none), a JSON body, and returns status + JSON. */
export async function call(
  path: string,
  init: {
    method?: string;
    token?: string | null;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await app.request(`https://weaver.test${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: "manual",
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON.
  }
  return { status: res.status, body, headers: res.headers };
}

/** A site, inserted directly (the sites module owns creating them through the API). */
export async function makeSite(ownerId: string, domains = ["shop.example"], slug = "shop") {
  const now = Date.now();
  const row = {
    id: newId(),
    ownerId,
    slug,
    name: "Shop",
    startUrl: `https://${domains[0]}/`,
    domains: JSON.stringify(domains),
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("site").values(row).execute();
  return row;
}

/** Activates a sign-in definition for a site (an HTTP check against `/account` by default). */
export async function activateSignIn(
  siteId: string,
  check: Record<string, unknown> = {
    mode: "http",
    url: "https://shop.example/account",
    pattern: "sign out",
  },
  headers?: { name: string; value: string }[],
) {
  const now = Date.now();
  const definition = {
    version: 1,
    strategy: "manual",
    loginUrl: "https://shop.example/login",
    steps: [],
    success: { pattern: "sign out" },
    check,
    ...(headers ? { headers } : {}),
  };
  const row = {
    id: newId(),
    siteId,
    version: 1,
    status: "active" as const,
    definition: JSON.stringify(definition),
    source: "manual" as const,
    note: null,
    aiGenerationId: null,
    testedAt: now,
    testRunId: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("siteSignInVersion").values(row).execute();
  return row;
}

export function cookie(name: string, value: string, domain = "shop.example"): StorageCookie {
  return {
    name,
    value,
    domain,
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
  };
}

/** Stores a signed-in session for a connection. */
export async function signIn(connection: ConnectionRow, cookies: StorageCookie[]) {
  const state: SessionState = {
    storageState: { cookies, origins: [] },
    userAgent: "TestBrowser/1.0",
  };
  return saveSession({ connection, state, signInVersionId: null });
}

export async function connectionRow(id: string): Promise<ConnectionRow> {
  return db.selectFrom("connection").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
}

export interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
}

/**
 * Stubs `globalThis.fetch`: `routes` maps a URL (exact, or a prefix ending in `*`) to a
 * response maker. Records every request in `seen`. Unknown URLs answer 404.
 */
export function stubFetch(routes: Record<string, (req: Seen) => Response | Promise<Response>>) {
  const seen: Seen[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const request = input instanceof Request ? input : null;
    const headers = new Headers(request?.headers ?? init.headers);
    const method = (request?.method ?? init.method ?? "GET").toUpperCase();
    const raw = request ? await request.clone().text() : init.body;
    const body =
      raw === undefined || raw === null
        ? null
        : typeof raw === "string"
          ? raw
          : raw instanceof URLSearchParams
            ? raw.toString()
            : raw instanceof Uint8Array
              ? Buffer.from(raw).toString("utf8")
              : "[stream]";
    const req = { url, method, headers, body };
    seen.push(req);
    const route =
      routes[url] ??
      Object.entries(routes).find(([k]) => k.endsWith("*") && url.startsWith(k.slice(0, -1)))?.[1];
    return route ? route(req) : new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return { seen, fn };
}
