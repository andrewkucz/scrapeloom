/**
 * The document a page-level command reads: a URL (fetched), a file, or `-`
 * (standard input).
 */
import { type Options, text, UsageError, type Values } from "./args.ts";
import type { Io } from "./io.ts";
import type { Network } from "./request.ts";

export const DOCUMENT_OPTIONS: Options = {
  "base-url": {
    type: "string",
    value: "url",
    help: "The document's URL, for resolving links, when reading a file or stdin.",
  },
  "content-type": {
    type: "string",
    value: "type",
    help: "The content type of a file or stdin (default: detected).",
  },
};

export interface LoadedDocument {
  /** The URL it was fetched from (final URL), or --base-url. */
  url: string | undefined;
  status: number;
  headers: Headers;
  contentType: string | undefined;
  body: string;
  /** True when it was read from a file or stdin. */
  local: boolean;
}

export const isUrl = (value: string) => /^https?:\/\//i.test(value);

export async function loadDocument(
  io: Io,
  target: string,
  values: Values,
  net: Network,
): Promise<LoadedDocument> {
  const baseUrl = text(values, "base-url");
  const contentType = text(values, "content-type");
  if (isUrl(target)) {
    if (baseUrl !== undefined || contentType !== undefined) {
      throw new UsageError("--base-url and --content-type apply to files and stdin, not URLs");
    }
    const response = await net.fetch(target, {
      ...net.fetchOptions,
      headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8", ...net.headers },
    });
    return {
      url: response.url || target,
      status: response.status,
      headers: response.headers,
      contentType: response.headers.get("content-type") ?? undefined,
      body: await response.text(),
      local: false,
    };
  }
  const body = target === "-" ? await io.readStdin() : await io.readFile(target);
  return {
    url: baseUrl,
    status: 200,
    headers: new Headers(contentType ? { "content-type": contentType } : {}),
    contentType,
    body,
    local: true,
  };
}
