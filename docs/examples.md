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
- [37. JSON:API](#37-jsonapi)
- [38. ActivityPub and ActivityStreams collections](#38-activitypub-and-activitystreams-collections)
- [39. Hydra collections (API Platform)](#39-hydra-collections-api-platform)
- [40. Discovery documents: llms.txt and web app manifests](#40-discovery-documents-llmstxt-and-web-app-manifests)
- [41. Laravel Livewire components](#41-laravel-livewire-components)
- [42. Hotwire Turbo Streams](#42-hotwire-turbo-streams)
- [43. Lazy Turbo Frames](#43-lazy-turbo-frames)
- [44. Phoenix LiveView pages](#44-phoenix-liveview-pages)
- [45. Stimulus values](#45-stimulus-values)
- [46. Analytics data layers (`dataLayer.push`, `gtag`)](#46-analytics-data-layers-datalayerpush-gtag)
- [47. TanStack Query and tRPC caches](#47-tanstack-query-and-trpc-caches)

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

SvelteKit also serves the same `load` data, without the HTML, at `__data.json` next to the page. It is devalue-encoded; `"format": "devalue"` decodes it into the same `{ nodes, data }` shape, so the extractor does not change:

```json
{
  "name": "sveltekit-data",
  "source": {
    "type": "json",
    "url": "https://svelte.example/blog/hello/__data.json",
    "format": "devalue"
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

Promises returned from `load` are streamed as later lines of the response and are resolved in place. Nuxt's prerendered `_payload.json` files use the same format: `"format": "devalue"` decodes them to what the `nuxt` embedded kind gives for the page.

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

See the [`@scrapeloom/definitions` catalog](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md).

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
# yaml-language-server: $schema=https://andrewkucz.github.io/scrapeloom/schema/v2/definition.json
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

## 37. JSON:API

[JSON:API](https://jsonapi.org) responses keep related resources apart: an article's `relationships.author` holds only `{ "type": "people", "id": "9" }`, and the person is in the top-level `included` array. The `jsonApi` transform joins them back together:

```json
{
  "name": "cms-articles",
  "request": { "headers": { "Accept": "application/vnd.api+json" } },
  "source": {
    "type": "json",
    "url": "https://cms.example/jsonapi/articles?include=author,comments.author&page[size]=2",
    "pagination": { "type": "next", "next": { "path": "/links/next" }, "maxPages": 20 }
  },
  "extract": {
    "pipe": [
      { "transform": "jsonApi" },
      {
        "all": true,
        "fields": {
          "id": { "path": "/id" },
          "title": { "path": "/title" },
          "author": { "path": "/author/name" },
          "comments": { "jsonata": "comments.{ 'body': body, 'by': author.name }", "all": true }
        }
      }
    ]
  },
  "example": [
    {
      "id": "1",
      "title": "JSON:API paints my bikeshed!",
      "author": "Dan Gebhardt",
      "comments": [{ "body": "First!", "by": "Ada" }]
    }
  ]
}
```

- After `jsonApi`, each article is `{ id, type, title, ..., author: { id, type, name }, comments: [...] }`, with nested includes (`comments.author`) resolved too. See [JSON:API documents](./definitions.md#jsonapi-documents) for the exact rules.
- `links.next` may be a URL or a v1.1 link object (`{ "href": "...", "meta": {...} }`); `next` pagination accepts both, and `null` on the last page ends it.
- The curated [`jsonapi-collection`](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md) definition does this for any JSON:API URL.

## 38. ActivityPub and ActivityStreams collections

ActivityPub servers (Mastodon, Pleroma, Misskey, Pixelfed, ...) publish an account's posts as an ActivityStreams `OrderedCollection`. The collection holds only a link to its `first` page; each `OrderedCollectionPage` has `orderedItems` and a `next` link. Two `follow`s and `next` pagination walk it:

```json
{
  "name": "fediverse-posts",
  "inputs": {
    "type": "object",
    "properties": {
      "actor": { "type": "string", "description": "e.g. https://mastodon.social/users/Gargron" }
    },
    "required": ["actor"]
  },
  "request": { "headers": { "Accept": "application/activity+json" } },
  "source": { "type": "json", "url": "{+actor}" },
  "extract": {
    "follow": { "type": "json", "url": { "path": "/outbox" } },
    "extract": {
      "follow": {
        "type": "json",
        "url": { "path": "/first" },
        "pagination": { "type": "next", "next": { "path": "/next" }, "maxPages": 3 }
      },
      "extract": {
        "jsonata": "orderedItems[type = 'Create']",
        "all": true,
        "fields": {
          "url": { "path": "/object/url" },
          "published": { "path": "/published", "transform": "date" },
          "text": { "path": "/object/content", "transform": "stripTags" }
        }
      }
    }
  },
  "exampleInputs": { "actor": "https://social.example/users/lena" },
  "example": [
    {
      "url": "https://social.example/@lena/105",
      "published": "2024-05-12T05:40:00.000Z",
      "text": "Sunrise over the bay #timelapse"
    }
  ]
}
```

- `first` and `next` may be URLs or embedded objects; [link objects](./definitions.md#link-objects) with an absolute `id` or an `href` are followed, so both forms work.
- The `Accept` header asks for ActivityStreams. Without it, some servers return the HTML profile page.
- An empty page (`orderedItems: []`) ends pagination, as does a page without `next`.
- The curated [`activitypub-outbox`](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md) definition adds the actor profile, boosts (`Announce`), content warnings, attachments, and hashtags, and also reads collections that list their items inline.

## 39. Hydra collections (API Platform)

[Hydra](https://www.hydra-cg.com/spec/latest/core/) collections (the JSON-LD format of API Platform) list their members in `hydra:member` and link the next page from `hydra:view`. API Platform 4 drops the `hydra:` prefix by default, so this definition accepts both forms:

```json
{
  "name": "bookshop",
  "request": { "headers": { "Accept": "application/ld+json" } },
  "source": {
    "type": "json",
    "url": "https://bookshop.example/books?order[title]=asc",
    "pagination": {
      "type": "next",
      "next": { "first": [{ "path": "/hydra:view/hydra:next" }, { "path": "/view/next" }] },
      "maxPages": 20
    }
  },
  "extract": {
    "first": [{ "path": "/hydra:member" }, { "path": "/member" }],
    "all": true,
    "fields": {
      "id": { "path": "/@id", "transform": "url" },
      "title": { "path": "/title" },
      "author": { "path": "/author" }
    }
  },
  "example": [
    { "id": "https://bookshop.example/books/1", "title": "Dune", "author": "Frank Herbert" }
  ]
}
```

- `Accept: application/ld+json` matters: API Platform answers `application/json` with a plain array, without the Hydra controls.
- `@id` values are relative IRIs; the `url` transform resolves them against the page.
- HAL APIs work the same way: read `{ "path": "/_embedded/books" }` and paginate with `{ "path": "/_links/next" }` (a `{ "href": ... }` link object).

## 40. Discovery documents: llms.txt and web app manifests

An [llms.txt](https://llmstxt.org) file is Markdown with a fixed outline. The `llmsTxt` transform parses it; JSONata then picks what you need, here the links outside the "Optional" section:

```json
{
  "name": "docs-for-llms",
  "source": { "type": "text", "url": "https://docs.example/llms.txt" },
  "extract": {
    "pipe": [
      { "transform": "llmsTxt" },
      { "jsonata": "sections[optional = false].links.{ 'title': title, 'url': url }", "all": true }
    ]
  },
  "example": [
    { "title": "Quick start", "url": "https://docs.example/start.md" },
    { "title": "REST API", "url": "https://docs.example/api/rest.md" }
  ]
}
```

A [Web App Manifest](https://www.w3.org/TR/appmanifest/) is found through the page's `<link rel="manifest">`. Its URLs are relative to the manifest, which is the document `follow` fetched, so the `url` transform resolves them correctly:

```json
{
  "name": "app-icons",
  "inputs": {
    "type": "object",
    "properties": { "url": { "type": "string" } },
    "required": ["url"]
  },
  "source": { "type": "html", "url": "{+url}" },
  "extract": {
    "follow": { "type": "json", "url": { "css": "link[rel~='manifest']", "attr": "href" } },
    "fields": {
      "name": { "first": [{ "path": "/name" }, { "path": "/short_name" }] },
      "startUrl": { "path": "/start_url", "transform": "url" },
      "icons": {
        "path": "/icons",
        "all": true,
        "fields": { "src": { "path": "/src", "transform": "url" }, "sizes": { "path": "/sizes" } }
      }
    }
  },
  "exampleInputs": { "url": "https://weather.example/forecast/berlin" },
  "example": {
    "name": "Weather Example",
    "startUrl": "https://weather.example/?source=pwa",
    "icons": [{ "src": "https://weather.example/static/icons/icon-192.png", "sizes": "192x192" }]
  }
}
```

The curated [`llms-txt`](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md) and [`web-app-manifest`](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md) definitions return the complete documents; `web-app-manifest` also applies the manifest spec's processing rules (a cross-origin `start_url` falls back to the page, `id` and `scope` defaults, `display` defaults to `browser`).

## 41. Laravel Livewire components

```json
{
  "name": "livewire-posts",
  "source": {
    "type": "embedded-json",
    "url": "https://blog.example/posts",
    "kind": "livewire",
    "match": "name = 'posts.index'"
  },
  "extract": {
    "fields": {
      "search": { "path": "/data/search" },
      "posts": { "jsonata": "data.posts.{ 'id': id, 'title': title }", "all": true },
      "authorId": { "path": "/data/author/key" }
    }
  },
  "example": {
    "search": "laravel",
    "posts": [
      { "id": 1, "title": "Hello Livewire" },
      { "id": 2, "title": "Synthesizers" }
    ],
    "authorId": 42
  }
}
```

Each Livewire component on the page is one `livewire` candidate, `{ name, id, version, parent, data, snapshot, effects }`, read from its `wire:snapshot` (Livewire 3) or `wire:initial-data` (Livewire 2) attribute. Livewire 3 wraps arrays, collections, enums, dates, and models in `[value, { "s": ... }]` tuples; `data` unwraps them, so `posts` above is a plain array even though Livewire sent a collection of arrays. A model property such as `author` holds only its identity (`{ "class": "App\\Models\\User", "key": 42 }`). Use `"all": true` with a `match` on `name` to collect every instance of a repeated component (one per list row, for example). See [Livewire](./definitions.md#livewire).

## 42. Hotwire Turbo Streams

```json
{
  "name": "turbo-stream-messages",
  "source": {
    "type": "html",
    "url": "https://chat.example/rooms/1/messages",
    "request": { "headers": { "Accept": "text/vnd.turbo-stream.html, text/html" } }
  },
  "extract": {
    "css": "turbo-stream[action=append][target=messages] > template > .message",
    "all": true,
    "fields": {
      "id": { "css": ":scope", "attr": "id" },
      "author": { "css": ".author" },
      "body": { "css": ".body" }
    }
  },
  "example": [
    { "id": "message_42", "author": "Ann", "body": "Hello & welcome" },
    { "id": "message_43", "author": "Bo", "body": "Hi!" }
  ]
}
```

A Turbo Stream response (`text/vnd.turbo-stream.html`) is a list of `<turbo-stream action="..." target="...">` elements, each carrying new HTML in a `<template>`. The `html` source parses it, and template content is selectable like any other markup. The `Accept` header asks the server for streams instead of a full page, as Turbo does. See [Hotwire Turbo](./definitions.md#hotwire-turbo) for a generic "every action" extractor.

## 43. Lazy Turbo Frames

```json
{
  "name": "post-with-comments",
  "source": { "type": "html", "url": "https://blog.example/posts/1" },
  "extract": {
    "fields": {
      "title": { "css": "turbo-frame#post_1 h1" },
      "comments": {
        "css": "turbo-frame#comments[src]",
        "extract": {
          "follow": {
            "type": "html",
            "url": { "css": ":scope", "attr": "src" },
            "variables": { "frame": { "css": ":scope", "attr": "id" } },
            "request": { "headers": { "Turbo-Frame": { "jsonata": "frame" } } }
          },
          "extract": {
            "css": "turbo-frame#comments > .comment",
            "all": true,
            "fields": { "author": { "css": ".author" }, "body": { "css": ".body" } }
          }
        }
      }
    }
  },
  "example": {
    "title": "Hello Turbo",
    "comments": [
      { "author": "Ann", "body": "Great post" },
      { "author": "Bo", "body": "Thanks!" }
    ]
  }
}
```

The page ships `<turbo-frame id="comments" src="/posts/1/comments" loading="lazy">` with a placeholder, and the browser fetches the frame afterwards. `follow` fetches it too, sending the frame id in the `Turbo-Frame` header like Turbo does (turbo-rails then renders just the frame). The header is computed from the frame's `id`, so the same extractor works for any frame.

## 44. Phoenix LiveView pages

```json
{
  "name": "liveview-products",
  "source": { "type": "html", "url": "https://shop.example/products" },
  "extract": {
    "css": "[data-phx-main] [phx-update=stream] > [id]",
    "all": true,
    "fields": {
      "id": { "css": ":scope", "attr": "id" },
      "name": { "css": "h2" },
      "price": { "css": ".price", "transform": "number" }
    }
  },
  "example": [
    { "id": "products-1", "name": "Widget", "price": 5 },
    { "id": "products-2", "name": "Gadget", "price": 7.5 }
  ]
}
```

A LiveView's first response is a complete server render, so CSS is all you need: the main view is `[data-phx-main]`, and LiveView streams render their items as children of a `phx-update="stream"` container with DOM ids like `products-1`. The `data-phx-session` and `data-phx-static` tokens are signed server state and are not decoded, and later updates travel over a WebSocket, which ScrapeLoom does not open. `inspect()` lists the page's LiveViews, LiveComponents, and streams. See [Phoenix LiveView](./definitions.md#phoenix-liveview).

## 45. Stimulus values

```json
{
  "name": "stimulus-price-history",
  "source": { "type": "html", "url": "https://shop.example/p/1/history" },
  "extract": {
    "css": "[data-controller~=price-chart]",
    "fields": {
      "series": { "css": ":scope", "attr": "data-price-chart-series-value", "transform": "json" },
      "currency": { "css": ":scope", "attr": "data-price-chart-currency-value" },
      "live": { "css": ":scope", "attr": "data-price-chart-live-value", "transform": "boolean" }
    }
  },
  "example": {
    "series": [
      { "date": "2024-05-01", "price": 19.99 },
      { "date": "2024-06-01", "price": 17.5 }
    ],
    "currency": "EUR",
    "live": true
  }
}
```

Stimulus controllers read typed values from `data-<controller>-<name>-value` attributes: `Array` and `Object` values are JSON, and `Number` and `Boolean` values are strings, so the `json`, `number`, and `boolean` transforms convert them.

## 46. Analytics data layers (`dataLayer.push`, `gtag`)

Shops hand product data to Google Tag Manager and GA4 by calling a function rather than assigning a variable: `dataLayer.push({ event: "view_item", ecommerce: { items: [...] } })`, often several times per page. The `call` kind reads the literal arguments of those calls; `callee` names the function.

```json
{
  "name": "ga4-view-item",
  "source": {
    "type": "embedded-json",
    "url": "https://shop.example/p/widget",
    "callee": "dataLayer.push",
    "match": "event = 'view_item'"
  },
  "extract": {
    "fields": {
      "currency": { "path": "/ecommerce/currency" },
      "items": {
        "path": "/ecommerce/items",
        "all": true,
        "fields": {
          "id": { "path": "/item_id" },
          "name": { "path": "/item_name" },
          "price": { "path": "/price" }
        }
      }
    }
  },
  "example": {
    "currency": "USD",
    "items": [{ "id": "W-1", "name": "Widget", "price": 19.99 }]
  }
}
```

- A call with one argument gives that argument; a call with several gives the arguments array, so `gtag("event", "view_item", {...})` is `["event", "view_item", {...}]` (`"callee": "gtag", "match": "$[1] = 'view_item'"`, then `{ "path": "/2/items" }`).
- `"all": true` collects every matching push. `window.dataLayer.push` and `window["dataLayer"].push` are the same callee.
- Drupal 7 merges its settings with `jQuery.extend(Drupal.settings, {...})`: `"callee": "jQuery.extend"` gives `[null, {...}]` (the target is not a literal), so read `{ "path": "/1" }`.
- Without `callee`, automatic discovery reads only `dataLayer.push`, `gtag`, and `jQuery.extend` / `$.extend` / `Object.assign` into `Drupal.settings` or a state-like global. `inspect()` proposes GA4 ecommerce events it finds. See [Embedded data](./definitions.md#embedded-data).

## 47. TanStack Query and tRPC caches

Apps built on TanStack Query (React Query) prefetch their API calls on the server and send the results along in the page as a dehydrated query cache. With the App Router it sits in the props of `<HydrationBoundary state={dehydrate(queryClient)}>`; with tRPC each query key starts with the procedure path, `[["post", "list"], { "input": {...}, "type": "query" }]`, and the data is often wrapped by superjson as `{ "json": ..., "meta": ... }`. The `dehydratedQueries` transform lists the queries and unwraps superjson, and JSONata picks the one you need by its hash:

```json
{
  "name": "trpc-latest-posts",
  "source": {
    "type": "rsc",
    "url": "https://blog.example/",
    "select": "props",
    "match": "$exists(state.queries)"
  },
  "extract": {
    "pipe": [
      {
        "path": "/state",
        "transform": [
          "dehydratedQueries",
          {
            "jsonata": "$[$contains(hash, '[[\"post\",\"list\"]') and status = 'success'].data.items"
          }
        ]
      },
      {
        "all": true,
        "fields": {
          "id": { "path": "/id" },
          "title": { "path": "/title" },
          "published": { "path": "/createdAt" }
        }
      }
    ]
  },
  "example": [
    { "id": 2, "title": "Second post", "published": "2024-06-11T09:00:00.000Z" },
    { "id": 1, "title": "Hello", "published": "2024-06-10T09:00:00.000Z" }
  ]
}
```

- Each query becomes `{ key, hash, status, data, error, updatedAt }`. Pending and failed queries are listed too, so filter on `status`. See [TanStack Query dehydrated state](./definitions.md#tanstack-query-dehydrated-state).
- With the Pages Router the state is in `__NEXT_DATA__`: an `embedded-json` source with `"kind": "next-data"` and `"path": "/props/pageProps/dehydratedState"` (tRPC: `/props/pageProps/trpcState`). Other frameworks keep it in loader data, a Nuxt payload, or a global such as `window.__REACT_QUERY_STATE__`; `inspect()` finds it and proposes the path.
- superjson already writes dates as ISO 8601 strings, so `createdAt` needs no `date` transform.
