import { expect, test } from "vite-plus/test";
import { run } from "../src/index.ts";
import { fixtureFetch, html } from "./helpers.ts";

const paragraphs = Array.from(
  { length: 8 },
  (_, i) =>
    `<p>Paragraph ${i + 1} of the article body, long enough to look like real prose for the readability scoring algorithm, with commas, clauses, and <a href="/ref/${i}">a relative link</a>.</p>`,
).join("\n");

const page = `<!doctype html><html lang="en"><head><title>How Widgets Work | Widget Blog</title>
<meta name="author" content="Ann Writer"></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article><h1>How Widgets Work</h1><p class="byline">By Ann Writer</p>${paragraphs}</article>
<footer>© Widget Blog</footer></body></html>`;

test("from: article uses the optional Readability + linkedom peers", async () => {
  const { fetch } = fixtureFetch({ "https://blog.test/posts/widgets": html(page) });
  const result = await run(
    {
      name: "article",
      source: { type: "html", url: "https://blog.test/posts/widgets" },
      extract: {
        from: "article",
        fields: {
          title: { jsonata: "title" },
          byline: { jsonata: "byline" },
          text: { jsonata: "textContent", transform: "collapseWhitespace" },
          links: { jsonata: "content", extract: { css: "a", attr: "href", all: true } },
        },
      },
      example: {},
    },
    { fetch },
  );
  const article = result as { title: string; text: string; links: string[] };
  expect(article.title).toContain("How Widgets Work");
  expect(article.text).toContain("Paragraph 1 of the article body");
  expect(article.text).not.toContain("© Widget Blog");
  expect(article.links[0]).toBe("https://blog.test/ref/0");
});
