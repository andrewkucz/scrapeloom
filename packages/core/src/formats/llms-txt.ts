/**
 * llms.txt (https://llmstxt.org) → `{ title, summary, details, sections }`,
 * for the `llmsTxt` transform.
 *
 * The format is Markdown with a fixed outline: an H1 with the project name, an
 * optional blockquote summary, optional free-form details (anything but
 * headings), then H2 sections holding "file lists": list items with a
 * Markdown link, optionally followed by `: notes`. A section named
 * "Optional" marks links that can be skipped when a shorter context is needed.
 */
import { resolveUrl } from "../extract/urls.ts";

export interface LlmsTxtLink {
  title: string;
  url: string;
  description: string | null;
}

export interface LlmsTxtSection {
  name: string;
  /** `true` for the spec's "Optional" section (secondary information). */
  optional: boolean;
  links: LlmsTxtLink[];
}

export interface LlmsTxt {
  title: string | null;
  summary: string | null;
  /** Markdown between the summary and the first H2, or `null`. */
  details: string | null;
  sections: LlmsTxtSection[];
}

const H1 = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const H2 = /^##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
/** `- [title](url "optional title"): notes`; `*` and `+` bullets and `-`/`–`/`—` separators are accepted too. */
const LINK_ITEM =
  /^[ \t]*[-*+][ \t]+\[((?:[^\][]|\[[^\]]*\])+)\]\([ \t]*<?([^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*)>?(?:[ \t]+(?:"[^"]*"|'[^']*'))?[ \t]*\)[ \t]*(?:[:\-–—][ \t]*(.*))?$/;

/**
 * Parses an llms.txt file. Relative link URLs are resolved against `baseUrl`.
 * Returns `undefined` when the text has neither an H1 title nor an H2 section.
 */
export function parseLlmsTxt(text: string, baseUrl?: string): LlmsTxt | undefined {
  const lines = text.replace(/^﻿/, "").split(/\r\n?|\n/);
  let title: string | null = null;
  let index = 0;
  let fence: string | undefined;

  // The H1 comes first (blank lines aside).
  while (index < lines.length && lines[index]!.trim() === "") index++;
  const heading = H1.exec(lines[index] ?? "");
  if (heading) {
    title = heading[1]!.trim();
    index++;
  }

  // An optional blockquote summary right after the title.
  while (index < lines.length && lines[index]!.trim() === "") index++;
  const quote: string[] = [];
  while (index < lines.length && /^[ \t]{0,3}>/.test(lines[index]!)) {
    quote.push(lines[index]!.replace(/^[ \t]{0,3}>[ \t]?/, ""));
    index++;
  }
  const summary = quote.join(" ").replace(/\s+/g, " ").trim() || null;

  // Details: everything up to the first H2 outside a code fence.
  const details: string[] = [];
  const sections: LlmsTxtSection[] = [];
  let section: LlmsTxtSection | undefined;
  for (; index < lines.length; index++) {
    const line = lines[index]!;
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (fence === undefined) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
    }
    const inFence = fence !== undefined || fenceMatch !== null;
    const h2 = inFence ? null : H2.exec(line);
    if (h2) {
      const name = h2[1]!.trim();
      section = { name, optional: name.toLowerCase() === "optional", links: [] };
      sections.push(section);
      continue;
    }
    if (!section) {
      details.push(line);
      continue;
    }
    if (inFence) continue;
    const item = LINK_ITEM.exec(line);
    if (!item) continue;
    const raw = item[2]!;
    section.links.push({
      title: item[1]!.trim(),
      url: resolveUrl(raw, baseUrl) ?? raw,
      description: item[3]?.trim() || null,
    });
  }

  if (title === null && sections.length === 0) return undefined;
  return {
    title,
    summary,
    details: details.join("\n").trim() || null,
    sections,
  };
}
