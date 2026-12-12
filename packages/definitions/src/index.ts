/**
 * @scrapeloom/definitions — curated, tested definitions for @scrapeloom/core.
 *
 * ```ts
 * import { run } from "@scrapeloom/core";
 * import { product, type OutputOf } from "@scrapeloom/definitions";
 *
 * const data = await run<OutputOf<typeof product>>(product, { inputs: { url } });
 * ```
 *
 * Every definition is also published as plain JSON:
 * `@scrapeloom/definitions/definitions/<name>.json`.
 *
 * @packageDocumentation
 */
import { matchDefinitionUrl, type ScraperDefinition, type UrlMatchKind } from "@scrapeloom/core";
import activitypubOutboxJson from "../definitions/activitypub-outbox.json" with { type: "json" };
import articleJson from "../definitions/article.json" with { type: "json" };
import articleTextJson from "../definitions/article-text.json" with { type: "json" };
import breadcrumbsJson from "../definitions/breadcrumbs.json" with { type: "json" };
import eventJson from "../definitions/event.json" with { type: "json" };
import feedJson from "../definitions/feed.json" with { type: "json" };
import githubRepositoryJson from "../definitions/github-repository.json" with { type: "json" };
import hackerNewsTopJson from "../definitions/hacker-news-top.json" with { type: "json" };
import icalEventsJson from "../definitions/ical-events.json" with { type: "json" };
import jobPostingJson from "../definitions/job-posting.json" with { type: "json" };
import jsonapiCollectionJson from "../definitions/jsonapi-collection.json" with { type: "json" };
import llmsTxtJson from "../definitions/llms-txt.json" with { type: "json" };
import npmPackageJson from "../definitions/npm-package.json" with { type: "json" };
import oembedJson from "../definitions/oembed.json" with { type: "json" };
import pageMetadataJson from "../definitions/page-metadata.json" with { type: "json" };
import productJson from "../definitions/product.json" with { type: "json" };
import recipeJson from "../definitions/recipe.json" with { type: "json" };
import shopifyProductJson from "../definitions/shopify-product.json" with { type: "json" };
import shopifyProductsJson from "../definitions/shopify-products.json" with { type: "json" };
import sitemapUrlsJson from "../definitions/sitemap-urls.json" with { type: "json" };
import webAppManifestJson from "../definitions/web-app-manifest.json" with { type: "json" };
import wikipediaSummaryJson from "../definitions/wikipedia-summary.json" with { type: "json" };
import wordpressPostsJson from "../definitions/wordpress-posts.json" with { type: "json" };
import type {
  ActivityPubOutboxOutput,
  ArticleOutput,
  ArticleTextOutput,
  BreadcrumbOutput,
  EventOutput,
  FeedOutput,
  GithubRepositoryOutput,
  HackerNewsStoryOutput,
  ICalEventsOutput,
  JobPostingOutput,
  JsonApiResource,
  LlmsTxtOutput,
  NpmPackageOutput,
  OembedOutput,
  PageMetadataOutput,
  ProductOutput,
  RecipeOutput,
  ShopifyProductOutput,
  ShopifyProductsItem,
  ShopifyStoreInputs,
  SitemapUrlOutput,
  UrlInputs,
  WebAppManifestOutput,
  WikipediaSummaryOutput,
  WordpressPostOutput,
} from "./types.ts";

export type * from "./types.ts";

/**
 * A curated definition. The output and input types are attached for
 * TypeScript only (see {@link OutputOf} and {@link InputsOf}).
 */
export type CuratedDefinition<
  TOutput = unknown,
  TInputs = Record<string, unknown>,
> = ScraperDefinition & {
  /** Type-level only; never present at runtime. */
  readonly "~types"?: { output: TOutput; inputs: TInputs };
};

/** The output type of a curated definition: `run<OutputOf<typeof product>>(product, ...)`. */
export type OutputOf<D> =
  D extends CuratedDefinition<infer TOutput, infer _TInputs> ? TOutput : unknown;

/** The inputs type of a curated definition. */
export type InputsOf<D> =
  D extends CuratedDefinition<infer _TOutput, infer TInputs> ? TInputs : Record<string, unknown>;

