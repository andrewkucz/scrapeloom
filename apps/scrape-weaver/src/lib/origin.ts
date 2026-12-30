/**
 * Where a suggested definition's data comes from, in words: what it is, how
 * far it can be relied on, and where to find it in the response.
 */
import type { ScraperDefinition } from "@scrapeloom/core";

/**
 * What was inspected: an HTML page, another response (an API, a feed), or a
 * response captured while a page loaded in a browser.
 */
export type Inspected = "page" | "response" | "captured";

export interface Origin {
  /** A few words, for a badge. */
  label: string;
  /** What it is, and what to expect of it. */
  about: string;
  facts: [name: string, value: string][];
}

const HYDRATION =
  "Data the site puts in the page for its own scripts. It often holds more than the page shows, but its shape can change when the site is updated.";
const ENDPOINT =
  "A separate address that serves this page’s data without the page around it. The scraper requests it directly.";

/** Embedded data by kind: what to call it, where it is, and what it is when that is not hydration data. */
const EMBEDDED: Record<string, [label: string, where: string, about?: string]> = {
  "json-ld": [
    "JSON-LD",
    '<script type="application/ld+json">',
    "Structured data the site publishes in the page for search engines. It uses a shared vocabulary (schema.org), so it tends to survive redesigns.",
  ],
  json: ["JSON in the page", "a JSON <script>"],
  attribute: ["JSON in the page", "an HTML attribute that holds JSON"],
  "next-data": ["Next.js data", '<script id="__NEXT_DATA__">'],
  nuxt: ["Nuxt data", "the Nuxt payload script"],
  remix: ["Remix data", "window.__remixContext"],
  "react-router": ["React Router data", "window.__reactRouterContext"],
  apollo: ["Apollo cache", "window.__APOLLO_STATE__"],
  inertia: ["Inertia data", "the data-page attribute"],
  astro: ["Astro data", "the props of Astro islands"],
  sveltekit: ["SvelteKit data", "the SvelteKit start script"],
  qwik: ["Qwik data", '<script type="qwik/json">'],
  angular: ["Angular data", "the Angular state script"],
  gatsby: ["Gatsby data", "the Gatsby page script"],
  shopify: ["Shopify data", "Shopify’s storefront scripts"],
  livewire: ["Livewire data", "Livewire component snapshots"],
};

/** Responses that are data already, by source type. */
const RESPONSES: Record<string, [label: string, about: string]> = {
  json: ["JSON response", "The response is JSON, so fields are read from it by name."],
  feed: ["Feed", "An RSS, Atom or JSON feed: a stable format made for other programs to read."],
  sitemap: ["Sitemap", "The list of pages the site publishes for search engines."],
  csv: ["CSV", "A table of values, with fields named by its header line."],
  sse: ["Event stream", "Events the server sends one after another, with their data parsed."],
  ical: ["Calendar", "An iCalendar file: a standard format for events."],
  xml: ["XML", "An XML document, read with selectors or XPath."],
  text: ["Text", "The text of the response, as it is."],
  rsc: [
    "React Server Components",
    "The data React’s server components were rendered from. It often holds more than the page shows, but its shape can change when the site is updated.",
  ],
};

const list = (value: unknown): string[] =>
  [value].flat().filter((item): item is string => typeof item === "string");

export function originOf(definition: ScraperDefinition, inspected: Inspected): Origin {
  const source = definition.source as unknown as Record<string, unknown>;
  const extract = definition.extract as Record<string, unknown>;
  const type = String(source.type);
  const follow = extract.follow as { url?: unknown } | undefined;

  let label = type;
  let about = "";
  let where: string | undefined;
  if (follow || (type === "json" && inspected === "page")) {
    [label, about] = ["Data endpoint", ENDPOINT];
  } else if (type === "embedded-json") {
    const [kind = ""] = list(source.kind);
    const variables = list(source.variable);
    const callees = list(source.callee);
    about = HYDRATION;
    if (callees.length > 0) {
      label = "Script call";
      where = callees.map((name) => `${name}(…)`).join(", ");
      about =
        "Values the page’s scripts pass to a function, often for analytics. They are plain data in the HTML, but can change when the site is updated.";
    } else if (variables.length > 0) {
      label = "Script data";
      where = variables.join(", ");
    } else {
      const known = EMBEDDED[kind];
      label = known?.[0] ?? "Data in the page";
      about = known?.[2] ?? HYDRATION;
      where = list(source.selector)[0] ?? known?.[1];
    }
  } else if (extract.from === "metadata") {
    label = "Meta tags";
    where = "the page’s <head>";
    about =
      "The title, description and image the site gives to search engines and link previews. Nearly every page has them, but they say little about its content.";
  } else if (type === "html") {
    label = "HTML";
    where = list(extract.css)[0];
    about = "Elements in the page’s HTML, found with CSS selectors.";
  } else if (RESPONSES[type]) {
    [label, about] = RESPONSES[type];
    if (type === "rsc" && inspected === "page") where = "scripts in the page";
  }

  const request = source.request as { method?: string } | undefined;
  const facts: Origin["facts"] = [["Request", `${request?.method ?? "GET"} ${String(source.url)}`]];
  if (follow) facts.push(["Then", `GET ${String(follow.url)}`]);
  if (where) facts.push(["Found in", where]);
  if (typeof source.match === "string") facts.push(["Only where", source.match]);
  if (typeof extract.path === "string" && extract.path !== "") facts.push(["Path", extract.path]);
  if (source.pagination) facts.push(["Pages", "Follows the link to the next page"]);
  facts.push([
    "Needs a browser",
    inspected === "captured"
      ? "Not known yet: this was captured in one. Replay the request without a browser to find out"
      : "No, it is in what the server sends",
  ]);
  return { label, about, facts };
}
