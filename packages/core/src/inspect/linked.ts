/**
 * Linked machine-readable endpoints for `inspect()`: other representations
 * of a page's data that the page advertises, with `<link>` elements or HTTP
 * `Link` headers (RFC 8288). oEmbed, the WordPress REST API, ActivityPub /
 * ActivityStreams, the Web App Manifest, and other JSON alternates. Like
 * route data, nothing is guessed: every endpoint comes from a link, and the
 * one derived URL (the WordPress posts collection) is the documented route
 * under the advertised API root.
 */
import { mediaType } from "../http/charset.ts";
import type { Extractor, PaginationDefinition, SourceDefinition } from "../types/definition.ts";
import { jsonFormatProposals, MANIFEST_EXTRACT } from "./hypermedia.ts";

export type LinkedEndpointKind =
  | "oembed"
  | "wordpress-api"
  | "wordpress-resource"
  | "activitypub"
  | "manifest"
  | "alternate";

/** A machine-readable endpoint the page links to. */
export interface LinkedEndpoint {
  /**
   * `oembed` (`application/json+oembed` / `text/xml+oembed`), `wordpress-api`
   * (`rel="https://api.w.org/"`, the REST API root), `wordpress-resource`
   * (the REST API resource for this post, page, or term), `activitypub`
   * (an `application/activity+json` alternate), `manifest` (`rel="manifest"`),
   * or `alternate` (another JSON alternate).
   */
  kind: LinkedEndpointKind;
  /** The link target, resolved. */
  url: string;
  /** The link's relation types (lowercased). */
  rel: string[];
  /** The advertised media type. */
  type?: string;
  title?: string;
  /** Where the link was found: a `<link>` element, the `Link` response header, or both. */
  sources: ("html" | "header")[];
  /** What it is and what `inspect()` proposes from it. */
  summary: string;
  /**
   * The HTTP status of the request `inspect()` made for it (`fetchEndpoints`;
   * for `wordpress-api`, the `wp/v2/posts` collection); `null` when it was
   * not fetched or the request failed.
   */
  status: number | null;
}

/** A link from a `<link>` element (`PageLink`) or a `Link` header (`WebLink`). */
export interface LinkLike {
  href: string;
  rel: string[];
  type?: string;
  title?: string;
  /** `Link` header context; links about another resource are ignored. */
  anchor?: string;
}

/** The request `inspect()` makes for an endpoint. */
export interface EndpointRequest {
  url: string;
  accept: string;
}

/** Definition parts reading a fetched endpoint. */
export interface LinkedProposal {
  title: string;
  description: string;
  slug: string;
  source: SourceDefinition;
  extract: Extractor;
  pagination?: PaginationDefinition;
}

export const ACTIVITY_ACCEPT =
  'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams";q=0.9';
const JSON_ACCEPT = "application/json, */*;q=0.8";
const MANIFEST_ACCEPT = "application/manifest+json, application/json;q=0.9, */*;q=0.8";
const WORDPRESS_REL = "https://api.w.org/";
const ACTIVITY_STREAMS_PROFILE = /profile\s*=\s*"?https?:\/\/www\.w3\.org\/ns\/activitystreams/i;
const ORDER: LinkedEndpointKind[] = [
  "oembed",
  "wordpress-resource",
  "wordpress-api",
  "activitypub",
  "manifest",
  "alternate",
];

/**
 * Classifies the page's `<link>` elements and `Link` header links, merging
 * the two (one entry per kind and URL), most useful first.
 */