/** The public posts of a fediverse account (Mastodon, Pleroma, Misskey, Pixelfed, ...) through ActivityPub: the actor profile, then its ActivityStreams outbox, following first/next pages: activity type, date, and the post's URL, HTML content, content warning, attachments, and hashtags. */
export const activitypubOutbox = activitypubOutboxJson as unknown as CuratedDefinition<
  ActivityPubOutboxOutput,
  UrlInputs
>;
/** News and blog article metadata — headline, authors, dates, section, keywords, publisher, image, word count — from schema.org Article JSON-LD (Article, NewsArticle, BlogPosting, ...) with Open Graph and HTML fallbacks. Does not include body text; see article-text. */
export const article = articleJson as unknown as CuratedDefinition<ArticleOutput, UrlInputs>;
/** The readable main text of an article page (Mozilla Readability): title, byline, excerpt, plain text, and cleaned HTML. Requires the optional peer dependencies @mozilla/readability and linkedom. */
export const articleText = articleTextJson as unknown as CuratedDefinition<
  ArticleTextOutput,
  UrlInputs
>;
/** The breadcrumb trail of a page as an ordered list of { position, name, url }, from schema.org BreadcrumbList JSON-LD, then microdata, then common breadcrumb markup (nav[aria-label=breadcrumb], .breadcrumb). */
export const breadcrumbs = breadcrumbsJson as unknown as CuratedDefinition<
  BreadcrumbOutput[],
  UrlInputs
>;
/** Events (concerts, conferences, meetups) from any page with schema.org Event JSON-LD: name, dates, status, attendance mode, venue and address, organizer, performers, and ticket offers. Returns every event on the page. */
export const event = eventJson as unknown as CuratedDefinition<EventOutput[], UrlInputs>;
/** Any RSS (0.9x, 1.0, 2.0), Atom, or JSON Feed, normalized: feed title, link, and items with title, link, dates, summary, authors, categories, and image. */
export const feed = feedJson as unknown as CuratedDefinition<FeedOutput, UrlInputs>;
/** A GitHub repository via the official REST API: description, stars, forks, issues, language, license, topics, dates, and latest release. Pass a token for private repositories or higher rate limits; it is sent as an Authorization header and never logged. */
export const githubRepository = githubRepositoryJson as unknown as CuratedDefinition<
  GithubRepositoryOutput,
  { owner: string; repo: string; token?: string }
>;
/** The current top stories on Hacker News via the official public API (hacker-news.firebaseio.com): title, URL, score, author, comment count, and time, fetching each story concurrently. */
export const hackerNewsTop = hackerNewsTopJson as unknown as CuratedDefinition<
  HackerNewsStoryOutput[],
  { limit?: number }
>;
/** Events from any iCalendar (.ics) file or webcal:// subscription feed (Google Calendar, Outlook, Meetup, event plugins): calendar name and time zone, and every event with title, description, start/end (ISO 8601, UTC when the time zone is known), all-day flag, location, URL, status, organizer, categories, and its raw recurrence rule and excluded dates (recurrences are not expanded). */
export const icalEvents = icalEventsJson as unknown as CuratedDefinition<
  ICalEventsOutput,
  UrlInputs
>;
/** A job posting from any careers page or job board with schema.org JobPosting JSON-LD (required for Google Jobs): title, company, locations, remote flag, employment type, salary range, dates, and description text. */
export const jobPosting = jobPostingJson as unknown as CuratedDefinition<
  JobPostingOutput,
  UrlInputs
>;
/** Every resource from any JSON:API endpoint, following links.next pages: { id, type, ...attributes }, with relationships replaced by the included resources (or { id, type } identifiers). */
export const jsonapiCollection = jsonapiCollectionJson as unknown as CuratedDefinition<
  JsonApiResource[],
  UrlInputs
