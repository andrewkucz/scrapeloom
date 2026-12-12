/**
 * Page metadata in one normalized object: document title, `<meta>` tags,
 * Open Graph (https://ogp.me), Twitter Cards, Dublin Core, links (canonical,
 * alternates, feeds, icons), JSON-LD, and WHATWG microdata.
 */
import type { CheerioAPI } from "cheerio/slim";
import { flattenJsonLd } from "../embedded/discover.ts";
import { parseJsonValue } from "../embedded/json-repair.ts";
import { resolveUrl } from "../extract/urls.ts";
import { extractMicrodata, type MicrodataItem } from "./microdata.ts";
import { extractOpenGraphObjects, type OpenGraphObjects } from "./open-graph.ts";

export interface PageLink {
  rel: string[];
  href: string;
  type?: string;
  title?: string;
  hreflang?: string;
  sizes?: string;
  media?: string;
}

export interface PageMetadata {
  url: string;
  title: string | null;
  description: string | null;
  canonical: string | null;
  lang: string | null;
  /** `<meta name|property|itemprop|http-equiv>` → `content` (repeated keys become arrays). */
  meta: Record<string, string | string[]>;
  /** Open Graph-style properties (`og:*`, `article:*`, `product:*`, `music:*`, `video:*`, `book:*`, `profile:*`, `fb:*`). */
  openGraph: Record<string, string | string[]>;
  /** Open Graph grouped into objects (`image: [{ url, width, height }]`, `article: {...}`). */
  openGraphObjects: OpenGraphObjects;
  /** `twitter:*` properties without the prefix. */
  twitter: Record<string, string | string[]>;
  /** Dublin Core (`dc.*`, `dcterms.*`) properties. */
  dublinCore: Record<string, string | string[]>;
  links: PageLink[];
  /** RSS / Atom / JSON Feed alternates. */
  feeds: PageLink[];
  icons: PageLink[];
  jsonLd: unknown[];
  microdata: MicrodataItem[];
}

const OPEN_GRAPH_PREFIX =
  /^(?:og|article|product|music|video|book|profile|fb|business|place|restaurant):/i;
const FEED_TYPES = new Set([
  "application/rss+xml",
  "application/atom+xml",
  "application/feed+json",
  "application/json",
]);

export function extractMetadata($: CheerioAPI, url: string, baseUrl: string): PageMetadata {
  const meta: Record<string, string | string[]> = {};
  const openGraph: Record<string, string | string[]> = {};
  const twitter: Record<string, string | string[]> = {};
  const dublinCore: Record<string, string | string[]> = {};

  $("meta").each((_, element) => {
    const $el = $(element);
    const content = $el.attr("content");
    if (content === undefined) return;
    const keys = [
      $el.attr("property"),
      $el.attr("name"),
      $el.attr("itemprop"),
      $el.attr("http-equiv"),
    ]
      .filter((key): key is string => typeof key === "string" && key.trim() !== "")
      .flatMap((key) => key.trim().split(/\s+/));

    for (const key of new Set(keys)) {
      append(meta, key, content);
      const lower = key.toLowerCase();
      if (OPEN_GRAPH_PREFIX.test(key)) append(openGraph, lower, urlValue(lower, content, baseUrl));
      else if (lower.startsWith("twitter:"))
        append(twitter, lower.slice("twitter:".length), urlValue(lower, content, baseUrl));
      else if (
        lower.startsWith("dc.") ||
        lower.startsWith("dcterms.") ||
        lower.startsWith("dc:") ||
        lower.startsWith("dcterms:")
      ) {
        append(dublinCore, lower, content);
      }
    }
  });

  const links: PageLink[] = [];
  $("link[href]").each((_, element) => {
    const $el = $(element);
    const href = resolveUrl($el.attr("href") ?? "", baseUrl);
    if (!href) return;
    const link: PageLink = {
      rel: ($el.attr("rel") ?? "").toLowerCase().split(/\s+/).filter(Boolean),
      href,
    };
    for (const attribute of ["type", "title", "hreflang", "sizes", "media"] as const) {
      const value = $el.attr(attribute);
      if (value !== undefined) link[attribute] = value;
    }
    links.push(link);
  });

  const jsonLd: unknown[] = [];
  $('script[type="application/ld+json" i]').each((_, element) => {
    try {
      jsonLd.push(...flattenJsonLd(parseJsonValue($(element).text())));
    } catch {
      // Malformed blocks are skipped; other blocks are still reported.
    }
  });

  const first = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value) ?? null;
  const canonical = links.find((link) => link.rel.includes("canonical"))?.href ?? null;
  const title = $("title").first().text().replace(/\s+/g, " ").trim();

  return {
    url,
    title: title || null,
    description: first(meta.description) ?? first(openGraph["og:description"]) ?? null,
    canonical,
    lang: $("html").attr("lang") ?? null,
    meta,
    openGraph,
    openGraphObjects: extractOpenGraphObjects($, baseUrl),
    twitter,
    dublinCore,
    links,
    feeds: links.filter(
      (link) =>
        link.rel.includes("alternate") && link.type !== undefined && FEED_TYPES.has(link.type),
    ),
    icons: links.filter((link) =>
      link.rel.some((rel) => rel === "icon" || rel === "apple-touch-icon" || rel === "mask-icon"),
    ),
    jsonLd,
    microdata: extractMicrodata($, baseUrl),
  };
}

/** Open Graph / Twitter properties whose values are URLs (resolved against the page). */
const URL_PROPERTY =
  /:(?:url|image|video|audio|secure_url|player|player:stream)$|^og:(?:image|video|audio)(?::url)?$/;

function urlValue(property: string, value: string, baseUrl: string): string {
  return URL_PROPERTY.test(property) ? (resolveUrl(value, baseUrl) ?? value) : value;
}

function append(target: Record<string, string | string[]>, key: string, value: string): void {
  const existing = target[key];
  if (existing === undefined) target[key] = value;
  else if (Array.isArray(existing)) existing.push(value);
  else target[key] = [existing, value];
}
