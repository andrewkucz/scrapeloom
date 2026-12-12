/**
 * Open Graph grouped into objects, following the protocol's structured
 * property rules (https://ogp.me/#structured, https://ogp.me/#array):
 *
 * - `og:image`, `og:video`, and `og:audio` start a new object; following
 *   `og:image:width`, `og:image:alt`, ... describe the most recent one.
 * - Vertical namespaces (`article:*`, `book:*`, `profile:*`, `product:*`,
 *   `music:*`, `video:*`, ...) are grouped under their namespace.
 * - Repeated properties become arrays; numeric properties become numbers.
 *
 * ```json
 * { "title": "…", "type": "article",
 *   "image": [{ "url": "https://…/a.jpg", "width": 1200, "height": 630, "alt": "…" }],
 *   "article": { "published_time": "2024-01-01", "tag": ["a", "b"] } }
 * ```
 */
import type { CheerioAPI } from "cheerio/slim";
import { resolveUrl } from "../extract/urls.ts";
import { getOwn, setOwn } from "../formats/safe.ts";

export type OpenGraphObjects = Record<string, unknown>;

const MEDIA = new Set(["image", "video", "audio"]);
const NUMERIC = new Set(["width", "height", "duration", "track", "disc", "release_year"]);
const URL_KEYS = new Set(["url", "secure_url"]);
/** Properties that are arrays per the protocol, even with one value. */
const ARRAY_PROPERTIES = new Set([
  "og:locale:alternate",
  "article:author",
  "article:tag",
  "book:author",
  "book:tag",
  "video:actor",
  "video:director",
  "video:writer",
  "video:tag",
  "music:musician",
  "music:creator",
]);
const NAMESPACES =
  /^(?:og|article|book|profile|product|music|video|business|place|restaurant|fb):/i;

export function extractOpenGraphObjects($: CheerioAPI, baseUrl: string): OpenGraphObjects {
  const result: OpenGraphObjects = {};
  const current: Record<string, Record<string, unknown> | undefined> = {};

  $("meta[property], meta[name]").each((_, element) => {
    const $el = $(element);
    const property = ($el.attr("property") ?? $el.attr("name") ?? "").trim().toLowerCase();
    const content = $el.attr("content");
    if (content === undefined || !NAMESPACES.test(property)) return;
    const [namespace, ...rest] = property.split(":");
    const name = rest.join(":");
    if (!name) return;

    if (namespace === "og") {
      const [head, ...sub] = name.split(":");
      if (MEDIA.has(head!)) {
        const key = sub.join(":") || "url";
        let media = getOwn(current, head!) as Record<string, unknown> | undefined;
        // `og:image` (or a repeated `og:image:url`) starts a new object.
        if (!media || (key === "url" && "url" in media)) {
          media = {};
          current[head!] = media;
          const list = (getOwn(result, head!) as Record<string, unknown>[] | undefined) ?? [];
          list.push(media);
          setOwn(result, head!, list);
        }
        setOwn(media, key, convert(key, content, baseUrl));
        return;
      }
      addValue(result, name.replace(/:/g, "_"), convert(name, content, baseUrl), property);
      return;
    }

    let group = getOwn(result, namespace!) as Record<string, unknown> | undefined;
    if (!group || typeof group !== "object" || Array.isArray(group)) {
      group = {};
      setOwn(result, namespace!, group);
    }
    addValue(group, name.replace(/:/g, "_"), convert(name, content, baseUrl), property);
  });

  return result;
}

function addValue(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
  property: string,
): void {
  const existing = getOwn(target, key);
  if (existing === undefined) {
    setOwn(target, key, ARRAY_PROPERTIES.has(property) ? [value] : value);
  } else if (Array.isArray(existing)) {
    existing.push(value);
  } else {
    setOwn(target, key, [existing, value]);
  }
}

function convert(name: string, content: string, baseUrl: string): unknown {
  const last = name.split(":").at(-1)!;
  if (NUMERIC.has(last) && /^\s*\d+(?:\.\d+)?\s*$/.test(content)) return Number(content);
  if (URL_KEYS.has(last) || name === "url") return resolveUrl(content, baseUrl) ?? content;
  return content;
}
