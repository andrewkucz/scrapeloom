/**
 * Detection of hypermedia / linked-data JSON formats and discovery documents
 * for `inspect()`: JSON:API, ActivityStreams 2.0 collections, Hydra
 * collections, Web App Manifests, and llms.txt. Each detection proposes a
 * definition; `inspect()` verifies it against the response like any other.
 */
import { parseLlmsTxt } from "../formats/llms-txt.ts";
import type { Extractor, PaginationDefinition } from "../types/definition.ts";

export interface FormatProposal {
  title: string;
  description: string;
  slug: string;
  extract: Extractor;
  /** `next` pagination, added after verification (it needs pages inspect() did not fetch). */
  pagination?: PaginationDefinition;
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const AS2_CONTEXT = /^https?:\/\/www\.w3\.org\/ns\/activitystreams#?$/;
const AS2_COLLECTIONS = new Set([
  "Collection",
  "OrderedCollection",
  "CollectionPage",
  "OrderedCollectionPage",
]);

/** Proposals for JSON responses in a recognised hypermedia or manifest format. */
export function jsonFormatProposals(value: unknown, contentType: string | null): FormatProposal[] {
  if (!isObject(value)) return [];
  const type = (contentType ?? "").toLowerCase();
  const proposals: FormatProposal[] = [];

  // JSON:API: top-level `data` holding resource objects (`type` + attributes/relationships).
  const data = value.data;
  const resources = Array.isArray(data) ? data : isObject(data) ? [data] : [];
  const resourceLike = resources.some(
    (item) =>
      isObject(item) &&
      typeof item.type === "string" &&
      (isObject(item.attributes) || isObject(item.relationships)),
  );
  if (
    Object.hasOwn(value, "data") &&
    (type.includes("application/vnd.api+json") || isObject(value.jsonapi) || resourceLike)
  ) {
    const included = Array.isArray(value.included) ? value.included.length : 0;
    proposals.push({
      title: `JSON:API ${Array.isArray(data) ? `resources (${data.length})` : "resource"}`,
      description: `JSON:API primary data with attributes flattened${included ? ` and ${included} included resource(s) resolved into relationships` : ""}.`,
      slug: "jsonapi",
      extract: { transform: "jsonApi" },
      ...(isObject(value.links) && value.links.next
        ? { pagination: nextPagination("/links/next") }
        : {}),
    });
  }

  // ActivityStreams 2.0 collections (ActivityPub outboxes, followers, featured posts, ...).
  if (isActivityStreams(value, type) && typeof value.type === "string") {
    const items = Array.isArray(value.orderedItems)
      ? value.orderedItems
      : Array.isArray(value.items)
        ? value.items
        : undefined;
    if (AS2_COLLECTIONS.has(value.type) && items && items.length > 0) {
      proposals.push({
        title: `ActivityStreams ${value.type} items (${items.length})`,
        description: `Items of an ActivityStreams 2.0 ${value.type}${value.next ? ", following next pages" : ""}.`,
        slug: "activitystreams",
        extract: { first: [{ path: "/orderedItems" }, { path: "/items" }], all: true },
        ...(value.next ? { pagination: nextPagination("/next") } : {}),
      });
    }
  }

  // Hydra collections (API Platform): `hydra:member` (or `member` with a JSON-LD context).
  const prefixed = Array.isArray(value["hydra:member"]);
  if (prefixed || (Array.isArray(value.member) && value["@context"] !== undefined)) {
    const members = (prefixed ? value["hydra:member"] : value.member) as unknown[];
    const view = (prefixed ? value["hydra:view"] : value.view) as JsonObject | undefined;
    const next = isObject(view) ? (prefixed ? view["hydra:next"] : view.next) : undefined;
    proposals.push({
      title: `Hydra collection members (${members.length})`,
      description: `Members of a Hydra collection${next ? ", following hydra:next pages" : ""}.`,
      slug: "hydra",
      extract: { path: prefixed ? "/hydra:member" : "/member", all: true },
      ...(next
        ? { pagination: nextPagination(prefixed ? "/hydra:view/hydra:next" : "/view/next") }
        : {}),
    });
  }

  // W3C Web App Manifest.
  if (
    type.includes("application/manifest+json") ||
    ((typeof value.name === "string" || typeof value.short_name === "string") &&
      (typeof value.start_url === "string" || Array.isArray(value.icons)))
  ) {
    proposals.push({
      title: "Web app manifest",
      description:
        "Name, start URL, display mode, colors, and icons, with URLs resolved against the manifest.",
      slug: "manifest",
      extract: MANIFEST_EXTRACT,
    });
  }
  return proposals;
}

/** Name, start URL, display mode, colors, and icons of a Web App Manifest. */
export const MANIFEST_EXTRACT: Extractor = {
  fields: {
    name: { first: [{ path: "/name" }, { path: "/short_name" }] },
    shortName: { path: "/short_name" },
    startUrl: { path: "/start_url", transform: "url" },
    display: { path: "/display" },
    themeColor: { path: "/theme_color" },
    backgroundColor: { path: "/background_color" },
    icons: {
      path: "/icons",
      all: true,
      fields: {
        src: { path: "/src", transform: "url" },
        sizes: { path: "/sizes" },
        type: { path: "/type" },
      },
    },
  },
};

/** Proposals for text responses: llms.txt. */
export function textFormatProposals(text: string, url: string): FormatProposal[] {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    // Not absolute.
  }
  const parsed = parseLlmsTxt(text, url);
  const links = parsed?.sections.reduce((count, section) => count + section.links.length, 0) ?? 0;
  if (!parsed || (!/llms(?:-full)?\.txt$/i.test(path) && (parsed.title === null || links === 0)))
    return [];
  return [
    {
      title: `llms.txt${parsed.title ? ` (${parsed.title})` : ""}`,
      description: `${parsed.sections.length} section(s) with ${links} link(s), parsed per llmstxt.org.`,
      slug: "llms-txt",
      extract: { transform: "llmsTxt" },
    },
  ];
}

function isActivityStreams(value: JsonObject, contentType: string): boolean {
  if (contentType.includes("application/activity+json")) return true;
  const context = value["@context"];
  return (Array.isArray(context) ? context : [context]).some(
    (item) => typeof item === "string" && AS2_CONTEXT.test(item),
  );
}

function nextPagination(pointer: string): PaginationDefinition {
  return { type: "next", next: { path: pointer }, maxPages: 5 };
}
