#!/usr/bin/env node
/**
 * scrapeloom-bridge: runs a browser on this computer for Scrape Weaver. Published to npm, so it
 * runs without a checkout (`npx`, `pnpm dlx` or `vpx`):
 *
 *   npx @scrapeloom/bridge@latest --server https://weaver.example.com   (first time: asks for the token)
 *   npx @scrapeloom/bridge@latest                                       (connects and waits for work)
 *   npx @scrapeloom/bridge@latest forget                                (deletes the saved server and token)
 *
 * In the repo, `vpx packages/bridge/src/cli.ts` runs it from source.
 */
import { consoleLogger as log } from "./log.ts";
import { main } from "./main.ts";

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  log.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
