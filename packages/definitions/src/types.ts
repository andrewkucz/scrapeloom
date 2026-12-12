/**
 * Output and input types of the curated definitions. They describe what
 * each definition returns; missing values are `null` (lists are `[]`).
 */

export interface UrlInputs {
  /** The page (or feed/sitemap) URL. */
  url: string;
}

export interface PageMetadataOutput {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
  type: string | null;
  author: string | null;
  /** ISO 8601 (UTC). */
  publishedAt: string | null;
  modifiedAt: string | null;
  language: string | null;
  keywords: string[];
  icon: string | null;
  feeds: { url: string; type: string; title?: string }[];
}

export interface ArticleOutput {
  url: string | null;
  headline: string | null;
  description: string | null;
  authors: string[];
  publishedAt: string | null;
  modifiedAt: string | null;
  section: string | null;
  keywords: string[];
  publisher: string | null;
  image: string | null;
  wordCount: number | null;
  language: string | null;
  isPaywalled: boolean;
}

export interface ArticleTextOutput {
  title: string | null;
  byline: string | null;
  excerpt: string | null;
  siteName: string | null;
  publishedAt: string | null;
  language: string | null;
  /** Plain text with whitespace collapsed. */
  text: string | null;
  /** Cleaned article HTML. */
  html: string | null;
  /** Length of the text in characters. */
  length: number | null;
}

export type Availability =
  | "InStock"
  | "OutOfStock"
  | "PreOrder"
  | "BackOrder"
  | "LimitedAvailability"
  | "SoldOut"
  | "Discontinued"
  | "OnlineOnly"
  | "InStoreOnly";

export interface ProductOutput {
  name: string | null;
  brand: string | null;
  sku: string | null;
  gtin: string | null;
  description: string | null;
  price: number | null;
  /** ISO 4217 currency code. */
  currency: string | null;
  availability: Availability | null;
  rating: { value: number; count?: number } | null;
  images: string[];
  url: string | null;
}

export interface RecipeOutput {
  name: string;
  description: string | null;
  author: string | null;
  image: string | null;
  publishedAt: string | null;
  /** ISO 8601 durations, e.g. `PT15M`. */
  prepTime: string | null;
  cookTime: string | null;
  totalTime: string | null;
  yield: string | null;
  ingredients: string[];
  instructions: string[];
  cuisine: string | null;
  category: string | null;
  keywords: string[];
  calories: string | null;
  rating: { value: number; count?: number } | null;
}

export interface EventOutput {
  name: string | null;
  description: string | null;
  /** As published (ISO 8601, usually with the venue's UTC offset). */
  startDate: string | null;
  endDate: string | null;
  /** `EventScheduled`, `EventCancelled`, `EventPostponed`, `EventRescheduled`, `EventMovedOnline`. */
  status: string | null;
  /** `Offline`, `Online`, or `Mixed`. */
  attendanceMode: string | null;
  venue: string | null;
  address: string | null;
  url: string | null;
  image: string | null;
  organizer: string | null;
  performers: string[];
  offers: { price?: number; currency?: string; availability?: string; url?: string }[];
}

export interface JobPostingOutput {
  title: string;
  company: string | null;
  companyUrl: string | null;
  locations: string[];
  remote: boolean;
  /** `FULL_TIME`, `PART_TIME`, `CONTRACTOR`, ... */
  employmentType: string[];
  datePosted: string | null;
  validThrough: string | null;
  salary: { currency?: string; min?: number; max?: number; unit?: string } | null;
  identifier: string | null;
  description: string | null;
}

export interface BreadcrumbOutput {
  position: number;
  name: string;
  url?: string | null;
}

export interface FeedOutput {
  format: "rss" | "rdf" | "atom" | "json";
  title: string | null;
  link: string | null;
  description: string | null;
  updated: string | null;
  items: {
    id: string | null;
    title: string | null;
    link: string | null;
    published: string | null;
    /** Plain text, at most 280 characters. */
    summary: string | null;
    authors: string[];
    categories: string[];
    image: string | null;
  }[];
}

