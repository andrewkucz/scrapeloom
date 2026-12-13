/** Realistic variants the fixtures don't cover; each one once failed a whole run or gave a wrong type. */
import { run } from "@scrapeloom/core";
import { describe, expect, test } from "vite-plus/test";
import {
  article,
  breadcrumbs,
  event,
  feed,
  hackerNewsTop,
  icalEvents,
  jobPosting,
  type OutputOf,
  pageMetadata,
  product,
} from "../src/index.ts";

const page =
  (body: string, type = "text/html") =>
  async (url: string) =>
    Object.defineProperty(new Response(body, { headers: { "content-type": type } }), "url", {
      value: url,
    });
const ld = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const url = "https://site.example/page";

describe("definition variants", () => {
  test("page-metadata: keywords in both a name= and an itemprop= meta tag (video pages)", async () => {
    const html = `<html><head><title>Clip</title>
      <meta name="keywords" content="music, live, 80s">
      <meta itemprop="keywords" content="music,live,80s"></head></html>`;
    const data = await run<OutputOf<typeof pageMetadata>>(pageMetadata, {
      inputs: { url },
      fetch: page(html),
    });
    expect(data.title).toBe("Clip");
    expect(data.keywords).toEqual(["music", "live", "80s"]);
  });

  test("ical-events: an Outlook export (Windows TZID, LF line endings, email-only organizer)", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "PRODID:-//Microsoft Corporation//Outlook 16.0 MIMEDIR//EN",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      'DTSTART;TZID="W. Europe Standard Time":20240506T090000',
      'DTEND;TZID="W. Europe Standard Time":20240506T093000',
      "ORGANIZER:mailto:team@corp.example",
      "SUMMARY;LANGUAGE=en-us:Stand-up",
      "UID:040000008200E00074C5B7101A82E008",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const data = await run<OutputOf<typeof icalEvents>>(icalEvents, {
      inputs: { url: "https://corp.example/calendar.ics" },
      fetch: page(ics, "text/calendar"),
    });
    expect(data.name).toBeNull();
    expect(data.events[0]).toMatchObject({
      title: "Stand-up",
      start: "2024-05-06T09:00:00",
      end: "2024-05-06T09:30:00",
      timezone: "W. Europe Standard Time",
      organizer: "team@corp.example",
      categories: [],
    });
  });

  test("feed: an Atom enclosure without a type", async () => {
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>F</title><entry><id>1</id><title>E</title><link rel="enclosure" href="https://x.example/a.mp3"/></entry></feed>`;
    const data = (await run(feed, {
      inputs: { url },
      fetch: page(atom, "application/atom+xml"),
    })) as {
      items: { image: unknown }[];
    };
    expect(data.items[0]!.image).toBeNull();
  });

  test("event: numeric postal code, free price, untyped location, AggregateOffer", async () => {
    const data = await run(event, {
      inputs: { url },
      fetch: page(
        ld({
          "@type": "Event",
          name: "E",
          location: { name: "Hall", address: { addressLocality: "NYC", postalCode: 10001 } },
          offers: [
            { price: "Free", priceCurrency: "USD" },
            { "@type": "AggregateOffer", lowPrice: 10, priceCurrency: "USD" },
          ],
        }),
      ),
    });
    expect(data).toMatchObject([
      {
        venue: "Hall",
        address: "NYC, 10001",
        offers: [{ currency: "USD" }, { price: 10, currency: "USD" }],
      },
    ]);
  });

  test("product: decimal-comma rating, price 0, priceSpecification arrays", async () => {
    const zero = await run(product, {
      inputs: { url },
      fetch: page(
        ld({
          "@type": "Product",
          name: "Free",
          offers: { price: 0, priceCurrency: "EUR" },
          aggregateRating: { ratingValue: "4,5", reviewCount: "3" },
        }),
      ),
    });
    expect(zero).toMatchObject({ price: 0, currency: "EUR", rating: { value: 4.5, count: 3 } });
    const spec = await run(product, {
      inputs: { url },
      fetch: page(
        ld({
          "@type": "Product",
          name: "S",
          offers: {
            "@type": "Offer",
            priceSpecification: [
              { price: 10, priceCurrency: "USD" },
              { price: 15, priceCurrency: "USD" },
            ],
          },
        }),
      ),
    });
    expect(spec).toMatchObject({ price: 10, currency: "USD" });
  });

  test("breadcrumbs: numeric order beyond 9, and a final crumb without item", async () => {
    const items = Array.from({ length: 11 }, (_, index) => ({
      "@type": "ListItem",
      position: String(index + 1),
      name: `c${index + 1}`,
      ...(index < 10 ? { item: `https://site.example/${index + 1}` } : {}),
    })).reverse();
    const data = (await run(breadcrumbs, {
      inputs: { url },
      fetch: page(ld({ "@type": "BreadcrumbList", itemListElement: items })),
    })) as { position: number; url: string | null }[];
    expect(data.map((crumb) => crumb.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(data.at(-1)).toEqual({ position: 11, name: "c11", url: null });
  });

  test("job-posting: plain-number salary, minValue 0, text address", async () => {
    const data = await run(jobPosting, {
      inputs: { url },
      fetch: page(
        ld({
          "@type": "JobPosting",
          title: "T",
          jobLocation: { "@type": "Place", address: "Berlin, Germany" },
          baseSalary: {
            "@type": "MonetaryAmount",
            currency: "EUR",
            value: 120000,
            unitText: "YEAR",
          },
        }),
      ),
    });
    expect(data).toMatchObject({
      locations: ["Berlin, Germany"],
      salary: { currency: "EUR", min: 120000, max: 120000, unit: "YEAR" },
    });
    const zero = await run(jobPosting, {
      inputs: { url },
      fetch: page(
        ld({
          "@type": "JobPosting",
          title: "T",
          baseSalary: { currency: "USD", value: { minValue: 0, maxValue: 10 } },
        }),
      ),
    });
    expect(zero).toMatchObject({ salary: { min: 0, max: 10 } });
  });

  test("article: isAccessibleForFree as a lowercase string", async () => {
    const data = await run(article, {
      inputs: { url },
      fetch: page(ld({ "@type": "NewsArticle", headline: "H", isAccessibleForFree: "false" })),
    });
    expect(data).toMatchObject({ isPaywalled: true });
  });

  test("hacker-news-top: deleted (null) items are skipped", async () => {
    const data = await run(hackerNewsTop, {
      inputs: { limit: 2 },
      fetch: async (requested) => {
        const body = requested.endsWith("topstories.json")
          ? "[1,2]"
          : requested.endsWith("/1.json")
            ? "null"
            : JSON.stringify({ id: 2, title: "T", score: 1, by: "a", time: 0 });
        return Object.defineProperty(
          new Response(body, { headers: { "content-type": "application/json" } }),
          "url",
          { value: requested },
        );
      },
    });
    expect((data as { id: number }[]).map((story) => story.id)).toEqual([2]);
  });
});

test("event: a single-part address", async () => {
  const data = await run(event, {
    inputs: { url },
    fetch: page(
      ld({
        "@type": "Event",
        name: "E",
        location: { name: "Hall", address: { addressLocality: "NYC" } },
      }),
    ),
  });
  expect(data).toMatchObject([{ address: "NYC" }]);
});
