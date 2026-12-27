import type {
  Connection,
  ConnectionKind,
  ConnectionStatus,
  ConnectionUpdate,
  OAuthApp,
} from "@scrapeloom/client";
import type { ConnectInput, ConnectStarted, OAuthAppInput } from "../../server/types.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { request } from "../api.ts";
import { timeAgo } from "./scrapers.ts";

const enc = encodeURIComponent;

// ---- Connections (`/api/connections`) ---------------------------------------

export interface ConnectionFilter {
  site?: string;
  app?: string;
  kind?: ConnectionKind;
}

/** What a check found, when the connection is a site login. */
export interface ConnectionCheck {
  outcome: "authenticated" | "expired" | "inconclusive";
  detail: string;
  mode: "http" | "browser";
  checkedAt: number;
  status: "authenticated" | "expired" | "error";
}

function query(filter: ConnectionFilter): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) if (value) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const listConnections = (filter: ConnectionFilter = {}, signal?: AbortSignal) =>
  request<{ connections: Connection[] }>(
    "GET",
    `connections${query(filter)}`,
    undefined,
    signal,
  ).then((r) => r.connections);

export const getConnection = (id: string, signal?: AbortSignal) =>
  request<{ connection: Connection }>("GET", `connections/${enc(id)}`, undefined, signal).then(
    (r) => r.connection,
  );

/** Changes a connection. Omitted fields keep their value; `""` clears one. */
export const updateConnection = (id: string, body: ConnectionUpdate) =>
  request<{ connection: Connection }>("PATCH", `connections/${enc(id)}`, body).then(
    (r) => r.connection,
  );

export const deleteConnection = (id: string) => request<object>("DELETE", `connections/${enc(id)}`);

export const checkConnection = (id: string) =>
  request<{ connection: Connection; check: ConnectionCheck | null }>(
    "POST",
    `connections/${enc(id)}/check`,
  );

/** Forgets a site login's session; the login itself stays. */
export const signOutConnection = (id: string) =>
  request<{ connection: Connection }>("POST", `connections/${enc(id)}/sign-out`).then(
    (r) => r.connection,
  );

export function useConnections(filter: ConnectionFilter = {}) {
  return useQuery({
    queryKey: ["connections", "list", filter],
    queryFn: ({ signal }) => listConnections(filter, signal),
  });
}

export function useConnection(id: string) {
  return useQuery({
    queryKey: ["connections", "detail", id],
    queryFn: ({ signal }) => getConnection(id, signal),
  });
}

/** Refreshes connection lists and details, and OAuth apps (they count connections). */
export function useInvalidateConnections() {
  const client = useQueryClient();
  return async () => {
    await client.invalidateQueries({ queryKey: ["connections"] });
    await client.invalidateQueries({ queryKey: ["oauth-apps"] });
  };
}

export const CONNECTION_STATUS: Record<ConnectionStatus, { label: string; hint: string }> = {
  ready: { label: "ready", hint: "Usable now" },
  signed_out: { label: "signed out", hint: "Not signed in yet: sign in from the site's page" },
  expired: { label: "expired", hint: "The session expired: sign in again" },
  error: { label: "error", hint: "Signed in, but the session never passed its check" },
  needs_reauth: {
    label: "needs reconnect",
    hint: "The provider refused to refresh the token: connect the account again",
  },
};

// ---- OAuth apps (`/api/oauth-apps`) -----------------------------------------

export const listOAuthApps = (signal?: AbortSignal) =>
  request<{ apps: OAuthApp[] }>("GET", "oauth-apps", undefined, signal).then((r) => r.apps);

export const createOAuthApp = (body: OAuthAppInput) =>
  request<{ app: OAuthApp }>("POST", "oauth-apps", body).then((r) => r.app);

export const updateOAuthApp = (id: string, body: Partial<OAuthAppInput>) =>
  request<{ app: OAuthApp }>("PATCH", `oauth-apps/${enc(id)}`, body).then((r) => r.app);

/** Deletes the app and every account connected with it. */
export const deleteOAuthApp = (id: string) => request<object>("DELETE", `oauth-apps/${enc(id)}`);

/** Starts connecting an account: send the browser to the returned `url`. */
export const startConnect = (app: string, body: ConnectInput) =>
  request<ConnectStarted & { ok: true }>("POST", `oauth-apps/${enc(app)}/connect`, body).then(
    ({ ok: _ok, ...started }) => started as ConnectStarted,
  );

export function useOAuthApps() {
  return useQuery({
    queryKey: ["oauth-apps"],
    queryFn: ({ signal }) => listOAuthApps(signal),
  });
}

/** The callback every OAuth app registers with its provider (also on each app as `redirectUri`). */
export function oauthCallbackUrl(): string {
  return `${window.location.origin}/api/oauth/callback`;
}

/** An ISO timestamp as "3 min ago" / "in 2 d", or a dash. */
export function isoAgo(iso: string | null | undefined): string {
  return iso ? timeAgo(Date.parse(iso)) : "—";
}
