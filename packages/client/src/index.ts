/**
 * `@scrapeloom/client`: a typed client for the Scrape Weaver API (`/api/v1`). No dependencies;
 * runs anywhere `fetch` does.
 */
export {
  API_TOKEN_PREFIX,
  WeaverError,
  connectionFetch,
  createWeaverClient,
  isTextContentType,
} from "./client.ts";
export type { FetchLike, WeaverClient, WeaverClientOptions } from "./client.ts";
export type * from "./types.ts";
