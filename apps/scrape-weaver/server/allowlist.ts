import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Who may create an account or sign in. Entries are separated by commas,
 * whitespace or newlines; `#` starts a comment.
 *
 * - `ada@example.com`: that address (case-insensitive)
 * - `@example.com` or `*@example.com`: every address at that domain
 * - `*`: anyone (an explicit opt-in to open sign-up)
 *
 * An empty list lets nobody in.
 */
export interface Allowlist {
  allows(email: string): boolean;
  /** How many entries the list has; 0 means nobody can sign in. */
  readonly size: number;
}

export function parseAllowlist(text: string): Allowlist {
  const emails = new Set<string>();
  const domains = new Set<string>();
  let anyone = false;
  let size = 0;

  for (const line of text.split(/\r?\n/)) {
    for (const raw of line.replace(/#.*$/, "").split(/[\s,]+/)) {
      const entry = raw.trim().toLowerCase();
      if (!entry) continue;
      size++;
      if (entry === "*") anyone = true;
      else if (entry.startsWith("*@")) domains.add(entry.slice(2));
      else if (entry.startsWith("@")) domains.add(entry.slice(1));
      else emails.add(entry);
    }
  }

  return {
    size,
    allows(email) {
      const normalized = email.trim().toLowerCase();
      const at = normalized.lastIndexOf("@");
      if (at <= 0 || at === normalized.length - 1) return false;
      return anyone || emails.has(normalized) || domains.has(normalized.slice(at + 1));
    },
  };
}

/** The environment variables the access list is read from. */
export const ALLOWLIST_ENV = "SCRAPE_WEAVER_ALLOWED_EMAILS";
export const ALLOWLIST_FILE_ENV = "SCRAPE_WEAVER_ALLOWED_EMAILS_FILE";

let cached: { key: string; list: Allowlist } | undefined;

/**
 * The access list from `SCRAPE_WEAVER_ALLOWED_EMAILS` plus the file named by
 * `SCRAPE_WEAVER_ALLOWED_EMAILS_FILE`. The file is read again whenever it
 * changes, so edits (including removals) apply without a restart.
 */
export function currentAllowlist(env: NodeJS.ProcessEnv = process.env): Allowlist {
  const inline = env[ALLOWLIST_ENV] ?? "";
  const file = env[ALLOWLIST_FILE_ENV]?.trim();
  let fileText = "";
  let key = inline;

  if (file) {
    const path = resolve(file);
    try {
      key += `\0${path}\0${statSync(path).mtimeMs}`;
      if (cached?.key === key) return cached.list;
      fileText = readFileSync(path, "utf8");
    } catch (error) {
      // A missing file is an empty list, not a crash: fail closed.
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[scrape-weaver] Could not read ${ALLOWLIST_FILE_ENV}: ${reason}`);
      key += "\0missing";
    }
  }

  if (cached?.key === key) return cached.list;
  const list = parseAllowlist(`${inline}\n${fileText}`);
  if (list.size === 0) {
    console.warn(
      `[scrape-weaver] The access list is empty, so nobody can sign up or sign in. Set ${ALLOWLIST_ENV} or ${ALLOWLIST_FILE_ENV}.`,
    );
  }
  cached = { key, list };
  return list;
}

export function isEmailAllowed(email: string): boolean {
  return currentAllowlist().allows(email);
}
