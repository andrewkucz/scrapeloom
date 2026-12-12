import { describe, expect, test } from "vite-plus/test";
import { extractPageMetadata, run } from "../src/index.ts";
import { fixtureFetch, html } from "./helpers.ts";

const page = `<!doctype html><html lang="en-GB"><head>
<title>
  Widget | Acme
</title>
<meta name="description" content="The best widget">
<meta property="og:title" content="Widget">
<meta property="og:image" content="https://cdn.test/1.jpg">
<meta property="og:image" content="/2.jpg">
<meta property="og:url" content="/products/widget">
<meta name="og:type" content="product">
<meta property="product:price:amount" content="19.99">
<meta name="twitter:card" content="summary_large_image">
<meta name="DC.creator" content="Ann">
<link rel="canonical" href="/products/widget">
<link rel="alternate" type="application/rss+xml" href="/feed.xml" title="Feed">
<link rel="icon" href="/favicon.ico" sizes="any">
<script type="application/ld+json">[{"@context":"https://schema.org","@type":"WebSite","name":"Acme"}]</script>
</head><body>
<div itemscope itemtype="https://schema.org/Product" itemid="/products/widget" itemref="extra">
  <span itemprop="name">Widget</span>
  <img itemprop="image" src="/img/w.png">
  <a itemprop="url" href="/products/widget">link</a>
  <time itemprop="releaseDate">2024-01-01</time>
  <meta itemprop="sku" content="W-1">
  <data itemprop="gtin" value="0123456789012">GTIN</data>
  <div itemprop="offers" itemscope itemtype="https://schema.org/Offer">
    <span itemprop="price">19.99</span><span itemprop="priceCurrency">USD</span>
  </div>
  <span itemprop="color brand">Blue</span>
</div>
<p id="extra"><span itemprop="description">Shiny</span></p>
</body></html>`;

describe("metadata", () => {
  const metadata = extractPageMetadata(page, "https://shop.test/p?id=1");

  test("title, description, canonical, lang, links", () => {
    expect(metadata.title).toBe("Widget | Acme");
    expect(metadata.description).toBe("The best widget");
    expect(metadata.canonical).toBe("https://shop.test/products/widget");
    expect(metadata.lang).toBe("en-GB");
    expect(metadata.feeds).toEqual([
      {
        rel: ["alternate"],
        href: "https://shop.test/feed.xml",
        type: "application/rss+xml",
        title: "Feed",
      },
    ]);
    expect(metadata.icons).toEqual([
      { rel: ["icon"], href: "https://shop.test/favicon.ico", sizes: "any" },
    ]);
  });

  test("Open Graph (repeated properties become arrays, name= is accepted), Twitter, Dublin Core", () => {
    expect(metadata.openGraph).toEqual({
      "og:title": "Widget",
      "og:image": ["https://cdn.test/1.jpg", "https://shop.test/2.jpg"],
      "og:url": "https://shop.test/products/widget",
      "og:type": "product",
      "product:price:amount": "19.99",
    });
    expect(metadata.twitter).toEqual({ card: "summary_large_image" });
    expect(metadata.dublinCore).toEqual({ "dc.creator": "Ann" });
    expect(metadata.meta.description).toBe("The best widget");
  });

  test("JSON-LD", () => {
    expect(metadata.jsonLd).toEqual([
      { "@context": "https://schema.org", "@type": "WebSite", name: "Acme" },
    ]);
  });

  test("WHATWG microdata with itemref, nested items, URL resolution, and value rules", () => {
    expect(metadata.microdata).toEqual([
      {
        type: ["https://schema.org/Product"],
        id: "https://shop.test/products/widget",
        properties: {
          name: ["Widget"],
          image: ["https://shop.test/img/w.png"],
          url: ["https://shop.test/products/widget"],
          releaseDate: ["2024-01-01"],
          sku: ["W-1"],
          gtin: ["0123456789012"],
          offers: [
            {
              type: ["https://schema.org/Offer"],
              properties: { price: ["19.99"], priceCurrency: ["USD"] },
            },
          ],
          color: ["Blue"],
          brand: ["Blue"],
          description: ["Shiny"],
        },
      },
    ]);
  });

  test("available as `from` representations in definitions", async () => {
    const { fetch } = fixtureFetch({ "https://shop.test/p": html(page) });
    const result = await run(
      {
        name: "meta",
        source: { type: "html", url: "https://shop.test/p" },
        extract: {
          fields: {
            title: { from: "metadata", jsonata: "title" },
            images: { from: "openGraph", jsonata: "`og:image`", all: true },
            price: {
              from: "microdata",
              jsonata: "properties.offers.properties.price[0]",
              transform: "number",
            },
          },
        },
        example: {},
      },
      { fetch },
    );
    expect(result).toEqual({
      title: "Widget | Acme",
      images: ["https://cdn.test/1.jpg", "https://shop.test/2.jpg"],
      price: 19.99,
    });
  });
});
