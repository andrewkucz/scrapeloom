import { parseJsLiteral } from "./js-literal.ts";

/**
 * Tolerant JSON parsing for data embedded in pages.
 *
 * Tries, in order:
 * 1. `JSON.parse`.
 * 2. Escaping raw control characters inside string literals (hand-written
 *    JSON-LD often contains literal newlines) — from scrape-ts.
 * 3. Stripping HTML comment / CDATA wrappers and decoding HTML-escaped quotes.
 * 4. Relaxed JavaScript literal syntax (comments, trailing commas, single
 *    quotes, unquoted keys) via the safe literal converter.
 *
 * Throws the original `JSON.parse` error when every strategy fails.
 */
export function parseJsonValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    const cleaned = stripWrappers(text);
    for (const candidate of [text, cleaned, decodeHtmlQuotes(cleaned)]) {
      try {
        return JSON.parse(escapeControlCharactersInStrings(candidate));
      } catch {
        // try the next strategy
      }
    }
    try {
      const value = parseJsLiteral(cleaned);
      if (value !== undefined) return value;
    } catch {
      // fall through
    }
    throw cause;
  }
}

function stripWrappers(text: string): string {
  return text
    .trim()
    .replace(/^\s*(?:\/\/\s*)?<!--/, "")
    .replace(/(?:\/\/\s*)?-->\s*$/, "")
    .replace(/^\s*(?:\/\*\s*)?(?:\/\/\s*)?<!\[CDATA\[(?:\s*\*\/)?/, "")
    .replace(/(?:\/\*\s*)?(?:\/\/\s*)?\]\]>(?:\s*\*\/)?\s*$/, "")
    .trim();
}

function decodeHtmlQuotes(text: string): string {
  if (!text.includes("&")) return text;
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&#34;", '"')
    .replaceAll("&#x22;", '"')
    .replaceAll("&q;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function escapeControlCharactersInStrings(json: string): string {
  let result = "";
  let insideString = false;
  let escaped = false;

  for (const character of json) {
    if (!insideString) {
      result += character;
      if (character === '"') insideString = true;
      continue;
    }
    if (escaped) {
      result += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      result += character;
      escaped = true;
      continue;
    }
    if (character === '"') {
      result += character;
      insideString = false;
      continue;
    }
    const codePoint = character.codePointAt(0);
    result +=
      codePoint !== undefined && codePoint <= 0x1f
        ? `\\u${codePoint.toString(16).padStart(4, "0")}`
        : character;
  }
  return result;
}
