/**
 * Normalizes syndication feeds — RSS 0.9x/2.0, RSS 1.0 (RDF), Atom 1.0
 * (RFC 4287), and JSON Feed 1.0/1.1 — into one shape. Common extensions are
 * read too: `content:encoded`, Dublin Core (`dc:creator`, `dc:date`),
 * Media RSS (`media:content`, `media:thumbnail`), and iTunes images.
 *
 * Dates are converted to ISO 8601 when parseable; URLs are resolved against
 * the feed's `xml:base` / document URL.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { AnyNode, Element } from "domhandler";
import { toIsoDate } from "../extract/dates.ts";
import { resolveUrl } from "../extract/urls.ts";
import { loadXml } from "../html/load.ts";

export interface FeedPerson {
  name: string | null;
  email: string | null;
  url: string | null;
}

export interface FeedEnclosure {
  url: string;
  type: string | null;
  length: number | null;
}

export interface FeedItem {
  id: string | null;
  title: string | null;
  link: string | null;
  /** Plain-text or HTML summary (`description`, `summary`, `summary`). */
  summary: string | null;
  /** Full content, usually HTML (`content:encoded`, `content`, `content_html`). */
  content: string | null;
  published: string | null;
  updated: string | null;
  authors: FeedPerson[];
  categories: string[];
  enclosures: FeedEnclosure[];
  image: string | null;
}

export interface Feed {
  format: "rss" | "rdf" | "atom" | "json";
  version: string | null;
  title: string | null;
  /** The website the feed belongs to. */
  link: string | null;
  /** The feed's own URL (`atom:link rel=self`, `feed_url`), if declared. */
  feedUrl: string | null;
  description: string | null;
  language: string | null;
  updated: string | null;
  image: string | null;
  authors: FeedPerson[];
  items: FeedItem[];
}

/** Parses an RSS, Atom, RDF, or JSON feed. Throws a `SyntaxError` for anything else. */
export function parseFeed(text: string, baseUrl: string): Feed {
  const trimmed = text.replace(/^﻿/, "").trimStart();
  if (trimmed.startsWith("{")) return parseJsonFeed(JSON.parse(trimmed) as unknown, baseUrl);

  const $ = loadXml(trimmed);
  const root = $.root()
    .children()
    .toArray()
    .find((node): node is Element => node.type === "tag");
  if (!root) throw new SyntaxError("Not a feed: the document has no root element");
  const name = localName(root);
  if (name === "rss") return parseRss($, root, baseUrl);
  if (name === "feed") return parseAtom($, root, baseUrl);
  if (name === "RDF") return parseRdf($, root, baseUrl);
  throw new SyntaxError(`Not a feed: unexpected root element <${root.name}>`);
}

// ---------------------------------------------------------------------------
// RSS 2.0 / 0.9x

function parseRss($: CheerioAPI, rss: Element, baseUrl: string): Feed {
  const channel = child(rss, "channel");
  if (!channel) throw new SyntaxError("Not an RSS feed: missing <channel>");
  const base = xmlBase(rss, baseUrl);
  return {
    format: "rss",
    version: rss.attribs.version ?? null,
    title: text($, child(channel, "title")),
    link: url(text($, child(channel, "link")), base),
    feedUrl: selfLink(channel, base),
    description: text($, child(channel, "description")),
    language: text($, child(channel, "language")),
    updated: date(
      text(
        $,
        child(channel, "lastBuildDate") ?? child(channel, "pubDate") ?? child(channel, "dc:date"),
      ),
    ),
    image: url(
      text($, child(child(channel, "image"), "url")) ??
        child(channel, "itunes:image")?.attribs.href ??
        null,
      base,
    ),
    authors: people($, channel, ["managingEditor", "dc:creator", "itunes:author"]),
    items: children(channel, "item").map((item) => rssItem($, item, base)),
  };
}

