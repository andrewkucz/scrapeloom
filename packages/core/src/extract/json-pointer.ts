/**
 * RFC 6901 JSON Pointer evaluation. Returns `undefined` for unresolvable
 * pointers. Accepts the URI fragment form (`#/a/b`) as well.
 */
export function getByPointer(value: unknown, pointer: string): unknown {
  const tokens = parsePointer(pointer);
  let current = value;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      if (token === "-" || !/^(?:0|[1-9]\d*)$/.test(token)) return undefined;
      current = current[Number(token)];
    } else if (current && typeof current === "object") {
      if (!Object.hasOwn(current, token)) return undefined;
      current = (current as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Splits a JSON Pointer into unescaped reference tokens. Throws on malformed pointers. */
export function parsePointer(pointer: string): string[] {
  let text = pointer;
  if (text.startsWith("#")) text = decodeURIComponent(text.slice(1));
  if (text === "") return [];
  if (!text.startsWith("/")) throw new SyntaxError(`JSON Pointer must start with "/": ${pointer}`);
  return text
    .slice(1)
    .split("/")
    .map((token) => {
      if (/~(?![01])/.test(token))
        throw new SyntaxError(`Invalid escape in JSON Pointer: ${pointer}`);
      return token.replaceAll("~1", "/").replaceAll("~0", "~");
    });
}
