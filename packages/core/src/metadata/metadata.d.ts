/**
 * Page metadata in one normalized object: document title, `<meta>` tags,
 * Open Graph (https://ogp.me), Twitter Cards, Dublin Core, links (canonical,
 * alternates, feeds, icons), JSON-LD, and WHATWG microdata.
 */
import type { CheerioAPI } from "cheerio/slim";
import { type MicrodataItem } from "./microdata.ts";
import { type OpenGraphObjects } from "./open-graph.ts";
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
export declare function extractMetadata($: CheerioAPI, url: string, baseUrl: string): PageMetadata;
