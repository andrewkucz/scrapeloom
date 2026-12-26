import type {
  CatalogDefinition,
  ClientJobKind,
  DefinitionText,
  JobEvent,
  JobIO,
  JobSnapshot,
  Outcome,
  SerializedError,
  ValidateResult,
} from "../server/types.ts";
import { signOut } from "./lib/auth.ts";
import { navigate } from "./lib/router.tsx";
import { readServerEvents } from "./lib/sse.ts";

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
  if (outcome && !outcome.ok && outcome.error.name === "AuthError") {
    const next = window.location.pathname + window.location.search;
    await signOut().catch(() => {});
    navigate(`/sign-in?expired=1&next=${encodeURIComponent(next)}`, { replace: true });
    throw new ApiError(outcome.error);
  }
}

/** Calls the API and unwraps `{ ok, ... }`; failures (any status) become `ApiError`. */
export async function request<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
    signal,
  });
  await handleAuthFailure(res);
  const outcome = (await res.json().catch(() => null)) as Outcome<T> | null;
  if (outcome && typeof outcome === "object" && "ok" in outcome) {
    if (!outcome.ok) throw new ApiError(outcome.error);
    return outcome;
  }
  throw new ApiError({
    name: "HttpError",
    code: `HTTP_${res.status}`,
    message: `Request failed with status ${res.status}`,
  });
}

const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  request<T>("POST", path, body, signal);

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** Follows a job's event stream until it settles; null when the stream ended first. */
async function follow(
  id: string,
  signal: AbortSignal | undefined,
  onEvent: ((event: JobEvent) => void) | undefined,
): Promise<Outcome<object> | null> {
  const res = await fetch(`/api/jobs/${id}/events`, {
    headers: { accept: "text/event-stream" },
    signal,
  });
  await handleAuthFailure(res);
  if (res.status === 404) {
    throw new ApiError({
      name: "JobError",
      code: "NOT_FOUND",
      message: "The job is gone (the server restarted, or it finished long ago).",
    });
  }
  if (!res.ok || !res.body) return null;
  for await (const message of readServerEvents(res.body)) {
    const event = JSON.parse(message.data) as JobEvent;
    onEvent?.(event);
    if (event.type === "done") return event.outcome;
  }
  return null;
}

/**
 * Submits a job and waits for its result, reporting queue position and
 * progress through `onEvent`. Aborting the signal cancels the job on the
 * server. A dropped stream is reopened (the job keeps running meanwhile).
 */
export async function runJob<K extends ClientJobKind>(
  kind: K,
  input: JobIO[K]["input"],
  { signal, onEvent }: { signal?: AbortSignal; onEvent?: (event: JobEvent) => void } = {},
): Promise<JobIO[K]["result"]> {
  const { job } = await post<{ job: JobSnapshot }>("jobs", { kind, input }, signal);
  onEvent?.({ type: "job", job });
  const cancel = () => {
    void fetch(`/api/jobs/${job.id}`, { method: "DELETE", keepalive: true }).catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (let attempt = 0; ; attempt++) {
      let outcome: Outcome<object> | null = null;
      try {
        outcome = await follow(job.id, signal, onEvent);
      } catch (error) {
        if (signal?.aborted || error instanceof ApiError || attempt >= 5) throw error;
      }
      if (outcome) {
        if (!outcome.ok) throw new ApiError(outcome.error);
        return outcome as unknown as JobIO[K]["result"];
      }
      if (attempt >= 5) {
        throw new ApiError({
          name: "JobError",
          code: "DISCONNECTED",
          message: "Lost the connection to the server while waiting for the result.",
        });
      }
      await sleep(400 * (attempt + 1), signal);
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export const validateDefinition = (request: DefinitionText, signal?: AbortSignal) =>
  post<ValidateResult>("validate", request, signal);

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

/** True for the error a cancelled job (or an aborted request) ends with. */
export function isCancellation(error: unknown): boolean {
  if (error instanceof ApiError) return error.details.code === "CANCELLED";
  return error instanceof DOMException && error.name === "AbortError";
}
