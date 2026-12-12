/**
 * Sitemaps (https://www.sitemaps.org/protocol.html): `<urlset>` documents,
 * `<sitemapindex>` documents, plain-text sitemaps (one URL per line), and
 * robots.txt `Sitemap:` directives. Google's image, video, news, and
 * `xhtml:link` hreflang extensions are read too.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode, Element } from "domhandler";
import { toIsoDate } from "../extract/dates.ts";
import { isHttpUrl, resolveUrl } from "../extract/urls.ts";
import { loadXml } from "../html/load.ts";

export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
  changefreq: string | null;
  priority: number | null;
  images: { loc: string; title: string | null; caption: string | null }[];
  videos: {
    title: string | null;
    description: string | null;
    thumbnail: string | null;
    content: string | null;
    player: string | null;
    duration: number | null;
  }[];
  news: { title: string | null; published: string | null; publication: string | null } | null;
  alternates: { hreflang: string; href: string }[];
  /** URL of the sitemap this entry came from. */
  sitemap: string;
}

export interface ParsedSitemap {
  kind: "urlset" | "index" | "text" | "robots";
  entries: SitemapEntry[];
  /** Child sitemaps (from a sitemap index or robots.txt). */
  sitemaps: { loc: string; lastmod: string | null }[];
}

export function parseSitemap(text: string, url: string): ParsedSitemap {
  const body = text.replace(/^﻿/, "");
  const trimmed = body.trimStart();
  if (trimmed.startsWith("<")) return parseXmlSitemap(loadXml(trimmed), url);

  // robots.txt: collect `Sitemap:` directives.
  const directives = [...body.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((match) => match[1]!);
  if (directives.length > 0 || /^\s*(?:user-agent|disallow|allow)\s*:/im.test(body)) {
    return {
      kind: "robots",
      entries: [],
      sitemaps: directives
        .map((loc) => resolveUrl(loc, url))
        .filter((loc): loc is string => loc !== undefined)
        .map((loc) => ({ loc, lastmod: null })),
    };
  }

  // Plain-text sitemap: one absolute URL per line.
  return {
    kind: "text",
    entries: body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && isHttpUrl(line))
      .map((loc) => emptyEntry(loc, url)),
    sitemaps: [],
  };
}

function parseXmlSitemap($: CheerioAPI, url: string): ParsedSitemap {
  const root = $.root()
    .children()
    .toArray()
    .find((node): node is Element => node.type === "tag");
  const rootName = root ? localName(root) : "";
  if (rootName === "sitemapindex") {
    return {
      kind: "index",
      entries: [],
      sitemaps: children(root, "sitemap")
        .map((sitemap) => ({
          loc: text($, child(sitemap, "loc")),
          lastmod: date(text($, child(sitemap, "lastmod"))),
        }))
        .filter((entry): entry is { loc: string; lastmod: string | null } => entry.loc !== null)
        .map((entry) => ({ ...entry, loc: resolveUrl(entry.loc, url) ?? entry.loc })),
    };
  }
  if (rootName !== "urlset") {
    throw new SyntaxError(`Not a sitemap: unexpected root element <${root?.name ?? "none"}>`);
  }

  const entries = children(root, "url").flatMap((node): SitemapEntry[] => {
    const loc = text($, child(node, "loc"));
    if (!loc) return [];
    const priority = Number(text($, child(node, "priority")) ?? Number.NaN);
    const newsNode = child(node, "news");
    return [
      {
        ...emptyEntry(resolveUrl(loc, url) ?? loc, url),
        lastmod: date(text($, child(node, "lastmod"))),
        changefreq: text($, child(node, "changefreq")),
        priority: Number.isFinite(priority) ? priority : null,
        images: children(node, "image")
          .map((image) => ({
            loc: text($, child(image, "loc")),
            title: text($, child(image, "title")),
            caption: text($, child(image, "caption")),
          }))
          .filter((image): image is SitemapEntry["images"][number] => image.loc !== null),
        videos: children(node, "video").map((video) => {
          const duration = Number(text($, child(video, "duration")) ?? Number.NaN);
          return {
            title: text($, child(video, "title")),
            description: text($, child(video, "description")),
            thumbnail: text($, child(video, "thumbnail_loc")),
            content: text($, child(video, "content_loc")),
            player: text($, child(video, "player_loc")),
            duration: Number.isFinite(duration) ? duration : null,
          };
        }),
        news: newsNode
          ? {
              title: text($, child(newsNode, "title")),
              published: date(text($, child(newsNode, "publication_date"))),
              publication: text($, child(child(newsNode, "publication"), "name")),
            }
          : null,
        alternates: children(node, "link")
          .filter(
            (link) =>
              link.attribs.rel === "alternate" && link.attribs.hreflang && link.attribs.href,
          )
          .map((link) => ({
            hreflang: link.attribs.hreflang!,
            href: resolveUrl(link.attribs.href!, url) ?? link.attribs.href!,
          })),
      },
    ];
  });
  return { kind: "urlset", entries, sitemaps: [] };
}

function emptyEntry(loc: string, sitemap: string): SitemapEntry {
  return {
    loc,
    lastmod: null,
    changefreq: null,
    priority: null,
    images: [],
    videos: [],
    news: null,
    alternates: [],
    sitemap,
  };
}

function localName(node: Element): string {
  const colon = node.name.indexOf(":");
  return colon === -1 ? node.name : node.name.slice(colon + 1);
}

/** Children by local name: sitemap extensions use prefixes (`image:image`, `xhtml:link`). */
function children(node: AnyNode | undefined, name: string): Element[] {
  if (!node) return [];
  return ((node as { children?: AnyNode[] }).children ?? []).filter(
    (candidate): candidate is Element =>
      candidate.type === "tag" && localName(candidate as Element) === name,
  );
}

function child(node: AnyNode | undefined, name: string): Element | undefined {
  return children(node, name)[0];
}

function text($: CheerioAPI, node: AnyNode | undefined): string | null {
  if (!node) return null;
  const value = $(node).text().trim();
  return value === "" ? null : value;
}

function date(value: string | null): string | null {
  if (!value) return null;
  return toIsoDate(value) ?? value;
}
