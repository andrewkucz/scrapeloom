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

/**
 * A denormalized JSON:API resource: `id`, `type`, its attributes, and its
 * relationships (included resources, `{ id, type }` identifiers, or `null`).
 */
export interface JsonApiResource {
  id: string;
  type: string;
  /** The resource's `links` member, unless an attribute has that name. */
  links?: Record<string, unknown>;
  /** The resource's `meta` member, unless an attribute has that name. */
  meta?: Record<string, unknown>;
  [field: string]: unknown;
}

export interface ActivityPubActivity {
  id: string;
  /** `Create`, `Announce` (a boost), `Update`, ... */
  type: string;
  published: string | null;
  /** The post's id, or the boosted post's URL for `Announce`. */
  objectId: string | null;
  /** `Note`, `Article`, `Question`, ...; `null` when the object is only a link. */
  objectType: string | null;
  /** The post's web page. */
  url: string | null;
  /** HTML. */
  content: string | null;
  /** The content warning. */
  summary: string | null;
  sensitive: boolean | null;
  inReplyTo: string | null;
  attachments: {
    type: string | null;
    mediaType: string | null;
    url: string | null;
    /** Alt text. */
    description: string | null;
  }[];
  hashtags: string[];
}

export interface ActivityPubOutboxOutput {
  actor: {
    id: string;
    /** `Person`, `Service`, `Group`, ... */
    type: string | null;
    username: string | null;
    name: string | null;
    /** The bio as plain text. */
    summary: string | null;
    url: string | null;
    icon: string | null;
    published: string | null;
  };
  outbox: {
    totalItems: number | null;
    /** Newest first, as the server orders them. */
    items: ActivityPubActivity[];
  };
}

export interface WebAppManifestImage {
  src: string;
  sizes: string | null;
  type: string | null;
}

export interface WebAppManifestOutput {
  manifestUrl: string;
  /** The app's identity: `id` resolved against the start URL's origin (default: the start URL). */
  id: string;
  name: string | null;
  shortName: string | null;
  description: string | null;
  /** Resolved against the manifest; the page URL when missing or on another origin. */
  startUrl: string;
  /** Resolved against the manifest; the start URL's directory by default. */
  scope: string;
  /** `fullscreen`, `standalone`, `minimal-ui`, or `browser` (the default). */
  display: string;
  displayOverride: string[];
  orientation: string | null;
  themeColor: string | null;
  backgroundColor: string | null;
  lang: string | null;
  /** `ltr`, `rtl`, or `auto` (the default). */
  dir: string;
  categories: string[];
  icons: (WebAppManifestImage & { purpose: string })[];
  screenshots: (WebAppManifestImage & { formFactor: string | null; label: string | null })[];
  shortcuts: {
    name: string;
    shortName: string | null;
    description: string | null;
    url: string;
    icons: (WebAppManifestImage & { purpose: string })[];
  }[];
  relatedApplications: { platform: string | null; url: string | null; id: string | null }[];
  preferRelatedApplications: boolean;
}

export interface LlmsTxtOutput {
  title: string | null;
  /** The blockquote under the title. */
  summary: string | null;
  /** Markdown between the summary and the first section. */
  details: string | null;
  sections: {
    name: string;
    /** `true` for the "Optional" section: secondary links that can be skipped. */
    optional: boolean;
    links: { title: string; url: string; description: string | null }[];
  }[];
}
