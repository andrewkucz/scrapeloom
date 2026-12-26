import { describe, expect, test } from "vite-plus/test";
import { intentTerms, relevance } from "../src/lib/intent.ts";

describe("intent ranking", () => {
  test("drops filler words and stems the rest", () => {
    expect(intentTerms("I want to scrape the latest posts").map((t) => t.word)).toEqual(["post"]);
    expect(intentTerms("Product prices and images").map((t) => t.word)).toEqual([
      "product",
      "price",
      "image",
    ]);
  });

  test("prefers suggestions whose output fields match", () => {
    const terms = intentTerms("latest posts");
    const posts = relevance(terms, {
      title: "Repeated list (24 items)",
      example: [{ title: "Hello", url: "/a" }],
      extra: "BlogPosting",
    });
    const meta = relevance(terms, { title: "Page metadata", example: { title: "x", lang: "en" } });
    expect(posts.score).toBeGreaterThan(meta.score);
    expect(meta.score).toBe(0);
  });

  test("matches synonyms and camelCase field names", () => {
    const terms = intentTerms("stories");
    const hit = relevance(terms, { title: "Feed items", example: [{ storyTitle: "x" }] });
    expect(hit.matched).toEqual(["story"]);
    const synonym = relevance(intentTerms("articles"), { title: "Posts", example: [] });
    expect(synonym.score).toBeGreaterThan(0);
  });
});
