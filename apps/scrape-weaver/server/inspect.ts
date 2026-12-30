import {
  discoverEmbeddedData,
  extractPageMetadata,
  inspect,
  parseFlight,
  type InspectReport,
} from "@scrapeloom/core";
import { findDefinitions } from "@scrapeloom/definitions";
import { capturingFetch } from "./capture.ts";
import { egressFetch } from "./egress.ts";
import { requestSettings } from "./request.ts";
import { describe, formatBody, makePayload, toPrettyJson } from "./format.ts";
import type {
  CapturedResponse,
  CuratedMatch,
  HtmlPage,
  InspectRequest,
  InspectResult,
  Payload,
} from "./types.ts";

/** Adds `https://` to bare hosts like `example.com/page`. */
export function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  return /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Everything the page itself contains, decoded, for the payload explorer. */
function pagePayloads(report: InspectReport, page: CapturedResponse | undefined): Payload[] {
  if (!page?.body) return [];
  const payloads: Payload[] = [];

  if (report.format === "html") {
    discoverEmbeddedData(page.body).forEach((candidate, i) => {
      const label = candidate.name ? `${candidate.kind} · ${candidate.name}` : candidate.kind;
      payloads.push(
        makePayload("embedded", i, label, describe(candidate.value), toPrettyJson(candidate.value)),
      );
    });
  }

  if (report.rsc || report.format === "rsc") {
    try {
      const flight = parseFlight(page.body);
      if (flight) {
        payloads.push(
          makePayload("rsc", 0, "RSC root", describe(flight.root), toPrettyJson(flight.root)),
          makePayload(
            "rsc",
            1,
            "RSC element props",
            `${flight.props.length} props objects`,
            toPrettyJson(flight.props),
          ),
        );
      }
    } catch {
      // `inspect()` already reported what it could decode.
    }
  }

  if (report.format === "html") {
    const metadata = extractPageMetadata(page.body, report.finalUrl);
    payloads.push(
      makePayload("metadata", 0, "Page metadata", describe(metadata), toPrettyJson(metadata)),
    );
  }

  return payloads;
}

function responsePayloads(responses: CapturedResponse[]): Payload[] {
  return responses.map((response, i) => {
    const { text, language } = formatBody(response.body, response.contentType);
    const type = response.contentType?.split(";")[0] ?? "no content type";
    return makePayload(
      "response",
      i,
      `${response.method} ${response.status} · ${type}`,
      response.truncated ? `${response.url} (truncated)` : response.url,
      text,
      language,
    );
  });
}

/** Item types the page declares (JSON-LD, microdata, RDFa, `og:type`), without vocabulary prefixes. */
function declaredTypes(report: InspectReport): Set<string> {
  const types = new Set<string>();
  for (const item of [...report.jsonLd, ...report.microdata, ...report.rdfa]) {
    for (const type of item.types) types.add(type.replace(/^.*[/#]/, "").toLowerCase());
  }
  for (const m of JSON.stringify(report.openGraph).matchAll(/"(?:og:)?type":"([\w.]+)"/g)) {
    types.add(m[1]!.toLowerCase());
  }
  return types;
}

/**
 * Why a generic curated definition (one that takes any URL) fits this page,
 * judged from the inspect report; `null` when nothing suggests it would.
 */
function evidence(name: string, report: InspectReport, types: Set<string>): string | null {
  const has = (...names: string[]) => names.find((n) => types.has(n.toLowerCase()));
  const linked = (kind: string) => report.linkedEndpoints.some((l) => l.kind === kind);
  const article = has(
    "Article",
    "NewsArticle",
    "BlogPosting",
    "TechArticle",
    "ScholarlyArticle",
    "Report",
  );
  switch (name) {
    case "page-metadata":
      return report.format === "html" ? "Any HTML page" : null;
    case "article":
    case "article-text":
      return article ? `Declares ${article}` : null;
    case "product":
      return has("Product", "ProductGroup") ? "Declares a Product" : null;
    case "recipe":
      return has("Recipe") ? "Declares a Recipe" : null;
    case "event": {
      const event = [...types].find((t) => t.endsWith("event"));
      return event ? `Declares ${event}` : null;
    }
    case "job-posting":
      return has("JobPosting") ? "Declares a JobPosting" : null;
    case "breadcrumbs":
      return has("BreadcrumbList") ? "Declares a BreadcrumbList" : null;
    case "feed":
      return report.format === "feed" ? "The URL is a feed" : null;
    case "sitemap-urls":
      return report.format === "sitemap" || report.finalUrl.endsWith("/robots.txt")
        ? "The URL is a sitemap"
        : null;
    case "ical-events":
      return report.format === "ical" ? "The URL is an iCalendar file" : null;
    case "oembed":
      return linked("oembed") ? "Links an oEmbed endpoint" : null;
    case "web-app-manifest":
      return linked("manifest") ? "Links a web app manifest" : null;
    case "activitypub-outbox":
      return linked("activitypub") || /activity\+json/.test(report.contentType ?? "")
        ? "Has an ActivityPub representation"
        : null;
    case "jsonapi-collection":
      return /vnd\.api\+json/.test(report.contentType ?? "") ? "Serves JSON:API" : null;
    default:
      return null;
  }
}

/**
 * Curated definitions for the URL: site-specific ones whose `urlPattern` or
 * source template matches, then generic ones the page shows evidence for.
 */
export function curatedMatches(url: string, report: InspectReport): CuratedMatch[] {
  let found;
  try {
    found = findDefinitions(url);
  } catch {
    return [];
  }
  const types = declaredTypes(report);
  const matches: CuratedMatch[] = [];
  for (const match of found) {
    const reason =
      match.match === "input"
        ? evidence(match.name, report, types)
        : match.match === "pattern"
          ? "Its urlPattern matches this URL"
          : "Its source URL template matches this URL";
    if (reason === null) continue;
    matches.push({
      name: match.name,
      description: match.definition.description ?? "",
      match: match.match,
      reason,
      inputs: match.inputs,
    });
  }
  return matches;
}

function htmlPage(
  report: InspectReport,
  request: InspectRequest,
  index: number,
  page: CapturedResponse,
): HtmlPage | null {
  if (report.format !== "html" || report.botProtection || !page.body) return null;
  const settings = requestSettings(request.request);
  return {
    payload: `response-${index}`,
    source: {
      type: "html",
      // Braces would make the URL a template.
      url: new URL(report.url).href.replace(/[{}]/g, encodeURIComponent),
      ...(settings ? { request: settings } : {}),
    },
  };
}

export async function inspectPage(
  request: InspectRequest,
  signal: AbortSignal,
): Promise<InspectResult> {
  const started = performance.now();
  const url = normalizeUrl(request.url);
  const capture = capturingFetch(egressFetch({ signal }));
  const report = await inspect(url, {
    fetch: capture.fetch,
    fetchOptions: { signal },
    request: { headers: request.headers, ...requestSettings(request.request) },
    limit: request.limit,
    fetchEndpoints: request.fetchEndpoints,
  });
  const durationMs = Math.round(performance.now() - started);
  const responses = await capture.responses();
  // Retried requests record each attempt; the page is the last response for its URL.
  const page = responses.findLast((r) => r.url === report.finalUrl) ?? responses[0];

  return {
    report,
    payloads: [...pagePayloads(report, page), ...responsePayloads(responses)],
    html: page ? htmlPage(report, request, responses.indexOf(page), page) : null,
    matches: curatedMatches(report.finalUrl || url, report),
    durationMs,
  };
}