function rssItem($: CheerioAPI, item: Element, base: string): FeedItem {
  const guid = child(item, "guid");
  const guidText = text($, guid);
  const permalink = guid && guid.attribs.isPermaLink !== "false" ? guidText : null;
  return {
    id: guidText ?? text($, child(item, "link")),
    title: text($, child(item, "title")),
    link: url(text($, child(item, "link")) ?? permalink, base),
    summary: text($, child(item, "description")),
    content: text($, child(item, "content:encoded")),
    published: date(text($, child(item, "pubDate") ?? child(item, "dc:date"))),
    updated: date(text($, child(item, "atom:updated") ?? child(item, "dc:modified"))),
    authors: people($, item, ["author", "dc:creator", "itunes:author"]),
    categories: [...children(item, "category"), ...children(item, "dc:subject")]
      .map((node) => text($, node))
      .filter((value): value is string => value !== null),
    enclosures: enclosures(item, base),
    image: mediaImage(item, base),
  };
}

// ---------------------------------------------------------------------------
// RSS 1.0 (RDF Site Summary)

function parseRdf($: CheerioAPI, rdf: Element, baseUrl: string): Feed {
  const channel = child(rdf, "channel");
  const base = xmlBase(rdf, baseUrl);
  return {
    format: "rdf",
    version: "1.0",
    title: text($, child(channel, "title")),
    link: url(text($, child(channel, "link")), base),
    feedUrl: channel?.attribs["rdf:about"] ?? null,
    description: text($, child(channel, "description")),
    language: text($, child(channel, "dc:language")),
    updated: date(text($, child(channel, "dc:date"))),
    image: url(text($, child(child(rdf, "image"), "url")), base),
    authors: people($, channel, ["dc:creator", "dc:publisher"]),
    items: children(rdf, "item").map((item) => ({
      ...rssItem($, item, base),
      id: item.attribs["rdf:about"] ?? text($, child(item, "link")),
    })),
  };
}

// ---------------------------------------------------------------------------
// Atom 1.0

function parseAtom($: CheerioAPI, feed: Element, baseUrl: string): Feed {
  const base = xmlBase(feed, baseUrl);
  return {
    format: "atom",
    version: "1.0",
    title: atomText($, anyChild(feed, "title")),
    link: atomLink(feed, base, "alternate"),
    feedUrl: atomLink(feed, base, "self"),
    description: atomText($, anyChild(feed, "subtitle")),
    language: feed.attribs["xml:lang"] ?? null,
    updated: date(text($, anyChild(feed, "updated"))),
    image: url(text($, anyChild(feed, "logo") ?? anyChild(feed, "icon")), base),
    authors: atomPeople($, feed, base),
    items: anyChildren(feed, "entry").map((entry) => {
      const entryBase = xmlBase(entry, base);
      const content = anyChild(entry, "content");
      return {
        id: text($, anyChild(entry, "id")),
        title: atomText($, anyChild(entry, "title")),
        link: atomLink(entry, entryBase, "alternate"),
        summary: atomText($, anyChild(entry, "summary")),
        content: content?.attribs.src ? url(content.attribs.src, entryBase) : atomText($, content),
        published: date(text($, anyChild(entry, "published") ?? anyChild(entry, "issued"))),
        updated: date(text($, anyChild(entry, "updated") ?? anyChild(entry, "modified"))),
        authors: atomPeople($, entry, entryBase),
        categories: anyChildren(entry, "category")
          .map((node) => node.attribs.label ?? node.attribs.term ?? null)
          .filter((value): value is string => value !== null),
        enclosures: anyChildren(entry, "link")
          .filter((link) => link.attribs.rel === "enclosure" && link.attribs.href)
          .map((link) => ({
            url: url(link.attribs.href!, entryBase)!,
            type: link.attribs.type ?? null,
            length: number(link.attribs.length),
          })),
        image: mediaImage(entry, entryBase),
      };
    }),
  };
}

