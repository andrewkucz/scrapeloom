/**
 * Where the bridge keeps the Scrape Weaver URL and its token: `~/.scrapeloom-bridge/config.json`
 * (mode 600), or `$SCRAPELOOM_BRIDGE_HOME/config.json`.
 */
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { BRIDGE_TOKEN_PREFIX } from "@scrapeloom/sites";

export type Config = { server: string; token: string };

/** The config file for an environment (`SCRAPELOOM_BRIDGE_HOME` overrides the directory). */
export function configFile(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.SCRAPELOOM_BRIDGE_HOME || path.join(homedir(), ".scrapeloom-bridge");
  return path.join(dir, "config.json");
}

/** The saved config, or `{}` when there's none (or it can't be read). */
export async function loadConfig(file: string): Promise<Partial<Config>> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as Partial<Config>;
    return {
      server: typeof value.server === "string" ? value.server : undefined,
      token: typeof value.token === "string" ? value.token : undefined,
    };
  } catch {
    return {};
  }
}

/** Saves the config, readable only by this user (the directory 700, the file 600). */
export async function saveConfig(file: string, config: Config): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}

export async function forgetConfig(file: string): Promise<void> {
  await rm(file, { force: true });
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Checks a Scrape Weaver URL and returns its origin. It must use https; http is allowed only
 * for this computer (development), since the token and the sessions travel over it.
 */
export function checkServer(server: string): string {
  let u: URL;
  try {
    u = new URL(server.trim());
  } catch {
    throw new Error(`Not a URL: ${server}`);
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname))) {
    throw new Error("The Scrape Weaver URL must use https (http only for localhost)");
  }
  return u.origin;
}

/** Checks a bridge token's form (`swb_…`) and returns it trimmed. */
export function checkToken(token: string): string {
  const t = token.trim();
  if (!t.startsWith(BRIDGE_TOKEN_PREFIX) || t.length <= BRIDGE_TOKEN_PREFIX.length) {
    throw new Error(`That isn't a bridge token (they start with ${BRIDGE_TOKEN_PREFIX})`);
  }
  return t;
}