export function discoverLinkedEndpoints(
  htmlLinks: readonly LinkLike[],
  headerLinks: readonly LinkLike[],
  pageUrl: string,
): LinkedEndpoint[] {
  const links = [
    ...htmlLinks.map((link) => ({ link, source: "html" as const })),
    ...headerLinks
      .filter((link) => link.anchor === undefined || sameResource(link.anchor, pageUrl))
      .map((link) => ({ link, source: "header" as const })),
  ].filter(({ link }) => /^https?:/i.test(link.href));

  // WordPress API roots first: alternates under them are WordPress resources.
  const roots = links
    .filter(({ link }) => link.rel.includes(WORDPRESS_REL))
    .map(({ link }) => link.href);

  const endpoints = new Map<string, LinkedEndpoint>();
  for (const { link, source } of links) {
    const kind = classify(link, roots);
    if (!kind) continue;
    const key = `${kind} ${link.href}`;
    const existing = endpoints.get(key);
    if (existing) {
      if (!existing.sources.includes(source)) existing.sources.push(source);
      existing.type ??= link.type;
      existing.title ??= link.title;
      continue;
    }
    endpoints.set(key, {
      kind,
      url: link.href,
      rel: link.rel,
      ...(link.type !== undefined ? { type: link.type } : {}),
      ...(link.title !== undefined ? { title: link.title } : {}),
      sources: [source],
      summary: summary(kind, link),
      status: null,
    });
  }
  return [...endpoints.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

function classify(link: LinkLike, wordpressRoots: string[]): LinkedEndpointKind | undefined {
  const type = mediaType(link.type ?? null);
  if (link.rel.includes("manifest")) return "manifest";
  if (link.rel.includes(WORDPRESS_REL)) return "wordpress-api";
  if (/^(?:application|text)\/(?:json|xml)\+oembed$/.test(type)) return "oembed";
  if (!link.rel.includes("alternate")) return undefined;
  if (
    type === "application/activity+json" ||
    (type === "application/ld+json" && ACTIVITY_STREAMS_PROFILE.test(link.type ?? ""))
  )
    return "activitypub";
  if (type === "application/json" && isWordPressResource(link.href, wordpressRoots))
    return "wordpress-resource";
  if (isJsonType(type) && type !== "application/feed+json") return "alternate";
  return undefined;
}

function isWordPressResource(url: string, roots: string[]): boolean {
  if (roots.some((root) => url.startsWith(root) && url !== root)) return true;
  try {
    const parsed = new URL(url);
    return (
      /\/wp-json\/./.test(parsed.pathname) ||
      (parsed.searchParams.get("rest_route") ?? "").length > 1
    );
  } catch {
    return false;
  }
}

function isJsonType(type: string): boolean {
  return type === "application/json" || /^application\/[\w.+-]+\+json$/.test(type);
}

function sameResource(a: string, b: string): boolean {
  try {
    const first = new URL(a);
    const second = new URL(b);
    first.hash = second.hash = "";
    return first.href === second.href;
  } catch {
    return false;
  }
}

function summary(kind: LinkedEndpointKind, link: LinkLike): string {
  switch (kind) {
    case "oembed":
      return mediaType(link.type ?? null).includes("json")
        ? "oEmbed JSON endpoint: title, author, provider, thumbnail, and embed HTML for this page."
        : "oEmbed XML endpoint (not fetched: the JSON one carries the same data).";
    case "wordpress-api":
      return `WordPress REST API root. The posts collection is ${wordpressPostsUrl(link.href)}.`;
    case "wordpress-resource":
      return "WordPress REST API resource for this post, page, or term.";
    case "activitypub":
      return "ActivityPub / ActivityStreams representation (requested with Accept: application/activity+json). Servers that require signed requests answer 401.";
    case "manifest":
      return "Web App Manifest: name, start URL, display mode, colors, and icons.";
    case "alternate":
      return `JSON alternate representation (${link.type ?? "JSON"}).`;
  }
}

/** The request `inspect()` makes for an endpoint (`undefined`: not fetched). */
export function endpointRequest(endpoint: LinkedEndpoint): EndpointRequest | undefined {
  switch (endpoint.kind) {
    case "oembed":
      return endpoint.type && mediaType(endpoint.type).includes("json")
        ? { url: endpoint.url, accept: JSON_ACCEPT }
        : undefined;
    case "wordpress-api":
      return { url: wordpressPostsUrl(endpoint.url), accept: JSON_ACCEPT };
    case "wordpress-resource":
      return { url: endpoint.url, accept: JSON_ACCEPT };
    case "activitypub":
      return { url: endpoint.url, accept: ACTIVITY_ACCEPT };
    case "manifest":
      return { url: endpoint.url, accept: MANIFEST_ACCEPT };
    case "alternate":
      return {
        url: endpoint.url,
        accept: endpoint.type
          ? `${endpoint.type.replace(/[\r\n]/g, "")}, application/json;q=0.9, */*;q=0.8`
          : JSON_ACCEPT,
      };
  }
}

/**
 * The posts collection under a WordPress REST API root: `<root>wp/v2/posts`,
 * or `?rest_route=/wp/v2/posts` on sites without pretty permalinks.
 */
export function wordpressPostsUrl(root: string): string {
  try {
    const url = new URL(root);
    if (url.searchParams.has("rest_route")) {
      url.searchParams.set("rest_route", "/wp/v2/posts");
      return url.href;
    }
    url.search = "";
    url.hash = "";
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return new URL("wp/v2/posts", url).href;
  } catch {
    return root;
  }
}

/** `next` pagination on the `Link` header's `rel="next"` link (RFC 8288). */
export const LINK_HEADER_PAGINATION: PaginationDefinition = {
  type: "next",
  next: { from: "response", jsonata: "links['next' in rel][0].href" },
  maxPages: 5,
};

/**
 * The definition parts reading a fetched endpoint, chosen from its content;
 * `undefined` when the response is not JSON.
 */
export function linkedProposal(
  endpoint: LinkedEndpoint,
  response: { url: string; body: string; contentType: string | null; links: LinkLike[] },
): LinkedProposal | undefined {
  let value: unknown;
  try {
    value = JSON.parse(response.body.replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
  const url = templateUrl(response.url);
  const object = isObject(value) ? value : undefined;
  const hasNext = response.links.some((link) => link.rel.includes("next"));

  switch (endpoint.kind) {
    case "oembed": {
      const type = typeof object?.type === "string" ? object.type : undefined;
      const provider = typeof object?.provider_name === "string" ? object.provider_name : undefined;
      return {
        title: `oEmbed${type ? ` ${type}` : ""}${provider ? ` (${provider})` : ""}`,
        description:
          'The page\'s oEmbed data from the JSON endpoint it advertises with <link type="application/json+oembed">: type, title, author, provider, thumbnail, size, and embed HTML. The endpoint URL carries the page URL in its query; to read any page of the provider, use the "oembed" definition in @scrapeloom/definitions, which discovers the endpoint from the page.',
        slug: "oembed",
        source: { type: "json", url },
        extract: OEMBED_EXTRACT,
      };
    }
    case "wordpress-resource": {
      const rendered = isObject(object?.title) && typeof object.title.rendered === "string";
      const kind = typeof object?.type === "string" ? object.type : "resource";
      return {
        title: `WordPress REST API ${rendered ? kind : "resource"}${typeof object?.id === "number" ? ` (id ${object.id})` : ""}`,
        description: rendered
          ? `This ${kind} from the WordPress REST API (the alternate the page links to): title, content, excerpt, link, slug, dates, author, and category/tag ids. For the site's posts, newest first, use the "wordpress-posts" definition in @scrapeloom/definitions.`
          : `This page's WordPress REST API resource (the alternate the page links to). For the site's posts, use the "wordpress-posts" definition in @scrapeloom/definitions.`,
        slug: rendered ? `wordpress-${slugify(kind)}` : "wordpress-resource",
        source: { type: "json", url },
        extract: rendered ? { fields: { ...WORDPRESS_POST_FIELDS, content: CONTENT } } : {},
      };
    }
    case "wordpress-api": {
      if (!Array.isArray(value) || value.length === 0) return undefined;
      return {
        title: `WordPress posts (${value.length}${hasNext ? "+" : ""})`,
        description: `The site's posts from the WordPress REST API (wp/v2/posts under the API root the page links to), newest first${hasNext ? ", following the Link header's next page" : ""}. The "wordpress-posts" definition in @scrapeloom/definitions does the same for any WordPress site, with page size and search inputs.`,
        slug: "wordpress-posts",
        source: { type: "json", url },
        extract: { all: true, fields: WORDPRESS_POST_FIELDS },
        ...(hasNext ? { pagination: LINK_HEADER_PAGINATION } : {}),
      };
    }
    case "activitypub": {
      const source: SourceDefinition = {
        type: "json",
        url,
        request: { headers: { Accept: ACTIVITY_ACCEPT } },
      };
      const collection = jsonFormatProposals(value, "application/activity+json").find(
        (proposal) => proposal.slug === "activitystreams",
      );
      if (collection)
        return {
          ...collection,
          slug: "activitypub",
          source,
        };
      const type = typeof object?.type === "string" ? object.type : undefined;
      if (!object || !type) return undefined;
      if (ACTOR_TYPES.has(type))
        return {
          title: `ActivityPub actor (${type})`,
          description: `The account's ActivityPub actor profile, requested with Accept: application/activity+json: id, username, name, bio, profile URL, avatar, and its outbox URL. For its public posts, use the "activitypub-outbox" definition in @scrapeloom/definitions, which follows the outbox. Servers in authorized-fetch mode reject unsigned requests.`,
          slug: "activitypub",
          source,
          extract: { fields: ACTOR_FIELDS },
        };
      return {
        title: `ActivityPub ${type}`,
        description: `The ActivityStreams ${type} behind this page, requested with Accept: application/activity+json: id, URL, author, dates, content, content warning, and attachments. The "activitypub-outbox" definition in @scrapeloom/definitions reads an account's posts.`,
        slug: "activitypub",
        source,
        extract: { fields: OBJECT_FIELDS },
      };
    }
    case "manifest":
      if (!object) return undefined;
      return {
        title: "Web app manifest",
        description:
          'The Web App Manifest the page links with <link rel="manifest">: name, start URL, display mode, colors, and icons, with URLs resolved against the manifest. The "web-app-manifest" definition in @scrapeloom/definitions discovers it from any page of the site and applies the W3C processing rules (defaults, scope, id).',
        slug: "manifest",
        source: { type: "json", url },
        extract: MANIFEST_EXTRACT,
      };
    case "alternate": {
      const label = `${endpoint.type ?? "JSON"}${endpoint.title ? `, "${endpoint.title}"` : ""}`;
      const format = jsonFormatProposals(value, response.contentType)[0];
      if (format)
        return {
          ...format,
          title: `${format.title} (linked alternate)`,
          description: `${format.description} From the page's ${label} alternate.`,
          source: { type: "json", url },
        };
      return {
        title: `Linked JSON alternate (${label})`,
        description: `The JSON alternate representation the page links to (${label}).`,
        slug: "alternate",
        source: { type: "json", url },
        extract: {},
      };
    }
  }
}

// ---------------------------------------------------------------------------

/** The `oembed` curated definition's fields. */
const OEMBED_EXTRACT: Extractor = {
  fields: {
    type: { path: "/type" },
    title: { path: "/title" },
    authorName: { path: "/author_name" },
    authorUrl: { path: "/author_url" },
    providerName: { path: "/provider_name" },
    providerUrl: { path: "/provider_url" },
    thumbnailUrl: { path: "/thumbnail_url" },
    width: { path: "/width", transform: "integer" },
    height: { path: "/height", transform: "integer" },
    html: { path: "/html" },
  },
};

/** The `wordpress-posts` curated definition's fields. */
const WORDPRESS_POST_FIELDS: Record<string, Extractor> = {
  id: { path: "/id" },
  title: { path: "/title/rendered", transform: "stripTags" },
  excerpt: { path: "/excerpt/rendered", transform: "stripTags" },
  link: { path: "/link" },
  slug: { path: "/slug" },
  publishedAt: { path: "/date_gmt", transform: "date" },
  modifiedAt: { path: "/modified_gmt", transform: "date" },
  author: { path: "/author" },
  categories: { path: "/categories", default: [] },
  tags: { path: "/tags", default: [] },
};

const CONTENT: Extractor = { path: "/content/rendered" };

const ACTOR_TYPES = new Set(["Person", "Service", "Application", "Group", "Organization"]);

const FIRST_URL =
  "( $u := $type(url) = 'array' ? url[0] : url; $type($u) = 'object' ? $u.href : $u )";

/** The `activitypub-outbox` curated definition's actor fields, plus the outbox URL. */
const ACTOR_FIELDS: Record<string, Extractor> = {
  id: { path: "/id" },
  type: { path: "/type" },
  username: { path: "/preferredUsername" },
  name: { path: "/name" },
  summary: { path: "/summary", transform: "stripTags" },
  url: { jsonata: FIRST_URL },
  icon: {
    jsonata: "( $i := $type(icon) = 'array' ? icon[0] : icon; $type($i) = 'object' ? $i.url : $i )",
  },
  published: { path: "/published", transform: "date" },
  outbox: { path: "/outbox" },
};

/** An ActivityStreams object (Note, Article, ...), named like `activitypub-outbox`'s activities. */
const OBJECT_FIELDS: Record<string, Extractor> = {
  id: { path: "/id" },
  type: { path: "/type" },
  url: { jsonata: FIRST_URL },
  attributedTo: {
    jsonata:
      "( $a := $type(attributedTo) = 'array' ? attributedTo[0] : attributedTo; $type($a) = 'object' ? $a.id : $a )",
  },
  published: { path: "/published", transform: "date" },
  name: { path: "/name" },
  content: { path: "/content" },
  summary: { path: "/summary" },
  sensitive: { path: "/sensitive" },
  inReplyTo: { jsonata: "( $r := inReplyTo; $type($r) = 'object' ? $r.id : $r )" },
  attachments: {
    path: "/attachment",
    all: true,
    fields: {
      type: { path: "/type" },
      mediaType: { path: "/mediaType" },
      url: { jsonata: "$type(url) = 'string' ? url : url.href" },
      description: { path: "/name" },
    },
  },
};

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "resource"
  );
}

/** Escapes `{`/`}` so a literal URL is a valid URI template. */
function templateUrl(url: string): string {
  return url.replace(/[{}]/g, (char) => encodeURIComponent(char));
}
