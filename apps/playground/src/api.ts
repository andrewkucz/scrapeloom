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

/** A scrape that failed, with ScrapeLoom's structured error. */
export class PlaygroundError extends Error {
  readonly details: SerializedError;
  constructor(details: SerializedError) {
    super(details.message);
    this.details = details;
  }
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    throw new PlaygroundError({
      name: "HttpError",
      code: `HTTP_${res.status}`,
      message: (await res.text().catch(() => "")) || `Request failed with status ${res.status}`,
    });
  }
  const outcome = (await res.json()) as Outcome<T>;
  if (!outcome.ok) throw new PlaygroundError(outcome.error);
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
  if (!res.ok) throw new Error(`Could not load the catalog (HTTP ${res.status})`);
  return ((await res.json()) as { definitions: CatalogDefinition[] }).definitions;
}

export function errorDetails(error: unknown): SerializedError {
  if (error instanceof PlaygroundError) return error.details;
  if (error instanceof Error) return { name: error.name, code: "UNKNOWN", message: error.message };
  return { name: "Error", code: "UNKNOWN", message: String(error) };
}
