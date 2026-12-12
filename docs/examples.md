# Examples

Practical definitions, from simple to advanced. Every JSON and YAML definition on this page is checked by the test suite with `validateDefinition()` (`packages/core/tests/docs.test.ts`), so these examples stay valid as the library evolves.

Run any of them with:

```ts
import { run } from "@scrapeloom/core";
import definition from "./definition.json" with { type: "json" };

const data = await run(definition, { inputs: {/* ... */} });
```

- [1. A JSON API](#1-a-json-api)
- [2. A simple HTML page](#2-a-simple-html-page)
- [3. A list of records with nested fields](#3-a-list-of-records-with-nested-fields)
- [4. Fallbacks: JSON-LD first, then HTML](#4-fallbacks-json-ld-first-then-html)
- [5. Next.js Pages Router (`__NEXT_DATA__`)](#5-nextjs-pages-router-__next_data__)
- [6. Next.js App Router (React Server Components)](#6-nextjs-app-router-react-server-components)
- [7. Hydration state in a script assignment](#7-hydration-state-in-a-script-assignment)
- [8. Pagination by "next" link](#8-pagination-by-next-link)
- [9. Cursor pagination over a JSON API](#9-cursor-pagination-over-a-json-api)
- [10. Following links to detail pages](#10-following-links-to-detail-pages)
- [11. Dependent API calls and named sources](#11-dependent-api-calls-and-named-sources)
- [12. GraphQL](#12-graphql)
- [13. Page metadata (Open Graph, microdata, JSON-LD)](#13-page-metadata-open-graph-microdata-json-ld)
- [14. Feeds (RSS, Atom, JSON Feed)](#14-feeds-rss-atom-json-feed)
- [15. Recursive comment threads](#15-recursive-comment-threads)
- [16. HTML tables](#16-html-tables)
- [17. Remix / React Router data endpoints](#17-remix--react-router-data-endpoints)
- [18. Readable article text](#18-readable-article-text)
- [19. Typed and validated results in TypeScript](#19-typed-and-validated-results-in-typescript)
- [20. Inspecting a page while writing a definition](#20-inspecting-a-page-while-writing-a-definition)
- [21. XPath](#21-xpath)
- [22. Headers, user agents, and API tokens](#22-headers-user-agents-and-api-tokens)
- [23. Crawling a sitemap](#23-crawling-a-sitemap)
- [24. CSV and TSV files](#24-csv-and-tsv-files)
- [25. Microformats, RDFa, and Open Graph objects](#25-microformats-rdfa-and-open-graph-objects)
- [26. SvelteKit](#26-sveltekit)
- [27. Gatsby page data](#27-gatsby-page-data)
- [28. Shopify storefront data](#28-shopify-storefront-data)
- [29. Angular TransferState](#29-angular-transferstate)
- [30. Testing a definition against its example](#30-testing-a-definition-against-its-example)
- [31. Monitoring field coverage](#31-monitoring-field-coverage)
- [32. Using curated definitions](#32-using-curated-definitions)
- [33. Running with a URL](#33-running-with-a-url)
- [34. A definition in YAML](#34-a-definition-in-yaml)
- [35. Streaming chat completion (server-sent events)](#35-streaming-chat-completion-server-sent-events)
- [36. Calendar events (iCalendar)](#36-calendar-events-icalendar)

---

## 1. A JSON API

```json
{
  "name": "github-repo",
  "description": "Basic facts about a GitHub repository",
  "inputs": {
    "type": "object",
    "properties": {
      "owner": { "type": "string" },
      "repo": { "type": "string" }
    },
    "required": ["owner", "repo"]
  },
  "source": {
    "type": "json",
    "url": "https://api.github.com/repos/{owner}/{repo}",
    "request": { "headers": { "Accept": "application/vnd.github+json" }, "retry": 2 }
  },
  "extract": {
    "fields": {
      "name": { "jsonata": "full_name" },
      "stars": { "jsonata": "stargazers_count" },
      "topics": { "jsonata": "topics", "all": true },
      "license": { "jsonata": "license.spdx_id", "default": "NOASSERTION" },
      "pushedAt": { "jsonata": "pushed_at", "transform": "date" }
    }
  },
  "example": {
    "name": "jsonata-js/jsonata",
    "stars": 2200,
    "topics": ["json"],
    "license": "MIT",
    "pushedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

## 2. A simple HTML page

```json
{
  "name": "article-headline",
  "inputs": {
    "type": "object",
    "properties": { "url": { "type": "string", "format": "uri" } },
    "required": ["url"]
  },
  "source": { "type": "html", "url": "{+url}" },
  "extract": {
    "fields": {
      "headline": { "css": ["h1.article-title", "h1"], "missing": "error" },
      "author": { "css": "[rel=author]", "default": "unknown" },
      "published": { "css": "time[datetime]", "attr": "datetime", "transform": "date" },
      "canonical": { "css": "link[rel=canonical]", "attr": "href" }
    }
  },
  "example": {
    "headline": "Hello",
    "author": "Ann",
    "published": "2026-01-01T00:00:00.000Z",
    "canonical": "https://news.example/hello"
  }
}
```

`{+url}` is RFC 6570 reserved expansion: the input URL is inserted without percent-encoding its `:` and `/`.

## 3. A list of records with nested fields

```json
{
  "name": "product-listing",
  "inputs": {
    "type": "object",
    "properties": {
      "category": { "type": "string" },
      "sort": { "type": "string", "default": "popular" }
    },
    "required": ["category"]
  },
  "source": { "type": "html", "url": "https://shop.example/c/{category}{?sort}" },
  "extract": {
    "css": ".product-card",
    "all": true,
    "fields": {
      "sku": { "css": ":scope", "attr": "data-sku" },
      "name": { "css": ".title" },
      "url": { "css": "a.title", "attr": "href" },
      "image": { "css": "img", "attr": "src" },
      "price": { "css": [".price--sale", ".price"], "transform": "number" },
      "currency": { "css": ".price", "transform": { "regex": "([$€£])" }, "default": "$" },
      "rating": { "css": "[data-rating]", "attr": "data-rating", "transform": "number" },
      "badges": { "css": ".badge", "all": true, "transform": "lowercase" },
      "soldOut": { "css": ":scope.is-sold-out", "value": "exists" }
    },
    "filter": "$type(price) = 'number'"
  },
  "example": [
    {
      "sku": "A1",
      "name": "Alpha",
      "url": "https://shop.example/p/a1",
      "image": "https://shop.example/a1.jpg",
      "price": 19.99,
      "currency": "$",
      "rating": 4.5,
      "badges": ["new"],
      "soldOut": false
    }
  ]
}
```

URL attributes (`href`, `src`, `srcset`, ...) are resolved against the page's base URL automatically.

## 4. Fallbacks: JSON-LD first, then HTML

Structured data is usually more reliable than markup. `first` tries each strategy in order. `from` reads another representation of the same page, without another request.

```json
{
  "name": "product-detail",
  "inputs": {
    "type": "object",
    "properties": { "url": { "type": "string" } },
    "required": ["url"]
  },
  "source": { "type": "html", "url": "{+url}" },
  "extract": {
    "let": {
      "product": {
        "from": { "embedded": { "kind": "json-ld", "match": "'Product' in $.`@type`" } }
      }
    },
    "fields": {
      "name": { "first": [{ "from": { "var": "product" }, "jsonata": "name" }, { "css": "h1" }] },
      "price": {
        "first": [
          {
            "from": { "var": "product" },
            "jsonata": "offers[0].price ? offers[0].price : offers.price",
            "transform": "number"
          },
          { "css": "[itemprop=price]", "attr": "content", "transform": "number" },
          { "css": ".price", "transform": "number" }
        ]
      },
      "currency": {
        "from": { "var": "product" },
        "jsonata": "offers.priceCurrency",
        "transform": "first",
        "default": "USD"
      },
      "image": {
        "first": [
          { "from": "openGraph", "jsonata": "`og:image`", "transform": "first" },
          { "css": "main img", "attr": "src" }
        ]
      },
      "inStock": {
        "first": [
          {
            "from": { "var": "product" },
            "jsonata": "$contains($string(offers.availability), 'InStock')"
          },
          { "css": ".add-to-cart:not([disabled])", "value": "exists" }
        ]
      }
    }
  },
  "example": {
    "name": "Widget",
    "price": 19.99,
    "currency": "USD",
    "image": "https://shop.example/w.jpg",
    "inStock": true
  }
}
```

## 5. Next.js Pages Router (`__NEXT_DATA__`)

```json
{
  "name": "next-pages-product",
  "inputs": {
    "type": "object",
    "properties": { "slug": { "type": "string" } },
    "required": ["slug"]
  },
  "source": {
    "type": "embedded-json",
    "url": "https://store.example/products/{slug}",
    "kind": "next-data"
  },
  "extract": {
    "jsonata": "props.pageProps.product",
    "fields": {
      "id": { "jsonata": "id" },
      "title": { "jsonata": "title" },
      "variants": {
        "jsonata": "variants",
        "all": true,
        "fields": {
          "sku": { "jsonata": "sku" },
          "price": { "jsonata": "price.amount", "transform": "number" }
        }
      }
    }
  },
  "example": { "id": "p1", "title": "Widget", "variants": [{ "sku": "W-1", "price": 19.99 }] }
}
```

## 6. Next.js App Router (React Server Components)

App Router pages inline their React Flight payload in `self.__next_f.push(...)` scripts. The `rsc` source decodes it, resolves references, and lets you find the component props you need:

```json
{
  "name": "next-app-product",
  "inputs": {
    "type": "object",
    "properties": { "slug": { "type": "string" } },
    "required": ["slug"]
  },
  "source": {
    "type": "rsc",
    "url": "https://store.example/p/{slug}",
    "match": "$exists(product.sku) and $exists(product.price)"
  },
  "extract": {
    "fields": {
      "name": { "jsonata": "product.name" },
      "price": { "jsonata": "product.price" },
      "reviews": {
        "jsonata": "product.reviews",
        "all": true,
        "fields": { "rating": { "jsonata": "rating" }, "text": { "jsonata": "text" } }
      }
    }
  },
  "example": { "name": "Widget", "price": 19.99, "reviews": [{ "rating": 5, "text": "Great" }] }
}
```

To select by component instead, use elements:

```json
{
  "name": "next-app-component",
  "source": {
    "type": "rsc",
    "url": "https://store.example/",
    "select": "elements",
    "match": "type = 'ProductGrid'"
  },
  "extract": {
    "jsonata": "props.products",
    "all": true,
    "fields": { "name": { "jsonata": "name" } }
  },
  "example": [{ "name": "Widget" }]
}
```

`"mode": "standalone"` fetches the Flight stream directly (`RSC: 1`) when you know the endpoint.

## 7. Hydration state in a script assignment

Many sites serialize their client store into `window.__INITIAL_STATE__ = {...}`. ScrapeLoom parses the literal safely; it never executes the script.

```json
{
  "name": "redux-state",
  "source": {
    "type": "embedded-json",
    "url": "https://app.example/listing/42",
    "variable": "window.__INITIAL_STATE__"
  },
  "extract": {
    "fields": {
      "listing": { "jsonata": "entities.listings.`42`" },
      "seller": { "jsonata": "entities.users.*[id = $$.entities.listings.`42`.sellerId].name" }
    }
  },
  "example": { "listing": { "id": 42 }, "seller": "Ann" }
}
```

Other built-in kinds include `nuxt`, `remix`, `react-router`, `apollo`, `inertia`, and `astro`. Omit `kind` to discover everything automatically.

## 8. Pagination by "next" link

```json
{
  "name": "quotes",
  "source": {
    "type": "html",
    "url": "https://quotes.toscrape.com/",
    "pagination": { "type": "next", "next": { "css": "li.next a", "attr": "href" }, "maxPages": 10 }
  },
  "extract": {
    "css": ".quote",
    "all": true,
    "fields": {
      "text": { "css": ".text", "transform": { "replace": "^[“\"]|[”\"]$", "with": "" } },
      "author": { "css": ".author" },
      "tags": { "css": ".tag", "all": true }
    }
  },
  "limits": { "delay": 500 },
  "example": [{ "text": "Quote", "author": "Someone", "tags": ["life"] }]
}
```

Results from every page are concatenated. Pagination stops when there is no next link, a URL repeats, a page is empty, or `maxPages` is reached.

## 9. Cursor pagination over a JSON API

```json
{
  "name": "feed",
  "inputs": {
    "type": "object",
    "properties": { "token": { "type": "string" } },
    "required": ["token"]
  },
  "source": {
    "type": "json",
    "url": "https://api.example/v1/events{?cursor,limit}",
    "variables": { "limit": { "const": 100 } },
    "request": { "headers": { "Authorization": { "jsonata": "'Bearer ' & $inputs.token" } } },
    "pagination": {
      "type": "cursor",
      "variable": "cursor",
      "cursor": { "jsonata": "meta.next_cursor" },
      "stopWhen": { "jsonata": "meta.has_more = false" },
      "maxPages": 50
    }
  },
  "extract": {
    "jsonata": "data",
    "all": true,
    "fields": { "id": { "jsonata": "id" }, "type": { "jsonata": "type" } }
  },
  "example": [{ "id": "evt_1", "type": "created" }]
}
```

For page-number or offset APIs use `{ "type": "increment", "variable": "offset", "start": 0, "step": 100 }`.

Secrets such as tokens can also be passed at runtime instead of as inputs: `run(def, { fetchOptions: { headers: { Authorization: "Bearer …" } } })`.

## 10. Following links to detail pages

```json
{
  "name": "jobs-with-details",
  "source": { "type": "html", "url": "https://jobs.example/search?q=typescript" },
  "extract": {
    "css": ".job",
    "all": true,
    "fields": {
      "title": { "css": "h2" },
      "company": { "css": ".company" },
      "detail": {
        "follow": { "type": "html", "url": { "css": "a.details", "attr": "href" } },
        "fields": {
          "salary": { "css": ".salary", "default": null },
          "description": { "css": ".description", "value": "html", "transform": "stripTags" },
          "postedAt": {
            "from": "jsonLd",
            "jsonata": "$[`@type`='JobPosting'].datePosted",
            "transform": "date"
          }
        }
      }
    }
  },
  "limits": { "concurrency": 3, "maxRequests": 60 },
  "example": [
    {
      "title": "Engineer",
      "company": "Acme",
      "detail": { "salary": null, "description": "…", "postedAt": "2026-01-01T00:00:00.000Z" }
    }
  ]
}
```

When the URL extractor returns an array (`"all": true`), every URL is fetched with bounded concurrency and the result is an array.

## 11. Dependent API calls and named sources

Named sources are fetched lazily, at most once per run, and only when referenced. Here the reviews request happens only if the product has reviews:

```json
{
  "name": "product-with-reviews",
  "inputs": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] },
  "source": { "type": "json", "url": "https://api.shop.example/products/{id}" },
  "sources": {
    "reviews": {
      "type": "json",
      "url": "https://api.shop.example/products/{id}/reviews{?limit}",
      "variables": { "limit": { "const": 20 } }
    }
  },
  "extract": {
    "fields": {
      "name": { "jsonata": "name" },
      "reviews": {
        "if": { "jsonata": "reviewCount > 0" },
        "then": {
          "from": { "source": "reviews" },
          "jsonata": "items",
          "all": true,
          "fields": { "rating": { "jsonata": "stars" } }
        },
        "else": { "const": [] }
      },
      "related": {
        "follow": {
          "type": "json",
          "url": "https://api.shop.example/products/{relatedId}",
          "variables": { "relatedId": { "jsonata": "relatedIds[0]" } }
        },
        "extract": { "jsonata": "name" },
        "missing": "omit"
      }
    }
  },
  "example": { "name": "Widget", "reviews": [{ "rating": 5 }], "related": "Gadget" }
}
```

## 12. GraphQL

```json
{
  "name": "graphql-repo",
  "inputs": {
    "type": "object",
    "properties": {
      "owner": { "type": "string" },
      "name": { "type": "string" },
      "token": { "type": "string" }
    },
    "required": ["owner", "name", "token"]
  },
  "request": {
    "headers": {
      "Authorization": { "jsonata": "'bearer ' & token" },
      "User-Agent": "graphql-repo-example"
    }
  },
  "source": {
    "type": "graphql",
    "url": "https://api.github.com/graphql",
    "query": "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { stargazerCount issues(states: OPEN) { totalCount } } }",
    "queryVariables": { "jsonata": "{ 'owner': owner, 'name': name }" }
  },
  "extract": {
    "fields": {
      "stars": { "path": "/repository/stargazerCount" },
      "openIssues": { "path": "/repository/issues/totalCount" }
    }
  },
  "example": { "stars": 100, "openIssues": 5 }
}
```

The `graphql` source sends `{ query, variables }` and makes `data` the root context. A response with `errors` and no `data` fails with `GRAPHQL_ERROR`; partial data is kept, with a `GRAPHQL_ERRORS` diagnostic. The token is an input, sent through a computed header, and never logged.

Cursor pagination works through `queryVariables`:

```json
{
  "name": "graphql-paginated",
  "source": {
    "type": "graphql",
    "url": "https://api.example/graphql",
    "query": "query($after: String) { products(first: 50, after: $after) { nodes { id name } pageInfo { endCursor hasNextPage } } }",
    "queryVariables": { "jsonata": "{ 'after': after }" },
    "pagination": {
      "type": "cursor",
      "variable": "after",
      "cursor": { "jsonata": "products.pageInfo.hasNextPage ? products.pageInfo.endCursor" },
      "maxPages": 20
    }
  },
  "extract": { "path": "/products/nodes" },
  "example": [{ "id": "1", "name": "Widget" }]
}
```

## 13. Page metadata (Open Graph, microdata, JSON-LD)

```json
{
  "name": "link-preview",
  "inputs": {
    "type": "object",
    "properties": { "url": { "type": "string" } },
    "required": ["url"]
  },
  "source": { "type": "html", "url": "{+url}" },
  "extract": {
    "from": "metadata",
    "fields": {
      "title": {
        "first": [
          { "jsonata": "openGraph.`og:title`" },
          { "jsonata": "twitter.title" },
          { "jsonata": "title" }
        ]
      },
      "description": {
        "first": [{ "jsonata": "openGraph.`og:description`" }, { "jsonata": "description" }]
      },
      "image": {
        "first": [
          { "jsonata": "openGraph.`og:image`", "transform": ["first", "url"] },
          { "jsonata": "twitter.image", "transform": "url" }
        ]
      },
      "siteName": { "jsonata": "openGraph.`og:site_name`" },
      "canonical": { "first": [{ "jsonata": "canonical" }, { "jsonata": "url" }] },
      "icon": { "jsonata": "icons[0].href" },
      "feeds": { "jsonata": "feeds.href", "all": true },
      "types": { "jsonata": "$distinct([jsonLd.`@type`, microdata.type])", "all": true }
    }
  },
  "example": {
    "title": "Hello",
    "description": "…",
    "image": "https://site.example/og.png",
    "siteName": "Site",
    "canonical": "https://site.example/hello",
    "icon": "https://site.example/favicon.ico",
    "feeds": [],
    "types": ["Article"]
  }
}
```

## 14. Feeds (RSS, Atom, JSON Feed)

```json
{
  "name": "feed-items",
  "inputs": {
    "type": "object",
    "properties": { "feed": { "type": "string" } },
    "required": ["feed"]
  },
  "source": { "type": "feed", "url": "{+feed}" },
  "extract": {
    "path": "/items",
    "all": true,
    "fields": {
      "title": { "path": "/title" },
      "link": { "path": "/link" },
      "author": { "path": "/authors/0/name" },
      "published": { "path": "/published" },
      "categories": { "path": "/categories" }
    }
  },
  "example": [
    {
      "title": "Post",
      "link": "https://blog.example/post",
      "author": "Ann",
      "published": "2026-01-01T00:00:00.000Z",
      "categories": ["news"]
    }
  ]
}
```

The `feed` source reads RSS 0.9x/1.0/2.0, Atom, and JSON Feed into one normalized shape (see the [reference](./definitions.md#feed)), so the same definition works for all of them. For feed formats the normalizer does not cover, use an `xml` source with `css` or `xpath`:

```json
{
  "name": "rss-raw",
  "source": { "type": "xml", "url": "https://blog.example/rss" },
  "extract": {
    "xpath": "//item",
    "all": true,
    "fields": {
      "title": { "xpath": "./title" },
      "creator": {
        "xpath": "./dc:creator",
        "namespaces": { "dc": "http://purl.org/dc/elements/1.1/" }
      }
    }
  },
  "example": [{ "title": "Post", "creator": "Ann" }]
}
```

## 15. Recursive comment threads

```json
{
  "name": "thread",
  "source": { "type": "html", "url": "https://forum.example/t/123" },
  "fragments": {
    "comment": {
      "fields": {
        "author": { "css": ":scope > .meta .author" },
        "text": { "css": ":scope > .body" },
        "replies": {
          "css": ":scope > .replies > .comment",
          "all": true,
          "extract": { "$ref": "#/fragments/comment" }
        }
      }
    }
  },
  "extract": {
    "css": ".thread > .comment",
    "all": true,
    "extract": { "$ref": "#/fragments/comment" }
  },
  "example": [
    {
      "author": "Ann",
      "text": "Root",
      "replies": [{ "author": "Bob", "text": "Reply", "replies": [] }]
    }
  ]
}
```

## 16. HTML tables

```json
{
  "name": "spec-table",
  "source": { "type": "html", "url": "https://shop.example/p/1/specs" },
  "extract": {
    "css": "table.specs",
    "value": "table",
    "transform": { "jsonata": "$merge($.{ $.Property: $.Value })" }
  },
  "example": { "Weight": "1 kg", "Color": "Red" }
}
```

`"value": "table"` turns rows into objects keyed by the header cells. The JSONata step folds them into a single object.

Tables are laid out on a grid first, so `rowspan` and `colspan` cells are repeated wherever they apply, and multi-row headers are joined:

```html
<table>
  <thead>
    <tr>
      <th rowspan="2">Model</th>
      <th colspan="2">Price</th>
    </tr>
    <tr>
      <th>Min</th>
      <th>Max</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td rowspan="2">A</td>
      <td>1</td>
      <td>2</td>
    </tr>
    <tr>
      <td>3</td>
      <td>4</td>
    </tr>
  </tbody>
</table>
```

gives `[{ "Model": "A", "Price / Min": "1", "Price / Max": "2" }, { "Model": "A", "Price / Min": "3", "Price / Max": "4" }]`.

## 17. Remix / React Router data endpoints

React Router 7 and Remix single-fetch `.data` endpoints return turbo-stream; the `json` source decodes it automatically:

```json
{
  "name": "react-router-loader",
  "inputs": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] },
  "source": { "type": "json", "url": "https://app.example/products/{id}.data" },
  "extract": { "jsonata": "`routes/products.$id`.data.product" },
  "example": { "id": "1", "name": "Widget" }
}
```

On the HTML page itself, `{ "type": "embedded-json", "kind": "react-router" }` decodes the streamed hydration data instead.

## 18. Readable article text

Requires the optional peer dependencies: `npm install @mozilla/readability linkedom`.

```json
{
  "name": "readable",
  "inputs": {
    "type": "object",
    "properties": { "url": { "type": "string" } },
    "required": ["url"]
  },
  "source": { "type": "html", "url": "{+url}" },
  "extract": {
    "from": "article",
    "fields": {
      "title": { "jsonata": "title" },
      "byline": { "jsonata": "byline" },
      "text": { "jsonata": "textContent", "transform": "collapseWhitespace" },
      "words": { "jsonata": "$count($split(textContent, /\\s+/))" },
      "links": { "jsonata": "content", "extract": { "css": "a", "attr": "href", "all": true } }
    }
  },
  "example": {
    "title": "How widgets work",
    "byline": "Ann",
    "text": "…",
    "words": 1200,
    "links": []
  }
}
```

## 19. Typed and validated results in TypeScript

```ts
import { defineScraper, run, ScraperOutputValidationError } from "@scrapeloom/core";
import { z } from "zod";

const scraper = defineScraper({
  name: "product",
  inputs: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  source: { type: "json", url: "https://api.shop.example/products/{id}" },
  extract: { fields: { name: { jsonata: "name" }, price: { jsonata: "price" } } },
  example: { name: "Widget", price: 9.99 },
});

// 1. unknown
const raw = await run(scraper, { inputs: { id: "1" } });

// 2. Explicit type, no runtime validation
const typed = await run<{ name: string; price: number }>(scraper, { inputs: { id: "1" } });

// 3. Validated, with the type inferred from the schema (transforms included)
const Product = z.object({ name: z.string(), price: z.number().positive() }).transform((p) => ({
  ...p,
  label: `${p.name} – $${p.price}`,
}));
try {
  const product = await run(scraper, { inputs: { id: "1" }, schema: Product });
  product.label; // string
} catch (error) {
  if (error instanceof ScraperOutputValidationError) console.error(error.issues);
}
```

Any Standard Schema library works: Zod, Valibot, ArkType, Effect Schema, and others.

## 20. Inspecting a page while writing a definition

```ts
import { inspect } from "@scrapeloom/core";

const report = await inspect("https://store.example/p/1");

report.format; // "html"
report.embedded; // [{ kind: "json-ld", summary: "object (9 keys: …)", selector: {…} }, { kind: "next-data", … }]
report.lists; // [{ selector: "ul.grid > li.card", count: 24, fields: { title, url, image, price } }]
report.pagination; // [{ next: { css: 'a[rel~="next"]', attr: "href" }, url: "https://store.example/p/1?page=2" }]
report.suggestions; // verified definitions, each with a real `example`

const definition = report.suggestions[0]!.definition;
```

Every suggestion was run against the page, so its `example` is real output. See [Inspecting pages](./inspect.md). The lower-level helpers are still available for content you already have: `discoverEmbeddedData(html)`, `extractPageMetadata(html, url)`, and `parseFlight(html)`.

## 21. XPath

```json
{
  "name": "xpath-listing",
  "source": { "type": "html", "url": "https://shop.example/catalog" },
  "extract": {
    "fields": {
      "heading": { "xpath": "normalize-space(//h1)" },
      "count": { "xpath": "count(//li[contains(concat(' ', @class, ' '), ' product ')])" },
      "products": {
        "xpath": "//li[contains(concat(' ', @class, ' '), ' product ')]",
        "all": true,
        "fields": {
          "name": { "xpath": "./h2" },
          "url": { "xpath": "./a/@href" },
          "price": { "css": ".price", "transform": "number" },
          "onSale": { "xpath": "boolean(.//*[@class='badge' and contains(., 'Sale')])" }
        }
      }
    }
  },
  "example": {
    "heading": "Catalog",
    "count": 2,
    "products": [
      { "name": "Widget", "url": "https://shop.example/p/widget", "price": 5, "onSale": true }
    ]
  }
}
```

XPath and CSS share the same parsed document, so they mix freely. Attribute results (`@href`) are resolved like `css` `attr` values. Scalar functions (`count()`, `boolean()`, `normalize-space()`) return numbers, booleans, and strings.

## 22. Headers, user agents, and API tokens

```json
{
  "name": "partner-orders",
  "inputs": {
    "type": "object",
    "properties": {
      "account": { "type": "string" },
      "apiKey": { "type": "string" },
      "since": { "type": "string", "format": "date" }
    },
    "required": ["account", "apiKey"]
  },
  "request": {
    "headers": {
      "User-Agent": "acme-sync/1.4 (+https://acme.example/bot)",
      "Accept-Language": "en",
      "X-Api-Key": { "jsonata": "apiKey" }
    },
    "timeout": 10000,
    "retry": { "retries": 3, "statuses": [429, 502, 503] }
  },
  "source": {
    "type": "json",
    "url": "https://partner.example/v1/accounts/{account}/orders{?since}",
    "request": { "headers": { "Accept": "application/vnd.partner.v1+json" }, "cache": "no-store" }
  },
  "sources": {
    "account": { "type": "json", "url": "https://partner.example/v1/accounts/{account}" }
  },
  "extract": {
    "fields": {
      "currency": { "from": { "source": "account" }, "path": "/currency" },
      "orders": {
        "path": "/orders",
        "all": true,
        "fields": { "id": { "path": "/id" }, "total": { "path": "/total" } }
      }
    }
  },
  "example": { "currency": "EUR", "orders": [{ "id": "o-1", "total": 42 }] },
  "exampleInputs": { "account": "acme", "apiKey": "test-key" }
}
```

The top-level `request` applies to both sources. The primary source adds its own `Accept` and `cache` settings. The API key comes from inputs and is never logged. See [Requests, headers, and authentication](./requests.md).

## 23. Crawling a sitemap

```json
{
  "name": "sitemap-products",
  "inputs": {
    "type": "object",
    "properties": { "site": { "type": "string" }, "limit": { "type": "integer", "default": 50 } },
    "required": ["site"]
  },
  "source": { "type": "sitemap", "url": "{+site}/robots.txt", "maxSitemaps": 20 },
  "extract": {
    "jsonata": "$[$contains(loc, '/products/')][[0..($inputs.limit - 1)]].loc",
    "all": true,
    "extract": {
      "follow": {
        "type": "embedded-json",
        "url": { "jsonata": "$" },
        "kind": "json-ld",
        "match": "'Product' in `@type`"
      },
      "fields": {
        "name": { "path": "/name" },
        "price": { "jsonata": "(offers)[0].price", "transform": "number" }
      }
    }
  },
  "limits": { "maxRequests": 80, "concurrency": 4, "delay": 250 },
  "example": [{ "name": "Trail Runner 3", "price": 129 }]
}
```

`robots.txt` → sitemap index → sitemaps → product URLs → each product's JSON-LD. `delay` and `concurrency` keep the crawl polite.

## 24. CSV and TSV files

```json
{
  "name": "price-list",
  "source": { "type": "csv", "url": "https://supplier.example/prices.csv" },
  "extract": {
    "all": true,
    "filter": "$type(sku) = 'string'",
    "fields": {
      "sku": { "path": "/sku" },
      "price": { "path": "/price", "transform": { "number": { "decimal": "," } } },
      "updated": {
        "path": "/updated",
        "transform": { "date": { "picture": "[D01].[M01].[Y0001]" } }
      }
    }
  },
  "example": [{ "sku": "A-1", "price": 12.5, "updated": "2024-05-01T00:00:00.000Z" }]
}
```

Rows become objects keyed by the header line. `filter` runs after `fields`, so it sees the shaped item (an empty `sku` is already `null`). The delimiter is detected (`;` here); `.tsv` URLs and `text/tab-separated-values` responses use tabs. Set `"header": false` for arrays, or `"columns": [...]` for files without a header row.

## 25. Microformats, RDFa, and Open Graph objects

```json
{
  "name": "structured-markup",
  "source": { "type": "html", "url": "https://blog.example/about" },
  "extract": {
    "fields": {
      "card": {
        "from": "microformats",
        "jsonata": "items['h-card' in type][0].properties.{ 'name': name[0], 'url': url[0] }"
      },
      "person": {
        "from": "rdfa",
        "jsonata": "$['https://schema.org/Person' in type][0].properties.name[0]"
      },
      "images": {
        "from": "openGraphObjects",
        "jsonata": "[image.{ 'url': url, 'width': width, 'alt': alt }]"
      },
      "tags": { "from": "openGraphObjects", "path": "/article/tag" }
    }
  },
  "example": {
    "card": { "name": "Jane Doe", "url": "https://blog.example/jane" },
    "person": "Jane Doe",
    "images": [{ "url": "https://blog.example/a.jpg", "width": 1200, "alt": "Jane" }],
    "tags": ["news", "tech"]
  }
}
```

`openGraphObjects` groups structured properties: each `og:image` starts an image object that the following `og:image:width` and `og:image:alt` tags describe. Plain `openGraph` stays a flat property map.

## 26. SvelteKit

```json
{
  "name": "sveltekit-post",
  "source": {
    "type": "embedded-json",
    "url": "https://svelte.example/blog/hello",
    "kind": "sveltekit",
    "match": "$exists(data.post)"
  },
  "extract": {
    "fields": {
      "title": { "path": "/data/post/title" },
      "tags": { "path": "/data/post/tags" },
      "site": { "path": "/data/site" }
    }
  },
  "example": { "title": "Hello", "tags": ["a", "b"], "site": "Demo" }
}
```

The `sveltekit` candidate is `{ nodes, data }`: `nodes` holds each layout's and page's `load` data, and `data` merges them. Responses that SvelteKit serialized for hydration (`data-sveltekit-fetched`) are separate `{ url, status, body }` candidates.

## 27. Gatsby page data

```json
{
  "name": "gatsby-post",
  "source": {
    "type": "embedded-json",
    "url": "https://gatsby.example/blog/hello/",
    "kind": "gatsby"
  },
  "extract": {
    "follow": { "type": "json", "url": { "path": "/pageDataUrl" } },
    "fields": {
      "title": { "path": "/result/data/markdownRemark/frontmatter/title" },
      "html": { "path": "/result/data/markdownRemark/html" }
    }
  },
  "example": { "title": "Hello", "html": "<p>…</p>" }
}
```

Gatsby keeps page data in `/page-data/<path>/page-data.json`. The `gatsby` kind reads `window.pagePath` and points at that file.

## 28. Shopify storefront data

```json
{
  "name": "shopify-page",
  "source": {
    "type": "embedded-json",
    "url": "https://shop.example/products/tee",
    "kind": "shopify",
    "match": "$exists(product)"
  },
  "extract": {
    "fields": {
      "id": { "path": "/product/id" },
      "vendor": { "path": "/product/vendor" },
      "currency": { "path": "/currency" },
      "variants": { "jsonata": "[product.variants.{ 'sku': sku, 'price': price / 100 }]" }
    }
  },
  "example": {
    "id": 7,
    "vendor": "Acme",
    "currency": "EUR",
    "variants": [{ "sku": "T-1", "price": 19.99 }]
  }
}
```

For structured product data from any Shopify store, the `shopify-product` and `shopify-products` definitions in `@scrapeloom/definitions` use the storefront's public JSON endpoints instead.

## 29. Angular TransferState

```json
{
  "name": "angular-state",
  "source": { "type": "embedded-json", "url": "https://ng.example/products", "kind": "angular" },
  "extract": { "jsonata": "$.*[$exists(b)].b", "all": true },
  "example": [{ "id": 1, "name": "Widget" }]
}
```

Angular's HTTP transfer cache stores responses as `{ b: body, s: status, ... }` under hashed keys. Legacy `<app>-state` scripts with `&q;` escaping are decoded too.

## 30. Testing a definition against its example

```ts
import { assertScraper, loadFixtures, recordFetch, saveFixtures } from "@scrapeloom/core/testing";
import { run } from "@scrapeloom/core";

// Once: record the live responses.
const recorder = recordFetch();
await run(product, { inputs: product.exampleInputs, fetch: recorder.fetch });
await saveFixtures("fixtures/product.json", recorder.fixtures());

// In CI: replay and compare with `example`.
await assertScraper(product, {
  fixtures: await loadFixtures("fixtures/product.json"),
  mode: "exact",
});

// As a daily canary against the live site: shape only, since prices change.
await assertScraper(product, { mode: "shape", minCoverage: 0.9 });
```

See [Testing definitions](./testing.md).

## 31. Monitoring field coverage

```ts
import { runWithReport } from "@scrapeloom/core";

const report = await runWithReport(productList, { inputs, trace: true });

for (const field of report.fields) {
  if (field.coverage < 0.9) console.warn(`${field.path}: found ${field.found}/${field.total}`);
  if (field.fallbacks > 0) console.info(`${field.path}: fallback used ${field.fallbacks}×`);
}

// Why is item 3's price missing?
report.trace?.find((entry) => entry.path === "$[3].price");
// { path: "$[3].price", extractor: "css", status: "missing", url: "https://…?page=1", page: 1, preview: "null" }
```

See [Run reports, coverage, and tracing](./reports.md).

## 32. Using curated definitions

```ts
import { run } from "@scrapeloom/core";
import { catalog, githubRepository, pageMetadata, type OutputOf } from "@scrapeloom/definitions";

const meta = await run<OutputOf<typeof pageMetadata>>(pageMetadata, {
  inputs: { url: "https://news.example/a" },
});
meta.title;
meta.image;
meta.publishedAt;

const repo = await run<OutputOf<typeof githubRepository>>(githubRepository, {
  inputs: { owner: "octo-org", repo: "hello-world", token: process.env.GITHUB_TOKEN },
});

catalog.map((entry) => entry.name); // article, article-text, breadcrumbs, event, feed, github-repository, …
```

See the [`@scrapeloom/definitions` catalog](../packages/definitions/README.md).

## 33. Running with a URL

```json
{
  "name": "shop-product",
  "urlPattern": [
    "https://shop.example/products/:slug",
    "https://shop.example/:locale/products/:slug"
  ],
  "inputs": {
    "type": "object",
    "properties": {
      "slug": { "type": "string", "pattern": "^[a-z0-9-]+$" },
      "locale": { "type": "string", "default": "en" }
    },
    "required": ["slug"]
  },
  "source": { "type": "json", "url": "https://shop.example/api/{locale}/products/{slug}" },
  "extract": { "fields": { "name": { "path": "/name" }, "price": { "path": "/price" } } },
  "example": { "name": "Trail Runner 3", "price": 129 },
  "exampleUrl": "https://shop.example/de/products/trail-runner"
}
```

```ts
await run(shopProduct, { url: "https://shop.example/de/products/trail-runner?ref=ad" });
// inputs: { locale: "de", slug: "trail-runner" } → GET https://shop.example/api/de/products/trail-runner
await run(shopProduct, { url: "https://shop.example/products/trail-runner" }); // locale defaults to "en"
await run(shopProduct, { url: "https://elsewhere.example/x" }); // ScraperInputError: does not match any urlPattern
```

The URL a person copies from the browser maps onto the API the definition actually calls. Without `urlPattern`, definitions with a `url` input take the URL as is, and simple templates such as `https://shop.example/p/{id}` are matched in reverse. See [Running with a URL](./definitions.md#running-with-a-url).

## 34. A definition in YAML

```yaml
# yaml-language-server: $schema=https://unpkg.com/@scrapeloom/core@1/schema/scraper-definition.schema.json
name: job-board
description: Open positions for one team, newest first.
inputs:
  type: object
  properties:
    team: { type: string, pattern: "^[a-z-]+$" }
  required: [team]
exampleInputs: { team: platform }
source:
  type: json
  url: https://jobs.example/api/teams/{team}/positions
  request:
    headers: { Accept: application/json }
extract:
  # A block scalar keeps JSONata readable: no JSON string escaping.
  jsonata: |
    positions[status = "open"]^(>postedAt)
  all: true
  fields:
    title: { path: /title }
    location:
      jsonata: location.city & ", " & location.country
    remote: { path: /remote, default: false }
    postedAt: { path: /postedAt } # dates stay strings (YAML 1.2 core schema)
example:
  - title: Staff Engineer
    location: Berlin, DE
    remote: true
    postedAt: 2024-05-02
  - title: Site Reliability Engineer
    location: Lisbon, PT
    remote: false
    postedAt: 2024-04-18
```

```ts
import { readFile } from "node:fs/promises";
import { run } from "@scrapeloom/core";
import { parseDefinition } from "@scrapeloom/core/yaml"; // npm install yaml

const jobBoard = parseDefinition(await readFile("job-board.yaml", "utf8"));
const jobs = await run(jobBoard, { inputs: { team: "platform" } });
```

`parseDefinition()` validates the definition and reports problems with their line and column. See [Writing definitions in YAML](./definitions.md#writing-definitions-in-yaml).

## 35. Streaming chat completion (server-sent events)

Streaming APIs answer with `text/event-stream`. The `sse` source sends the request (here a `POST` with a JSON body), reads the stream as it arrives, and returns its events; JSON `data` is parsed.

```json
{
  "name": "chat-completion-stream",
  "description": "Streams a chat completion from an OpenAI-compatible API and joins the deltas.",
  "inputs": {
    "type": "object",
    "properties": {
      "prompt": { "type": "string" },
      "model": { "type": "string", "default": "small-model" },
      "apiKey": { "type": "string" }
    },
    "required": ["prompt", "apiKey"]
  },
  "source": {
    "type": "sse",
    "url": "https://llm.example/v1/chat/completions",
    "request": {
      "headers": { "Authorization": { "jsonata": "'Bearer ' & apiKey" } },
      "body": {
        "type": "json",
        "jsonata": "{ 'model': model, 'stream': true, 'messages': [{ 'role': 'user', 'content': prompt }] }"
      },
      "timeout": 60000
    }
  },
  "extract": {
    "fields": {
      "text": { "jsonata": "$join(data.choices[0].delta.content)" },
      "model": { "path": "/0/data/model" },
      "chunks": { "jsonata": "$count($)" }
    }
  },
  "example": { "text": "Hello! How can I help?", "model": "small-model", "chunks": 3 }
}
```

The stream ends at the `data: [DONE]` sentinel, which is not returned. For APIs that name their events (`event: message_stop`), use `"until": "message_stop"`; `"maxEvents": 100` caps any stream. A stream that never ends (live updates) is cut off by the request `timeout`, and the events received until then are returned with a `STREAM_INCOMPLETE` warning instead of an error. NDJSON streams (`application/x-ndjson`, as some local model servers send) are read by the same source.

## 36. Calendar events (iCalendar)

```json
{
  "name": "meetup-calendar",
  "source": { "type": "ical", "url": "webcal://meetups.example/calendar.ics" },
  "extract": {
    "jsonata": "events[status != 'CANCELLED']",
    "all": true,
    "fields": {
      "title": { "path": "/summary" },
      "start": { "path": "/start" },
      "end": { "path": "/end" },
      "allDay": { "path": "/allDay" },
      "location": { "path": "/location" },
      "recurring": { "jsonata": "rrule != null" }
    }
  },
  "example": [
    {
      "title": "TypeScript Paris #42",
      "start": "2024-06-12T16:30:00.000Z",
      "end": "2024-06-12T19:00:00.000Z",
      "allDay": false,
      "location": "Station F, Paris",
      "recurring": false
    },
    {
      "title": "Summer break",
      "start": "2024-08-01",
      "end": "2024-09-01",
      "allDay": true,
      "location": null,
      "recurring": false
    }
  ]
}
```

`webcal://` links are fetched over HTTPS. Times with an IANA `TZID` (`Europe/Paris`) become UTC; all-day events are plain dates, and `end` is exclusive. Recurring events are not expanded: `rrule` holds the raw rule. To start from an events page instead, follow its "Subscribe" link: `{ "follow": { "type": "ical", "url": { "css": "a[href^='webcal:']", "attr": "href" } }, "extract": { "path": "/events" } }`.
