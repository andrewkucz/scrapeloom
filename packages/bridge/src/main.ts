/**
 * The `scrapeloom-bridge` command: pairs this computer with a Scrape Weaver server, then runs a
 * browser here that the server drives.
 */
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { chromiumInstalled, installChromium } from "./browser-install.ts";
import { BRIDGE_VERSION, RUN, runClient } from "./client.ts";
import {
  checkServer,
  checkToken,
  configFile,
  forgetConfig,
  loadConfig,
  saveConfig,
} from "./config.ts";
import { BrowserController } from "./controller.ts";
import { consoleLogger as log } from "./log.ts";

const TOKEN_QUESTION = "Bridge token (from Scrape Weaver, Settings › Bridge): ";
const SERVER_QUESTION = "Scrape Weaver URL: ";

export function help(file = configFile()): string {
  return `scrapeloom-bridge ${BRIDGE_VERSION}: a browser on this computer for Scrape Weaver

Usage: ${RUN} [command] [options]

Commands:
  start (default)                          Connect and wait for work. The first time, it asks
                                           for the token and downloads Chromium
  pair --server <url> [--token <swb_…>]    Save the server and a bridge token (asks for the token)
  install-browser                          Download Chromium now
  forget                                   Delete the saved server and token

Options for start:
  --server <url>       Scrape Weaver URL (default: saved, or SCRAPELOOM_BRIDGE_SERVER)
  --token <token>      Bridge token (default: saved, or SCRAPELOOM_BRIDGE_TOKEN)
  --headless           Run the browser without windows (sign-ins that need you will wait)
  --allow-private      Let the server open localhost and LAN addresses (development)
  --channel <name>     Use an installed browser instead of downloading Chromium: chrome, msedge
  -v, --version        Print the version

Create a bridge token in Scrape Weaver under Settings › Bridge. The server and token are kept
in ${file} (SCRAPELOOM_BRIDGE_HOME changes the folder).`;
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** Runs the command line and returns the exit code: 0 done, 1 failed, 2 a usage error. */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        server: { type: "string" },
        token: { type: "string" },
        headless: { type: "boolean", default: false },
        "allow-private": { type: "boolean", default: false },
        channel: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : String(e)}\n\n${help(configFile(env))}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const file = configFile(env);
  const command = positionals[0] ?? "start";
  if (values.version) {
    console.log(BRIDGE_VERSION);
    return 0;
  }
  if (values.help || command === "help") {
    console.log(help(file));
    return 0;
  }

  if (command === "install-browser") {
    await installChromium();
    return 0;
  }

  if (command === "forget") {
    await forgetConfig(file);
    log.info(`Deleted ${file}`);
    return 0;
  }

  const saved = await loadConfig(file);

  if (command === "pair") {
    const server = checkServer(
      values.server ?? env.SCRAPELOOM_BRIDGE_SERVER ?? saved.server ?? (await ask(SERVER_QUESTION)),
    );
    const token = checkToken(values.token ?? (await ask(TOKEN_QUESTION)));
    await saveConfig(file, { server, token });
    log.info(`Saved to ${file}. Start the bridge with: ${RUN}`);
    return 0;
  }

  if (command !== "start") {
    console.error(`Unknown command "${command}"\n\n${help(file)}`);
    return 2;
  }

  // In a terminal, a first run asks for what's missing and saves it, so one command sets it up.
  const interactive = process.stdin.isTTY === true;
  const serverValue =
    values.server ??
    env.SCRAPELOOM_BRIDGE_SERVER ??
    saved.server ??
    (interactive ? await ask(SERVER_QUESTION) : undefined);
  if (!serverValue) {
    console.error(`No Scrape Weaver URL yet. Run: ${RUN} --server <url>\n`);
    console.error(help(file));
    return 2;
  }
  const server = checkServer(serverValue);
  // A saved token belongs to the saved server; another server needs its own.
  let tokenValue =
    values.token ??
    env.SCRAPELOOM_BRIDGE_TOKEN ??
    (saved.server === server ? saved.token : undefined);
  if (!tokenValue && interactive) {
    tokenValue = checkToken(await ask(TOKEN_QUESTION));
    await saveConfig(file, { server, token: tokenValue });
    log.info(`Saved to ${file}. Next time, just run: ${RUN}`);
  }
  if (!tokenValue) {
    console.error(
      `No bridge token for ${server}. Create one in Scrape Weaver under Settings › Bridge, then run: ${RUN} pair --server ${server}`,
    );
    return 2;
  }
  const token = checkToken(tokenValue);

  if (!values.channel && !(await chromiumInstalled())) {
    log.info("Downloading Chromium for the bridge (once per Playwright version)…");
    await installChromium();
  }
  const controller = new BrowserController({
    headless: values.headless,
    allowPrivate: values["allow-private"],
    channel: values.channel,
  });

  log.info(`scrapeloom-bridge ${BRIDGE_VERSION} → ${server}`);
  log.info(
    "Scrape Weaver can open your sites in this browser, within their domains only. It never sees what you type. Ctrl+C stops.",
  );
  if (values["allow-private"]) {
    log.warn("--allow-private: the server may open localhost and LAN pages");
  }

  const client = runClient({ server, token, controller, log, headless: values.headless });
  let stopping = false;
  const stop = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    log.info("Stopping…");
    client.stop();
    await controller.shutdown();
    await client.done;
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  const exit = await client.done;
  await controller.shutdown();
  return exit === "stopped" ? 0 : 1;
}