>;
/** A site's llms.txt (llmstxt.org), parsed: title, summary, details, and each section's links with title, absolute URL, and notes; the "Optional" section is flagged. */
export const llmsTxt = llmsTxtJson as unknown as CuratedDefinition<LlmsTxtOutput, UrlInputs>;
/** An npm package from the public registry: latest version, description, license, repository, homepage, keywords, maintainers, version count, publish dates, and weekly downloads (from the npm downloads API). */
export const npmPackage = npmPackageJson as unknown as CuratedDefinition<
  NpmPackageOutput,
  { name: string }
>;
/** oEmbed data for a media page (videos, posts, slides, ...): discovers the page's oEmbed endpoint from its <link type="application/json+oembed"> tag and returns type, title, author, provider, thumbnail, dimensions, and embed HTML. */
export const oembed = oembedJson as unknown as CuratedDefinition<OembedOutput, UrlInputs>;
/** Normalized metadata for any web page — title, description, image, site name, type, author, dates, canonical URL, language, keywords, icon and feeds — with fallbacks across Open Graph, Twitter Cards, JSON-LD, Dublin Core, and plain HTML. */
export const pageMetadata = pageMetadataJson as unknown as CuratedDefinition<
  PageMetadataOutput,
  UrlInputs
>;
/** A product page on any shop: name, brand, SKU/GTIN, price, currency, availability, rating, images, and URL — from schema.org Product JSON-LD, then microdata, then Open Graph product tags, then common HTML patterns. */
export const product = productJson as unknown as CuratedDefinition<ProductOutput, UrlInputs>;
/** A recipe from any cooking site: name, author, times, yield, ingredients, step-by-step instructions, cuisine, category, nutrition, and rating — from schema.org Recipe JSON-LD (used by virtually every recipe site for search results). */
export const recipe = recipeJson as unknown as CuratedDefinition<RecipeOutput, UrlInputs>;
/** A product from any Shopify storefront via its public product JSON endpoint (/products/<handle>.js): title, vendor, type, tags, price range, availability, options, variants, and images. Prices are in the store currency's major unit. */
export const shopifyProduct = shopifyProductJson as unknown as CuratedDefinition<
  ShopifyProductOutput,
  ShopifyStoreInputs & { handle: string }
>;
/** Every product of a Shopify storefront via its public /products.json endpoint, 250 per page, following pages until an empty one: id, title, handle, URL, vendor, type, tags, price, availability, first image, and timestamps. */
export const shopifyProducts = shopifyProductsJson as unknown as CuratedDefinition<
  ShopifyProductsItem[],
  ShopifyStoreInputs & { limit?: number }
>;
/** Every URL listed in a site's sitemaps, with last-modified dates. Accepts a sitemap, a sitemap index (followed recursively, up to 50 sitemaps), a .xml.gz file, or robots.txt. */
export const sitemapUrls = sitemapUrlsJson as unknown as CuratedDefinition<
  SitemapUrlOutput[],
  UrlInputs
>;
/** The Web App Manifest of an installable site, discovered through <link rel="manifest">: name, id, start URL and scope (processed as browsers do), display mode, colors, icons, screenshots, shortcuts, and related apps, with URLs resolved. */
export const webAppManifest = webAppManifestJson as unknown as CuratedDefinition<
  WebAppManifestOutput,
  UrlInputs
>;
/** The summary of a Wikipedia article via the official REST API (any language edition): title, short description, lead-paragraph extract, thumbnail, page URL, and last-modified time. Wikimedia asks API clients to identify themselves; pass a userAgent with contact details. */
export const wikipediaSummary = wikipediaSummaryJson as unknown as CuratedDefinition<
  WikipediaSummaryOutput,
  { title: string; lang?: string; userAgent?: string }
>;
/** Posts from any WordPress site with the REST API enabled (/wp-json/wp/v2/posts), newest first, following pages: id, title, excerpt, link, slug, dates, author id, and category/tag ids. */
export const wordpressPosts = wordpressPostsJson as unknown as CuratedDefinition<
  WordpressPostOutput[],
  { site: string; perPage?: number; search?: string }
>;

