/**
 * Limits on what site responses and user-written patterns may cost: response bodies are read
 * with a byte cap (never buffered whole first), and the regular expressions definitions carry
 * (session check `pattern`, prelude `regex`) are restricted to a shape that can't backtrack
 * catastrophically, and run over bounded windows of text.
 */

/** A response body as text, read up to `maxBytes`. `truncated` when there was more. */
export async function readTextCapped(
  res: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean; bytes: number }> {
  if (!res.body) return { text: "", truncated: false, bytes: 0 };
  const declared = Number(res.headers.get("content-length"));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    if (Number.isFinite(declared) && declared > maxBytes) {
      await reader.cancel().catch(() => {});
      return { text: "", truncated: true, bytes: declared };
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = maxBytes - bytes;
      if (value.byteLength > room) {
        text += decoder.decode(value.subarray(0, room));
        bytes += value.byteLength;
        await reader.cancel().catch(() => {});
        return { text, truncated: true, bytes };
      }
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { text, truncated: false, bytes };
  } finally {
    reader.releaseLock();
  }
}

/** The most text one regular expression runs over at a time. */
export const REGEX_WINDOW = 256 * 1024;
/** Consecutive windows overlap by this much, so matches across a boundary are still found. */
const REGEX_OVERLAP = 16 * 1024;

/**
 * Runs `re` over `text` in windows of `REGEX_WINDOW` characters (overlapping), so a pattern's
 * cost is bounded per window. Matches longer than the overlap that straddle a boundary are
 * missed; definitions' patterns are short. The first match wins.
 */
export function execInWindows(re: RegExp, text: string): RegExpExecArray | null {
  const flags = re.flags.replace(/[gy]/g, "");
  const once = new RegExp(re.source, flags);
  if (text.length <= REGEX_WINDOW) return once.exec(text);
  for (let start = 0; start < text.length; start += REGEX_WINDOW - REGEX_OVERLAP) {
    const match = once.exec(text.slice(start, start + REGEX_WINDOW));
    if (match) return match;
    if (start + REGEX_WINDOW >= text.length) break;
  }
  return null;
}

/** The most unbounded quantifiers (`*`, `+`, `{n,}`) one pattern may have. */
const MAX_UNBOUNDED = 3;
/** Repeat counts above this count as unbounded. */
const MAX_BOUNDED_REPEAT = 10;

type Quantifier = { unbounded: boolean; max: number; length: number };

/** The quantifier at `i`, if there is one. */
function quantifierAt(p: string, i: number): Quantifier | null {
  const c = p[i];
  let q: Quantifier | null = null;
  if (c === "*" || c === "+") q = { unbounded: true, max: Infinity, length: 1 };
  else if (c === "?") q = { unbounded: false, max: 1, length: 1 };
  else if (c === "{") {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(p.slice(i));
    if (m) {
      const max = m[2] === undefined ? Number(m[1]) : m[3] ? Number(m[3]) : Infinity;
      q = { unbounded: max > MAX_BOUNDED_REPEAT, max, length: m[0].length };
    }
  }
  // A lazy `?` after a quantifier doesn't change what it can match.
  if (q && p[i + q.length] === "?") q.length += 1;
  return q;
}

/**
 * Why a regular expression could take very long to fail (catastrophic backtracking), or null
 * when its shape is safe enough. Refused: a repeated group that itself contains a repeat or an
 * alternation (`(a+)+`, `(a|ab)*`), backreferences, and more than three unbounded repeats.
 * Also refuses patterns that don't compile.
 */
export function regexProblem(pattern: string, flags = ""): string | null {
  try {
    new RegExp(pattern, flags);
  } catch {
    return "Not a valid regular expression";
  }
  // Per open group: whether it holds a quantifier or an alternation.
  const groups: { risky: boolean }[] = [{ risky: false }];
  let unbounded = 0;
  let i = 0;
  const top = () => groups[groups.length - 1]!;
  while (i < pattern.length) {
    const c = pattern[i]!;
    let atomRisky = false;
    if (c === "\\") {
      const next = pattern[i + 1] ?? "";
      if (/[1-9]/.test(next) || next === "k") return "Backreferences aren't allowed";
      if (/[pPux]/.test(next) && pattern[i + 2] === "{") {
        const close = pattern.indexOf("}", i + 2);
        i = close === -1 ? pattern.length : close + 1;
      } else {
        i += 2;
      }
    } else if (c === "[") {
      let j = i + 1;
      if (pattern[j] === "^") j++;
      if (pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") j += pattern[j] === "\\" ? 2 : 1;
      i = j + 1;
    } else if (c === "(") {
      groups.push({ risky: false });
      i++;
      // Skip the group's prefix: `?:`, `?=`, `?!`, `?<=`, `?<!`, `?<name>`.
      if (pattern[i] === "?") {
        const named = /^\?<(?![=!])[^>]*>/.exec(pattern.slice(i));
        i += named ? named[0].length : pattern[i + 1] === "<" ? 3 : 2;
      }
      continue;
    } else if (c === ")") {
      const group = groups.pop()!;
      atomRisky = group.risky;
      i++;
      const q = quantifierAt(pattern, i);
      if (q) {
        if (q.unbounded) unbounded++;
        if (atomRisky && (q.unbounded || q.max > 1)) {
          return "A repeated group can't contain another repeat or an alternation";
        }
        i += q.length;
        top().risky = true;
      } else if (atomRisky) {
        top().risky = true;
      }
      continue;
    } else if (c === "|") {
      top().risky = true;
      i++;
      continue;
    } else {
      i++;
    }
    const q = quantifierAt(pattern, i);
    if (q) {
      if (q.unbounded) unbounded++;
      top().risky = true;
      i += q.length;
    }
  }
  if (unbounded > MAX_UNBOUNDED) {
    return `At most ${MAX_UNBOUNDED} unbounded repeats (*, +, {n,}) are allowed`;
  }
  return null;
}
