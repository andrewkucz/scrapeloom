/**
 * `@scrapeloom/bridge`: a browser on someone's own computer that a server such as Scrape Weaver
 * drives over the bridge protocol (`commandSchema` in `@scrapeloom/sites`). Most people run the
 * `scrapeloom-bridge` command; these exports let a server test against a real bridge in memory:
 * `BrowserController` runs commands in a local Chromium, and `answerCommand` validates and
 * answers one command the way the WebSocket client does.
 *
 * @packageDocumentation
 */
export {
  answerCommand,
  BRIDGE_VERSION,
  type ClientExit,
  type ClientOptions,
  describeCommand,
  runClient,
  socketUrl,
} from "./client.ts";
export {
  checkServer,
  checkToken,
  type Config,
  configFile,
  forgetConfig,
  loadConfig,
  saveConfig,
} from "./config.ts";
export { BrowserController, type ControllerOptions } from "./controller.ts";
export { chromiumInstalled, installChromium } from "./browser-install.ts";
export { consoleLogger, type Logger, silentLogger } from "./log.ts";
export { help, main } from "./main.ts";
