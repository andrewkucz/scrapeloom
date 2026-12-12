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
export declare function parseFeed(text: string, baseUrl: string): Feed;
