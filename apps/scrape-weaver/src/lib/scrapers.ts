import type { ScraperCheckResult } from "@scrapeloom/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CheckRunSummary,
  DefinitionFormat,
  ScraperDetail,
  ScraperMatch,
  ScraperSummary,
  Visibility,
} from "../../server/types.ts";
import { request } from "../api.ts";

export const listMine = (signal?: AbortSignal) =>
  request<{ scrapers: ScraperSummary[] }>("GET", "scrapers", undefined, signal).then(
    (r) => r.scrapers,
  );

export const listPublic = (q: string, signal?: AbortSignal) =>
  request<{ scrapers: ScraperSummary[] }>(
    "GET",
    `scrapers?scope=public&q=${encodeURIComponent(q)}`,
    undefined,
    signal,
  ).then((r) => r.scrapers);

export const getScraper = (id: string, signal?: AbortSignal) =>
  request<{ scraper: ScraperDetail }>("GET", `scrapers/${id}`, undefined, signal).then(
    (r) => r.scraper,
  );

export const matchScrapers = (url: string, signal?: AbortSignal) =>
  request<{ matches: ScraperMatch[] }>(
    "GET",
    `scrapers/match?url=${encodeURIComponent(url)}`,
    undefined,
    signal,
  ).then((r) => r.matches);

export interface NewScraper {
  text: string;
  format: DefinitionFormat;
  title?: string;
  description?: string;
  visibility?: Visibility;
}

export const createScraper = (body: NewScraper) =>
  request<{ scraper: ScraperDetail }>("POST", "scrapers", body).then((r) => r.scraper);

export interface ScraperChanges extends Partial<NewScraper> {
  message?: string;
  baseRevision?: number;
  checkInterval?: number | null;
  checkMode?: "shape" | "subset" | "exact";
  minCoverage?: number | null;
}

export const updateScraper = (id: string, body: ScraperChanges) =>
  request<{ scraper: ScraperDetail }>("PATCH", `scrapers/${id}`, body).then((r) => r.scraper);

export const deleteScraper = (id: string) => request<object>("DELETE", `scrapers/${id}`);

export const forkScraper = (id: string) =>
  request<{ scraper: ScraperDetail }>("POST", `scrapers/${id}/fork`).then((r) => r.scraper);

export const checkScraperNow = (id: string) =>
  request<{ queued: boolean }>("POST", `scrapers/${id}/check`);

export const checkAllScrapers = () => request<{ count: number }>("POST", "scrapers/check-all");

export const getRevision = (id: string, revision: number) =>
  request<{
    revision: {
      revision: number;
      format: DefinitionFormat;
      text: string;
      message: string;
      createdAt: number;
    };
  }>("GET", `scrapers/${id}/revisions/${revision}`).then((r) => r.revision);

export const getCheck = (id: string, checkId: string) =>
  request<{ check: CheckRunSummary & { result: ScraperCheckResult } }>(
    "GET",
    `scrapers/${id}/checks/${checkId}`,
  ).then((r) => r.check);

export const importLibrary = (
  definitions: { name: string; text: string; format: DefinitionFormat }[],
) =>
  request<{ imported: number; failed: { name: string; message: string }[] }>(
    "POST",
    "scrapers/import",
    {
      definitions,
    },
  );

/** The signed-in user's scrapers; refetched every few seconds while a check is waiting or running. */
export function useMyScrapers() {
  return useQuery({
    queryKey: ["scrapers", "mine"],
    queryFn: ({ signal }) => listMine(signal),
    refetchInterval: (query) => (query.state.data?.some((s) => s.checking) ? 2_500 : false),
  });
}

export function useScraper(id: string | null) {
  return useQuery({
    queryKey: ["scrapers", "detail", id],
    queryFn: ({ signal }) => getScraper(id!, signal),
    enabled: id !== null,
    refetchInterval: (query) => (query.state.data?.checking ? 2_500 : false),
  });
}

/** Refreshes every scraper list and detail after a change. */
export function useInvalidateScrapers() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["scrapers"] });
}

/** The public link that returns a shared definition as JSON (no sign-in needed). */
export function sharedDefinitionUrl(id: string, format: "json" | "yaml" = "json"): string {
  return `${window.location.origin}/api/public/definitions/${id}.${format}`;
}

export const VISIBILITY_LABELS: Record<Visibility, { label: string; hint: string }> = {
  private: { label: "Private", hint: "Only you can see it" },
  unlisted: {
    label: "Unlisted",
    hint: "Anyone with the link can open it; its definition link works without signing in",
  },
  public: { label: "Public", hint: "Listed in Explore for everyone on this instance" },
};

export const CHECK_INTERVALS: { minutes: number | null; label: string }[] = [
  { minutes: null, label: "Not scheduled" },
  { minutes: 60, label: "Hourly" },
  { minutes: 360, label: "Every 6 hours" },
  { minutes: 1440, label: "Daily" },
  { minutes: 10_080, label: "Weekly" },
];

/** Header names a shared definition should not carry (credentials, sessions). */
const SECRET_HEADER =
  /^(cookie|authorization|proxy-authorization)$|auth|token|csrf|xsrf|session|secret|api-?key|signature/i;

/** Request headers in a definition that look like credentials. */
export function secretHeaders(definition: unknown): string[] {
  const found = new Set<string>();
  const visit = (value: unknown, key?: string) => {
    if (Array.isArray(value)) value.forEach((item) => visit(item));
    else if (value && typeof value === "object") {
      for (const [name, item] of Object.entries(value)) {
        if (key === "headers" && SECRET_HEADER.test(name)) found.add(name);
        visit(item, name);
      }
    }
  };
  visit(definition);
  return [...found];
}

export function timeAgo(ms: number): string {
  const seconds = Math.round((Date.now() - ms) / 1000);
  if (seconds < 0) {
    const ahead = -seconds;
    if (ahead < 60) return "in under a minute";
    if (ahead < 3600) return `in ${Math.round(ahead / 60)} min`;
    if (ahead < 86_400) return `in ${Math.round(ahead / 3600)} h`;
    return `in ${Math.round(ahead / 86_400)} d`;
  }
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  if (seconds < 30 * 86_400) return `${Math.round(seconds / 86_400)} d ago`;
  return new Date(ms).toLocaleDateString();
}
