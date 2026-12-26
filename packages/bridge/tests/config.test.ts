import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  BRIDGE_VERSION,
  checkServer,
  checkToken,
  configFile,
  forgetConfig,
  loadConfig,
  main,
  saveConfig,
} from "../src/index.ts";

const home = mkdtempSync(path.join(tmpdir(), "scrapeloom-bridge-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

describe("config", () => {
  it("accepts https servers, and http only for this computer", () => {
    expect(checkServer("https://weaver.example.com/app?x=1")).toBe("https://weaver.example.com");
    expect(checkServer(" http://localhost:5173 ")).toBe("http://localhost:5173");
    expect(checkServer("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    expect(() => checkServer("http://weaver.example.com")).toThrow(/https/);
    expect(() => checkServer("weaver.example.com")).toThrow(/Not a URL/);
  });

  it("accepts only bridge tokens", () => {
    expect(checkToken(" swb_abc \n")).toBe("swb_abc");
    expect(() => checkToken("swk_api-token")).toThrow(/swb_/);
    expect(() => checkToken("swb_")).toThrow(/swb_/);
  });

  it("keeps the server and token in a file only this user can read", async () => {
    const file = configFile({ SCRAPELOOM_BRIDGE_HOME: path.join(home, "nested") });
    expect(file).toBe(path.join(home, "nested", "config.json"));
    expect(await loadConfig(file)).toEqual({});
    await saveConfig(file, { server: "https://weaver.example.com", token: "swb_abc" });
    expect(await loadConfig(file)).toEqual({
      server: "https://weaver.example.com",
      token: "swb_abc",
    });
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
    await forgetConfig(file);
    expect(await loadConfig(file)).toEqual({});
  });
});

describe("command line", () => {
  const env = { SCRAPELOOM_BRIDGE_HOME: path.join(home, "cli") };

  function capture() {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m: unknown) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m: unknown) => void out.push(String(m)));
    return out;
  }

  it("prints the version and help", async () => {
    const out = capture();
    expect(await main(["--version"], env)).toBe(0);
    expect(await main(["--help"], env)).toBe(0);
    expect(out[0]).toBe(BRIDGE_VERSION);
    expect(out[1]).toContain("Usage: npx @scrapeloom/bridge@latest");
    expect(out[1]).toContain(path.join(home, "cli", "config.json"));
  });

  it("pairs with a server and forgets it", async () => {
    capture();
    const file = configFile(env);
    expect(
      await main(["pair", "--server", "https://weaver.example.com/", "--token", "swb_x"], env),
    ).toBe(0);
    expect(await loadConfig(file)).toEqual({
      server: "https://weaver.example.com",
      token: "swb_x",
    });
    expect(await main(["forget"], env)).toBe(0);
    expect(await loadConfig(file)).toEqual({});
  });

  it("refuses unknown commands and options", async () => {
    const out = capture();
    expect(await main(["serve"], env)).toBe(2);
    expect(await main(["--hub", "https://x.example"], env)).toBe(2);
    expect(out.join("\n")).toMatch(/Unknown command "serve"/);
  });

  it("needs a token for the server before it starts", async () => {
    const out = capture();
    const code = await main(["--server", "https://weaver.example.com"], {
      ...env,
      SCRAPELOOM_BRIDGE_TOKEN: "",
    });
    expect(code).toBe(2);
    expect(out.join("\n")).toMatch(/No bridge token for https:\/\/weaver.example.com/);
  });
});
