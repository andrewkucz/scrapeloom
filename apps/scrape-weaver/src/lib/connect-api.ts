import type { CapabilityEffect, ConnectSessionStatus } from "@scrapeloom/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ConnectApproval,
  ConnectOAuthStart,
  ConnectPage,
  ConnectSignIn,
  GrantInfo,
  GrantUpdate,
} from "../../server/connect/types.ts";
import { request } from "../api.ts";

const enc = encodeURIComponent;
const session = (id: string, rest = "") => `connect-sessions/${enc(id)}${rest}`;

// ---- Connect sessions (`/api/connect-sessions/:id`) --------------------------

export const getConnectPage = (id: string, signal?: AbortSignal) =>
  request<{ session: ConnectPage }>("GET", session(id), undefined, signal).then((r) => r.session);

/** Allows the app what was picked: the session completes. */
export const approveConnect = (id: string, body: ConnectApproval) =>
  request<{ session: ConnectPage }>("POST", session(id, "/approve"), body).then((r) => r.session);

export const declineConnect = (id: string) =>
  request<{ session: ConnectPage }>("POST", session(id, "/decline")).then((r) => r.session);

/** The provider's URL, to connect a new account or authorize one again: send the browser there. */
export const startConnectOAuth = (id: string, body: ConnectOAuthStart) =>
  request<{ url: string; expiresAt: string }>("POST", session(id, "/oauth"), body);

/** A repair's sign-in, again (or by hand). */
export const startConnectSignIn = (id: string, body: ConnectSignIn = {}) =>
  request<{ session: ConnectPage }>("POST", session(id, "/sign-in"), body).then((r) => r.session);

const SETTLED: ReadonlySet<ConnectSessionStatus> = new Set([
  "completed",
  "declined",
  "failed",
  "expired",
  "cancelled",
]);

export const isSettledStatus = (status: ConnectSessionStatus) => SETTLED.has(status);

/**
 * A connect session as the page shows it. Polled: quickly while a sign-in runs, slowly while it
 * waits for the person (so a cancel or expiry from the app shows up), not at all once settled.
 */
export function useConnectPage(id: string) {
  return useQuery({
    queryKey: ["connect-session", id],
    queryFn: ({ signal }) => getConnectPage(id, signal),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (query.state.status === "error" || !data || isSettledStatus(data.status)) return false;
      return data.status === "pending" ? 5_000 : 2_000;
    },
  });
}

// ---- Grants (`/api/grants`): Settings › Connected apps -----------------------

export const listGrants = (filter: { connection?: string } = {}, signal?: AbortSignal) =>
  request<{ grants: GrantInfo[] }>(
    "GET",
    `grants${filter.connection ? `?connection=${enc(filter.connection)}` : ""}`,
    undefined,
    signal,
  ).then((r) => r.grants);

/** `connections` replaces the whole list. */
export const updateGrant = (id: string, body: GrantUpdate) =>
  request<{ grant: GrantInfo }>("PATCH", `grants/${enc(id)}`, body).then((r) => r.grant);

/** Revokes the app's token: it gets 401 from then on. */
export const revokeGrant = (id: string) => request<object>("DELETE", `grants/${enc(id)}`);

export function useGrants(filter: { connection?: string } = {}) {
  return useQuery({
    queryKey: ["grants", filter],
    queryFn: ({ signal }) => listGrants(filter, signal),
  });
}

export function useInvalidateGrants() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["grants"] });
}

// ---- Effect limits -------------------------------------------------------------

export const EFFECTS: { value: CapabilityEffect; label: string; hint: string }[] = [
  {
    value: "read",
    label: "Read only",
    hint: "Capabilities that only read, and only GET and HEAD requests",
  },
  {
    value: "write",
    label: "Read and change",
    hint: "Also capabilities that change things (post, order, update)",
  },
  {
    value: "destructive",
    label: "Everything",
    hint: "Also capabilities that delete or can't be undone",
  },
];

export const effectLabel = (effect: CapabilityEffect) =>
  EFFECTS.find((e) => e.value === effect)?.label ?? effect;
