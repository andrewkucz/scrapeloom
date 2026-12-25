import type {
  CatalogDefinition,
  CheckRequest,
  CheckResult,
  DefinitionText,
  InspectRequest,
  InspectResult,
  NetworkRequest,
  NetworkResult,
  Outcome,
  RunRequest,
  RunResult,
  SerializedError,
  ValidateResult,
} from "../server/types.ts";
import { signOut } from "./lib/auth.ts";
import { navigate } from "./lib/router.tsx";

/** A scrape that failed, with ScrapeLoom's structured error. */
export class ApiError extends Error {
  readonly details: SerializedError;
  constructor(details: SerializedError) {
    super(details.message);
    this.details = details;
  }
}

/**
 * The session ended (401) or the address left the access list (403): clear the
 * stale session and go back to sign-in, returning here afterwards.
 */
async function handleAuthFailure(res: Response): Promise<void> {
  if (res.status !== 401 && res.status !== 403) return;
  const outcome = (await res
    .clone()
    .json()
    .catch(() => null)) as Outcome<unknown> | null;
  if (outcome && !outcome.ok) {
    const next = window.location.pathname + window.location.search;
    await signOut().catch(() => {});
    navigate(`/sign-in?expired=1&next=${encodeURIComponent(next)}`, { replace: true });
    throw new ApiError(outcome.error);
  }
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  await handleAuthFailure(res);
  if (!res.ok) {
    throw new ApiError({
      name: "HttpError",
      code: `HTTP_${res.status}`,
      message: (await res.text().catch(() => "")) || `Request failed with status ${res.status}`,
    });
  }
  const outcome = (await res.json()) as Outcome<T>;
  if (!outcome.ok) throw new ApiError(outcome.error);
  return outcome;
}

export const inspectUrl = (request: InspectRequest, signal?: AbortSignal) =>
  post<InspectResult>("inspect", request, signal);

export const captureNetwork = (request: NetworkRequest, signal?: AbortSignal) =>
  post<NetworkResult>("network", request, signal);

export const validateDefinition = (request: DefinitionText, signal?: AbortSignal) =>
  post<ValidateResult>("validate", request, signal);

export const runDefinition = (request: RunRequest, signal?: AbortSignal) =>
  post<RunResult>("run", request, signal);

export const checkDefinition = (request: CheckRequest, signal?: AbortSignal) =>
  post<CheckResult>("check", request, signal);

export async function fetchCatalog(signal?: AbortSignal): Promise<CatalogDefinition[]> {
  const res = await fetch("/api/catalog", { signal });
  await handleAuthFailure(res);
  if (!res.ok) throw new Error(`Could not load the catalog (HTTP ${res.status})`);
  return ((await res.json()) as { definitions: CatalogDefinition[] }).definitions;
}

export function errorDetails(error: unknown): SerializedError {
  if (error instanceof ApiError) return error.details;
  if (error instanceof Error) return { name: error.name, code: "UNKNOWN", message: error.message };
  return { name: "Error", code: "UNKNOWN", message: String(error) };
}
