/**
 * `/api/bridge`: the signed-in user's bridge. Its tokens are under `/api/tokens?kind=bridge`.
 */
import {
  BRIDGE_PATH,
  BRIDGE_PROTOCOL,
  type CommandOf,
  type CommandOp,
  detectChallenge,
  detectLoginForm,
  findLoginEntry,
  outlineSnapshot,
} from "@scrapeloom/sites";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, internalError, jsonBody } from "../api-error.ts";
import type { AppEnv } from "../context.ts";
import type { BridgeStatus, BridgeTry } from "../types.ts";
import { appOrigin } from "../urls.ts";
import { type BridgeConnection, bridgeErrorText, bridges } from "./registry.ts";

/** The WebSocket URL bridges connect to. */
export function bridgeConnectUrl(requestUrl?: string): string {
  return `${appOrigin(requestUrl).replace(/^http/, "ws")}${BRIDGE_PATH}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens a page in the bridge's browser, inspects it and closes it: proves the bridge works. */
export async function tryBridge(bridge: BridgeConnection, url: string): Promise<BridgeTry> {
  const session = `try-${Date.now().toString(36)}`;
  const host = new URL(url).hostname;
  const run = <O extends CommandOp>(cmd: CommandOf<O>) =>
    bridge.command(cmd).catch((error: unknown) => {
      throw new ApiError(
        502,
        "UPSTREAM_FAILED",
        `The bridge couldn't ${cmd.op}: ${bridgeErrorText(error)}`,
      );
    });
  await run({ op: "open", session, domains: [host] });
  try {
    const nav = await run({ op: "navigate", session, url });
    await sleep(800);
    const snap = await run({ op: "snapshot", session });
    const shot = await run({ op: "screenshot", session });
    const net = await run({ op: "network", session });
    return {
      url: nav.url,
      title: nav.title,
      status: nav.status,
      screenshot: shot.image,
      outline: outlineSnapshot(snap),
      loginEntry: findLoginEntry(snap)?.text ?? null,
      loginForm: detectLoginForm(snap)?.kind ?? null,
      challenge: detectChallenge(snap)?.detail ?? null,
      requests: net.entries.length,
    };
  } finally {
    await bridge.command({ op: "close", session }).catch(() => {});
  }
}

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "Use an http or https URL");

export const bridgeRoutes = new Hono<AppEnv>()
  .onError((error, c) => internalError(c, error))
  .get("/", (c) => {
    const status: BridgeStatus = {
      ...bridges.status(c.get("user").id),
      protocol: BRIDGE_PROTOCOL,
      connectUrl: bridgeConnectUrl(c.req.url),
    };
    return c.json({ ok: true as const, ...status });
  })
  .post("/try", jsonBody(z.object({ url: httpUrl })), async (c) => {
    const bridge = bridges.require(c.get("user").id);
    const result = await tryBridge(bridge, c.req.valid("json").url);
    return c.json({ ok: true as const, ...result });
  });