/** Every curated definition, by name. */
export const definitions = {
  "activitypub-outbox": activitypubOutbox,
  article: article,
  "article-text": articleText,
  breadcrumbs: breadcrumbs,
  event: event,
  feed: feed,
  "github-repository": githubRepository,
  "hacker-news-top": hackerNewsTop,
  "ical-events": icalEvents,
  "job-posting": jobPosting,
  "jsonapi-collection": jsonapiCollection,
  "llms-txt": llmsTxt,
  "npm-package": npmPackage,
  oembed: oembed,
  "page-metadata": pageMetadata,
  product: product,
  recipe: recipe,
  "shopify-product": shopifyProduct,
  "shopify-products": shopifyProducts,
  "sitemap-urls": sitemapUrls,
  "web-app-manifest": webAppManifest,
  "wikipedia-summary": wikipediaSummary,
  "wordpress-posts": wordpressPosts,
} as const;

export type DefinitionName = keyof typeof definitions;

/** A catalog entry describing one curated definition. */
export interface CatalogEntry {
  name: DefinitionName;
  description: string;
  category: string;
  tags: string[];
  /** Input names; required ones first. */
  inputs: { name: string; required: boolean; description?: string }[];
  /** Optional peer dependencies the definition needs (e.g. Readability). */
  requires: string[];
}

/** A summary of every curated definition, for listings and pickers. */
export const catalog: readonly CatalogEntry[] = Object.values(definitions).map((definition) => {
  const schema = (definition.inputs ?? {}) as {
    properties?: Record<string, { description?: string }>;
    required?: string[];
  };
  const required = new Set(schema.required ?? []);
  const metadata = (definition.metadata ?? {}) as {
    category?: string;
    tags?: string[];
    requires?: string[];
  };
  return {
    name: definition.name as DefinitionName,
    description: definition.description ?? "",
    category: metadata.category ?? "other",
    tags: metadata.tags ?? [],
    inputs: Object.entries(schema.properties ?? {})
      .map(([name, property]) => ({
        name,
        required: required.has(name),
        ...(property.description ? { description: property.description } : {}),
      }))
      .sort((a, b) => Number(b.required) - Number(a.required)),
    requires: metadata.requires ?? [],
  };
});

/** Looks up a curated definition by name. */
export function getDefinition<N extends DefinitionName>(name: N): (typeof definitions)[N];
export function getDefinition(name: string): CuratedDefinition | undefined;
export function getDefinition(name: string): CuratedDefinition | undefined {
  return Object.hasOwn(definitions, name)
    ? (definitions[name as DefinitionName] as unknown as CuratedDefinition)
    : undefined;
}

/** A curated definition that accepts a URL, with the inputs the URL implies. */
export interface DefinitionMatch {
  name: DefinitionName;
  definition: CuratedDefinition;
  /** Inputs derived from the URL; pass the URL itself as `run(definition, { url })`. */
  inputs: Record<string, unknown>;
  /**
   * `pattern`: the definition's `urlPattern` matched (site-specific, most precise).
   * `input`: a generic definition that takes any page URL (`page-metadata`, `product`, ...).
   */
  match: UrlMatchKind;
}

const MATCH_ORDER: Record<UrlMatchKind, number> = { pattern: 0, template: 1, input: 2 };

/**
 * The curated definitions that can scrape `url`, most specific first:
 * site-specific definitions whose `urlPattern` matches, then generic ones
 * that accept any page URL.
 *
 * ```ts
 * const [best] = findDefinitions("https://github.com/octo-org/hello-world");
 * // best.name === "github-repository", best.inputs === { owner: "octo-org", repo: "hello-world" }
 * const data = await run(best.definition, { url });
 * ```
 */
export function findDefinitions(url: string): DefinitionMatch[] {
  const matches: DefinitionMatch[] = [];
  for (const [name, definition] of Object.entries(definitions)) {
    const match = matchDefinitionUrl(definition, url);
    if (match) {
      matches.push({
        name: name as DefinitionName,
        definition: definition as unknown as CuratedDefinition,
        inputs: match.inputs,
        match: match.match,
      });
    }
  }
  return matches.sort((a, b) => MATCH_ORDER[a.match] - MATCH_ORDER[b.match]);
}
