import { randomBytes } from "node:crypto";

/** Ids for rows, jobs and share links: 16 URL-safe characters (96 bits). */
export function newId(): string {
  return randomBytes(12).toString("base64url");
}
