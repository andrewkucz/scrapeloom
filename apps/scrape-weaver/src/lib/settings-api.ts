import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BridgeStatus,
  BridgeTry,
  CreatedToken,
  TokenInfo,
  TokenKind,
} from "../../server/types.ts";
import { request } from "../api.ts";

// ---- Tokens (`/api/tokens`) -------------------------------------------------

export const listTokens = (kind: TokenKind, signal?: AbortSignal) =>
  request<{ tokens: TokenInfo[] }>("GET", `tokens?kind=${kind}`, undefined, signal).then(
    (r) => r.tokens,
  );

/** Makes a token. The response is the only time its value is shown. */
export const createToken = (body: {
  kind: TokenKind;
  name: string;
  expiresInDays?: number | null;
}) =>
  request<CreatedToken & { ok: true }>("POST", "tokens", body).then(
    ({ ok: _ok, ...token }) => token as CreatedToken,
  );

/** Revokes a token at once; a bridge using it is disconnected. */
export const revokeToken = (id: string) =>
  request<object>("DELETE", `tokens/${encodeURIComponent(id)}`);

export function useTokens(kind: TokenKind) {
  return useQuery({
    queryKey: ["tokens", kind],
    queryFn: ({ signal }) => listTokens(kind, signal),
  });
}

export function useInvalidateTokens() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["tokens"] });
}

// ---- The bridge (`/api/bridge`) ---------------------------------------------

export const getBridgeStatus = (signal?: AbortSignal) =>
  request<BridgeStatus & { ok: true }>("GET", "bridge", undefined, signal).then(
    ({ ok: _ok, ...status }) => status as BridgeStatus,
  );

/** Opens a page in the bridge's browser, inspects it and closes it again. */
export const tryBridge = (url: string, signal?: AbortSignal) =>
  request<BridgeTry & { ok: true }>("POST", "bridge/try", { url }, signal).then(
    ({ ok: _ok, ...result }) => result as BridgeTry,
  );

/** The bridge's status, polled while the page that shows it is open. */
export function useBridgeStatus(pollMs = 3_000) {
  return useQuery({
    queryKey: ["bridge", "status"],
    queryFn: ({ signal }) => getBridgeStatus(signal),
    refetchInterval: pollMs,
  });
}

/** The address bridges and API clients are given: this page's origin. */
export function serverOrigin(): string {
  return window.location.origin;
}
