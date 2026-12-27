/**
 * Headers for the web app's pages (everything outside `/api`): no page may be framed by
 * another site, so a pairing's Allow button (`/connect/:id`) can't be clickjacked.
 */
export const PAGE_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
};

/** Whether a path is one of the web app's pages (not the API). */
export function isPagePath(path: string): boolean {
  return path !== "/api" && !path.startsWith("/api/");
}
