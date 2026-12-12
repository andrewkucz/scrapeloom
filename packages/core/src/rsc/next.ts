/**
 * Extraction of inline Next.js App Router Flight data from HTML:
 * `<script>self.__next_f.push([1, "…"])</script>` calls.
 *
 * Adapted from scrape-ts (MIT, Andrew Kuczynski). Push call arguments are
 * located with a quote-aware scanner and parsed as JSON (never evaluated).
 * Row types: `0` bootstrap, `1` Flight text, `2` form state, `3` base64
 * binary Flight data (Next.js ≥14). Types 1 and 3 are concatenated in order.
 */
import type { CheerioAPI } from "cheerio/slim";

const NEXT_FLIGHT_PUSH = "self.__next_f.push";

export interface NextFlightExtraction {
  /** Concatenated Flight bytes, or `undefined` when no payload rows exist. */
  payload?: Uint8Array;
  /** Whether any push call was seen at all. */
  found: boolean;
  /** Push calls that could not be parsed. */
  diagnostics: string[];
}

export function extractNextFlight($: CheerioAPI): NextFlightExtraction {
  const parts: Uint8Array[] = [];
  const diagnostics: string[] = [];
  let found = false;
  const encoder = new TextEncoder();

  $("script").each((scriptIndex, element) => {
    const type = $(element).attr("type");
    if (type && type !== "text/javascript" && type !== "module") return;
    const content = $(element).text();
    let searchFrom = 0;

    while (searchFrom < content.length) {
      const callOffset = content.indexOf(NEXT_FLIGHT_PUSH, searchFrom);
      if (callOffset === -1) break;
      found = true;

      const open = findOpeningParenthesis(content, callOffset + NEXT_FLIGHT_PUSH.length);
      if (open === -1) {
        diagnostics.push(`script ${scriptIndex}, offset ${callOffset}: no opening parenthesis`);
        searchFrom = callOffset + NEXT_FLIGHT_PUSH.length;
        continue;
      }

      const scan = scanCallArgument(content, open);
      if (!scan.ok) {
        diagnostics.push(`script ${scriptIndex}, offset ${callOffset}: ${scan.message}`);
        searchFrom = callOffset + NEXT_FLIGHT_PUSH.length;
        continue;
      }

      try {
        const argument: unknown = JSON.parse(scan.argument);
        if (!Array.isArray(argument)) {
          diagnostics.push(`script ${scriptIndex}, offset ${callOffset}: argument is not an array`);
        } else if (argument[0] === 1 && typeof argument[1] === "string") {
          parts.push(encoder.encode(argument[1]));
        } else if (argument[0] === 3 && typeof argument[1] === "string") {
          parts.push(decodeBase64(argument[1]));
        }
      } catch (error) {
        diagnostics.push(
          `script ${scriptIndex}, offset ${callOffset}: argument is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
        );
      }
      searchFrom = scan.close + 1;
    }
  });

  if (parts.length === 0) return { found, diagnostics };
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const payload = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    payload.set(part, offset);
    offset += part.byteLength;
  }
  return { payload, found, diagnostics };
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function findOpeningParenthesis(source: string, start: number): number {
  for (let index = start; index < source.length; index++) {
    const character = source[index]!;
    if (/\s/.test(character)) continue;
    return character === "(" ? index : -1;
  }
  return -1;
}

function scanCallArgument(
  source: string,
  open: number,
): { ok: true; argument: string; close: number } | { ok: false; message: string } {
  let depth = 1;
  let quote: string | undefined;
  let escaped = false;

  for (let index = open + 1; index < source.length; index++) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
    } else if (character === "(") {
      depth++;
    } else if (character === ")" && --depth === 0) {
      return { ok: true, argument: source.slice(open + 1, index), close: index };
    }
  }
  return { ok: false, message: "no closing parenthesis" };
}
