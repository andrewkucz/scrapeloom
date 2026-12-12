export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
  changefreq: string | null;
  priority: number | null;
  images: {
    loc: string;
    title: string | null;
    caption: string | null;
  }[];
  videos: {
    title: string | null;
    description: string | null;
    thumbnail: string | null;
    content: string | null;
    player: string | null;
    duration: number | null;
  }[];
  news: {
    title: string | null;
    published: string | null;
    publication: string | null;
  } | null;
  alternates: {
    hreflang: string;
    href: string;
  }[];
  /** URL of the sitemap this entry came from. */
  sitemap: string;
}
export interface ParsedSitemap {
  kind: "urlset" | "index" | "text" | "robots";
  entries: SitemapEntry[];
  /** Child sitemaps (from a sitemap index or robots.txt). */
  sitemaps: {
    loc: string;
    lastmod: string | null;
  }[];
}
export declare function parseSitemap(text: string, url: string): ParsedSitemap;