export interface ICalEventsOutput {
  /** `X-WR-CALNAME` or `NAME`. */
  name: string | null;
  description: string | null;
  /** The calendar's default time zone (`X-WR-TIMEZONE` or its only `VTIMEZONE`). */
  timezone: string | null;
  events: {
    uid: string | null;
    title: string | null;
    description: string | null;
    /**
     * ISO 8601: a UTC date-time when the time zone is UTC or an IANA name,
     * a local date-time without an offset otherwise, or a date (`allDay`).
     */
    start: string | null;
    /** Exclusive end, in the same form as `start`. */
    end: string | null;
    allDay: boolean;
    /** The event's `TZID`, as given. */
    timezone: string | null;
    location: string | null;
    url: string | null;
    /** `CONFIRMED`, `TENTATIVE`, or `CANCELLED`. */
    status: string | null;
    /** The organizer's name, else their email address. */
    organizer: string | null;
    categories: string[];
    /** The raw `RRULE` (recurrences are not expanded). */
    recurrence: string | null;
    excludedDates: string[];
    /** Set on an overridden instance of a recurring event (same `uid`). */
    recurrenceId: string | null;
  }[];
}

export interface SitemapUrlOutput {
  url: string;
  lastModified: string | null;
  /** The sitemap the URL was listed in. */
  sitemap: string;
}

export interface OembedOutput {
  /** `video`, `photo`, `rich`, or `link`. */
  type: string | null;
  title: string | null;
  authorName: string | null;
  authorUrl: string | null;
  providerName: string | null;
  providerUrl: string | null;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
  html: string | null;
}

export interface ShopifyStoreInputs {
  /** Storefront origin, e.g. `https://shop.example`. */
  store: string;
}

export interface ShopifyProductOutput {
  id: number;
  title: string;
  handle: string;
  url: string;
  vendor: string | null;
  type: string | null;
  tags: string[];
  available: boolean;
  /** Lowest variant price, in the currency's major unit. */
  price: number;
  priceMax: number;
  compareAtPrice: number | null;
  options: { name: string; values: string[] }[];
  variants: { id: number; title: string; sku: string | null; price: number; available: boolean }[];
  images: string[];
  description: string | null;
}

export interface ShopifyProductsItem {
  id: number;
  title: string;
  handle: string;
  url: string;
  vendor: string | null;
  type: string | null;
  tags: string[];
  price: number | null;
  available: boolean;
  image: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface WordpressPostOutput {
  id: number;
  title: string;
  excerpt: string | null;
  link: string;
  slug: string;
  publishedAt: string | null;
  modifiedAt: string | null;
  author: number | null;
  categories: number[];
  tags: number[];
}

export interface HackerNewsStoryOutput {
  id: number;
  title: string;
  /** The linked URL, or the discussion page for Ask/Show HN text posts. */
  url: string;
  discussionUrl: string;
  score: number;
  author: string;
  comments: number;
  time: string;
}

export interface GithubRepositoryOutput {
  name: string;
  fullName: string;
  description: string | null;
  url: string;
  homepage: string | null;
  stars: number;
  forks: number;
  openIssues: number;
  watchers: number;
  language: string | null;
  /** SPDX identifier. */
  license: string | null;
  topics: string[];
  defaultBranch: string;
  archived: boolean;
  private: boolean;
  createdAt: string;
  pushedAt: string;
  latestRelease: { tag: string; name: string | null; publishedAt: string; url: string } | null;
}

export interface NpmPackageOutput {
  name: string;
  version: string;
  description: string | null;
  license: string | null;
  homepage: string | null;
  repository: string | null;
  keywords: string[];
  maintainers: string[];
  versions: number;
  deprecated: boolean;
  createdAt: string | null;
  modifiedAt: string | null;
  weeklyDownloads: number | null;
}

export interface WikipediaSummaryOutput {
  title: string;
  description: string | null;
  extract: string | null;
  url: string;
  thumbnail: string | null;
  /** `standard`, `disambiguation`, `no-extract`, ... */
  type: string;
  language: string;
  modifiedAt: string | null;
}