function atomText($: CheerioAPI, node: Element | undefined): string | null {
  if (!node) return null;
  // `type="xhtml"` content is markup inside a <div>; return it as HTML.
  if (node.attribs.type === "xhtml") return $(node).children().html()?.trim() || null;
  return text($, node);
}

function atomLink(node: Element, base: string, rel: string): string | null {
  const link = anyChildren(node, "link").find(
    (candidate) => (candidate.attribs.rel ?? "alternate") === rel,
  );
  return link?.attribs.href ? url(link.attribs.href, base) : null;
}

function atomPeople($: CheerioAPI, node: Element, base: string): FeedPerson[] {
  return [...anyChildren(node, "author"), ...anyChildren(node, "contributor")].map((person) => ({
    name: text($, anyChild(person, "name")),
    email: text($, anyChild(person, "email")),
    url: url(text($, anyChild(person, "uri")), base),
  }));
}

// ---------------------------------------------------------------------------
// JSON Feed 1.0 / 1.1

function parseJsonFeed(value: unknown, baseUrl: string): Feed {
  const feed = value as Record<string, unknown>;
  if (
    !feed ||
    typeof feed !== "object" ||
    typeof feed.version !== "string" ||
    !feed.version.includes("jsonfeed")
  ) {
    throw new SyntaxError("Not a JSON Feed: missing version");
  }
  const str = (input: unknown) => (typeof input === "string" && input !== "" ? input : null);
  const jsonPeople = (input: Record<string, unknown>): FeedPerson[] => {
    const list = Array.isArray(input.authors) ? input.authors : input.author ? [input.author] : [];
    return (list as Record<string, unknown>[]).map((person) => ({
      name: str(person?.name),
      email: null,
      url: url(str(person?.url), baseUrl),
    }));
  };
  return {
    format: "json",
    version: feed.version.split("/").at(-1) ?? null,
    title: str(feed.title),
    link: url(str(feed.home_page_url), baseUrl),
    feedUrl: url(str(feed.feed_url), baseUrl),
    description: str(feed.description),
    language: str(feed.language),
    updated: null,
    image: url(str(feed.icon) ?? str(feed.favicon), baseUrl),
    authors: jsonPeople(feed),
    items: (Array.isArray(feed.items) ? (feed.items as unknown[]) : [])
      // A malformed entry must not discard the whole feed.
      .filter(
        (item): item is Record<string, unknown> =>
          !!item && typeof item === "object" && !Array.isArray(item),
      )
      .map((item) => ({
        id: typeof item.id === "string" || typeof item.id === "number" ? String(item.id) : null,
        title: str(item.title),
        link: url(str(item.url) ?? str(item.external_url), baseUrl),
        summary: str(item.summary),
        content: str(item.content_html) ?? str(item.content_text),
        published: date(str(item.date_published)),
        updated: date(str(item.date_modified)),
        authors: jsonPeople(item),
        categories: Array.isArray(item.tags)
          ? item.tags.filter((tag): tag is string => typeof tag === "string")
          : [],
        enclosures: (Array.isArray(item.attachments)
          ? (item.attachments as Record<string, unknown>[])
          : []
        )
          .filter((attachment) => typeof attachment?.url === "string" && attachment.url !== "")
          .map((attachment) => ({
            url: url(attachment.url as string, baseUrl)!,
            type: str(attachment.mime_type),
            length: typeof attachment.size_in_bytes === "number" ? attachment.size_in_bytes : null,
          })),
        image: url(str(item.image) ?? str(item.banner_image), baseUrl),
      })),
  };
}

// ---------------------------------------------------------------------------
// Helpers

function localName(node: Element): string {
  const colon = node.name.indexOf(":");
  return colon === -1 ? node.name : node.name.slice(colon + 1);
}

/** Child elements named exactly `name` (`title`, `dc:creator`). */
function children(node: AnyNode | undefined, name: string): Element[] {
  if (!node) return [];
  return ((node as { children?: AnyNode[] }).children ?? []).filter(
    (candidate): candidate is Element =>
      candidate.type === "tag" && (candidate as Element).name === name,
  );
}

