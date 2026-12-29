/**
 * Small working scrapers to start from, one for each kind of source, against
 * public pages and APIs that are fine to request. Loaded with the dialog.
 */
import { DEFINITION_SCHEMA as $schema } from "./builder.ts";
import { EMPTY_DEFINITION } from "./definitionText.ts";

export interface Preset {
  id: string;
  title: string;
  /** The source type, as the form calls it. */
  kind: string;
  /** What it returns and what it shows. */
  description: string;
  shows: string[];
  definition: Record<string, unknown>;
}

const query = (description: string) => ({ type: "string", description });

export const PRESETS: Preset[] = [
  {
    id: "page",
    title: "One web page",
    kind: "HTML",
    description: "The title, description and headings of any page you give it.",
    shows: ["URL input", "Fallbacks"],
    definition: {
      ...EMPTY_DEFINITION,
      name: "page-summary",
      description: "The title, description and headings of a page.",
      exampleInputs: { url: "https://www.python.org/" },
    },
  },
  {
    id: "list",
    title: "A list across pages",
    kind: "HTML",
    description: "Every quote with its author and tags, following the “next” link.",
    shows: ["List of objects", "Pagination"],
    definition: {
      $schema,
      name: "quotes",
      description: "Quotes with their author and tags.",
      source: {
        type: "html",
        url: "https://quotes.toscrape.com/",
        pagination: { type: "next", next: { css: "li.next a", attr: "href" }, maxPages: 3 },
      },
      extract: {
        css: ".quote",
        all: true,
        fields: {
          text: { css: ".text" },
          author: { css: ".author" },
          tags: { css: ".tag", all: true },
        },
      },
      example: null,
    },
  },
  {
    id: "follow",
    title: "A list and its detail pages",
    kind: "HTML",
    description: "Books from a listing, each with details from its own page.",
    shows: ["Opening links", "Number clean-up"],
    definition: {
      $schema,
      name: "books",
      description: "Books in a category, with details from each book's page.",
      source: {
        type: "html",
        url: "https://books.toscrape.com/catalogue/category/books/travel_2/index.html",
      },
      extract: {
        css: "article.product_pod",
        all: true,
        fields: {
          title: { css: "h3 a", attr: "title" },
          price: { css: ".price_color", transform: "number" },
          details: {
            follow: { type: "html", url: { css: "h3 a", attr: "href" } },
            fields: {
              description: { css: "#product_description + p" },
              stock: { css: ".availability" },
            },
          },
        },
      },
      limits: { maxRequests: 20 },
      example: null,
    },
  },
  {
    id: "json",
    title: "JSON API",
    kind: "JSON",
    description: "Hacker News stories that match a search.",
    shows: ["Search input", "Dates"],
    definition: {
      $schema,
      name: "hacker-news-search",
      description: "Hacker News stories matching a search.",
      inputs: {
        type: "object",
        properties: { query: query("Words to search for.") },
        required: ["query"],
      },
      exampleInputs: { query: "web scraping" },
      source: { type: "json", url: "https://hn.algolia.com/api/v1/search?tags=story{&query}" },
      extract: {
        path: "/hits",
        all: true,
        fields: {
          title: { path: "/title" },
          url: { path: "/url" },
          author: { path: "/author" },
          points: { path: "/points" },
          publishedAt: { path: "/created_at", transform: "date" },
        },
      },
      example: null,
    },
  },
  {
    id: "embedded",
    title: "Data inside a page",
    kind: "Embedded JSON",
    description: "The structured data (JSON-LD) a page gives to search engines.",
    shows: ["No selectors to break"],
    definition: {
      $schema,
      name: "wikipedia-article-data",
      description: "An article's structured data, from the JSON-LD in its page.",
      inputs: {
        type: "object",
        properties: { url: { type: "string", format: "uri", description: "The page to scrape." } },
        required: ["url"],
      },
      exampleInputs: { url: "https://en.wikipedia.org/wiki/Web_scraping" },
      source: { type: "embedded-json", url: "{+url}", kind: "json-ld" },
      extract: {
        fields: {
          title: { path: "/name" },
          headline: { path: "/headline" },
          publishedAt: { path: "/datePublished", transform: "date" },
          modifiedAt: { path: "/dateModified", transform: "date" },
        },
      },
      example: null,
    },
  },
  {
    id: "graphql",
    title: "GraphQL API",
    kind: "GraphQL",
    description: "European countries with their capital and currency.",
    shows: ["Query"],
    definition: {
      $schema,
      name: "countries",
      description: "European countries with their capital and currency.",
      source: {
        type: "graphql",
        url: "https://countries.trevorblades.com/",
        query:
          'query {\n  countries(filter: { continent: { eq: "EU" } }) {\n    code\n    name\n    capital\n    currency\n  }\n}',
      },
      extract: {
        path: "/countries",
        all: true,
        fields: {
          code: { path: "/code" },
          name: { path: "/name" },
          capital: { path: "/capital" },
          currency: { path: "/currency" },
        },
      },
      example: null,
    },
  },
  {
    id: "feed",
    title: "RSS or Atom feed",
    kind: "Feed",
    description: "The latest posts of any feed you give it.",
    shows: ["URL input", "Dates"],
    definition: {
      $schema,
      name: "feed-posts",
      description: "The latest posts of a feed.",
      inputs: {
        type: "object",
        properties: { url: { type: "string", format: "uri", description: "The feed to read." } },
        required: ["url"],
      },
      exampleInputs: { url: "https://hnrss.org/frontpage" },
      source: { type: "feed", url: "{+url}" },
      extract: {
        path: "/items",
        all: true,
        fields: {
          title: { path: "/title" },
          url: { path: "/link" },
          publishedAt: { path: "/published", transform: "date" },
        },
      },
      example: null,
    },
  },
  {
    id: "csv",
    title: "CSV file",
    kind: "CSV",
    description: "Strong earthquakes of the last day, from a spreadsheet file.",
    shows: ["Rows as objects", "Numbers"],
    definition: {
      $schema,
      name: "earthquakes",
      description: "Earthquakes of magnitude 4.5 and up in the last day.",
      source: {
        type: "csv",
        url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.csv",
      },
      extract: {
        path: "",
        all: true,
        fields: {
          place: { path: "/place" },
          magnitude: { path: "/mag", transform: "number" },
          time: { path: "/time", transform: "date" },
        },
      },
      example: null,
    },
  },
  {
    id: "sitemap",
    title: "Sitemap",
    kind: "Sitemap",
    description: "Every page a site lists for search engines.",
    shows: ["Good for finding pages"],
    definition: {
      $schema,
      name: "site-pages",
      description: "The pages in a site's sitemap.",
      source: { type: "sitemap", url: "https://www.sitemaps.org/sitemap.xml" },
      extract: {
        path: "",
        all: true,
        fields: {
          url: { path: "/loc" },
          modifiedAt: { path: "/lastmod", transform: "date" },
        },
      },
      example: null,
    },
  },
  {
    id: "calendar",
    title: "Calendar",
    kind: "iCal",
    description: "Public holidays from a calendar people can subscribe to.",
    shows: ["Events"],
    definition: {
      $schema,
      name: "bank-holidays",
      description: "Bank holidays in England and Wales.",
      source: { type: "ical", url: "https://www.gov.uk/bank-holidays/england-and-wales.ics" },
      extract: {
        path: "/events",
        all: true,
        fields: { name: { path: "/summary" }, date: { path: "/start" } },
      },
      example: null,
    },
  },
];