/** Child elements by local name, with or without a prefix (Atom documents may use `atom:entry`). */
function anyChildren(node: AnyNode | undefined, name: string): Element[] {
  if (!node) return [];
  return ((node as { children?: AnyNode[] }).children ?? []).filter(
    (candidate): candidate is Element =>
      candidate.type === "tag" && localName(candidate as Element) === name,
  );
}

function child(node: AnyNode | undefined, name: string): Element | undefined {
  return children(node, name)[0];
}

function anyChild(node: AnyNode | undefined, name: string): Element | undefined {
  return anyChildren(node, name)[0];
}

function text($: CheerioAPI, node: AnyNode | undefined): string | null {
  if (!node) return null;
  const value = $(node).text().trim();
  return value === "" ? null : value;
}

function url(value: string | null | undefined, base: string): string | null {
  if (!value) return null;
  return resolveUrl(value, base || undefined) ?? value;
}

function date(value: string | null): string | null {
  if (!value) return null;
  return toIsoDate(value) ?? value;
}

function number(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function xmlBase(node: Element, base: string): string {
  const declared = node.attribs["xml:base"];
  return declared ? (resolveUrl(declared, base || undefined) ?? base) : base;
}

function selfLink(node: Element, base: string): string | null {
  const link = [...children(node, "atom:link"), ...children(node, "link")].find(
    (candidate) => candidate.attribs.rel === "self" && candidate.attribs.href,
  );
  return link ? url(link.attribs.href!, base) : null;
}

function people($: CheerioAPI, node: Element | undefined, names: string[]): FeedPerson[] {
  if (!node) return [];
  return names.flatMap((name) =>
    children(node, name)
      .map((element) => text($, element))
      .filter((value): value is string => value !== null)
      .map(parsePerson),
  );
}

/** RSS `author` is `email (Name)` by spec; Dublin Core creators are plain names. */
function parsePerson(value: string): FeedPerson {
  const match = /^\s*([^\s()<>]+@[^\s()<>]+)\s*(?:\((.+)\))?\s*$/.exec(value);
  if (match) return { name: match[2]?.trim() ?? null, email: match[1]!, url: null };
  const angle = /^\s*(.+?)\s*<([^>]+@[^>]+)>\s*$/.exec(value);
  if (angle) return { name: angle[1]!, email: angle[2]!, url: null };
  return { name: value, email: null, url: null };
}

function enclosures(item: Element, base: string): FeedEnclosure[] {
  const fromEnclosure = children(item, "enclosure")
    .filter((node) => node.attribs.url)
    .map((node) => ({
      url: url(node.attribs.url!, base)!,
      type: node.attribs.type ?? null,
      length: number(node.attribs.length),
    }));
  const fromMedia = [
    ...children(item, "media:content"),
    ...children(child(item, "media:group"), "media:content"),
  ]
    .filter((node) => node.attribs.url)
    .map((node) => ({
      url: url(node.attribs.url!, base)!,
      type: node.attribs.type ?? null,
      length: number(node.attribs.fileSize),
    }));
  const seen = new Set<string>();
  return [...fromEnclosure, ...fromMedia].filter((enclosure) => {
    if (seen.has(enclosure.url)) return false;
    seen.add(enclosure.url);
    return true;
  });
}

function mediaImage(item: Element, base: string): string | null {
  const thumbnail =
    child(item, "media:thumbnail") ?? child(child(item, "media:group"), "media:thumbnail");
  if (thumbnail?.attribs.url) return url(thumbnail.attribs.url, base);
  const image = [...children(item, "media:content"), ...children(item, "enclosure")].find(
    (node) => node.attribs.medium === "image" || (node.attribs.type ?? "").startsWith("image/"),
  );
  if (image) return url(image.attribs.url ?? null, base);
  return url(child(item, "itunes:image")?.attribs.href ?? null, base);
}
