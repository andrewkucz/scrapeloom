#!/usr/bin/env node
/**
 * Verifies @scrapeloom/client as a consumer would see it: packs it, checks the tarball,
 * installs it into a fresh project, calls a stubbed server through it (including
 * `connectionFetch` with a binary body), and type-checks a consumer under nodenext and
 * bundler resolution.
 *
 * Usage: vp run verify:package   (build first)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "scrapeloom-client-verify-"));
const sh = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
};

try {
  sh("pnpm", ["pack", "--pack-destination", work], packageDir);
  const tarball = sh("ls", [work])
    .trim()
    .split("\n")
    .find((file) => file.startsWith("scrapeloom-client-"));
  if (!tarball) throw new Error("pnpm pack produced no tarball");
  console.log(`✓ packed ${tarball}`);

  const files = sh("tar", ["-tzf", tarball], work).trim().split("\n").sort();
  const unexpected = files.filter(
    (file) => !/^package\/(dist\/index\.(mjs|d\.mts)|package\.json|README\.md|LICENSE)$/.test(file),
  );
  if (unexpected.length > 0) fail(`unexpected files in tarball: ${unexpected.join(", ")}`);
  sh("tar", ["-xzf", tarball], work);
  const manifest = JSON.parse(readFileSync(join(work, "package", "package.json"), "utf8"));
  const deps = { ...manifest.dependencies, ...manifest.peerDependencies };
  if (Object.keys(deps).length > 0)
    fail(`expected no dependencies, found ${Object.keys(deps).join(", ")}`);
  console.log(`✓ manifest and ${files.length} files, no dependencies`);

  const app = join(work, "app");
  sh("mkdir", ["-p", app]);
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({
      name: "consumer",
      private: true,
      type: "module",
      dependencies: {
        "@scrapeloom/client": `file:../${tarball}`,
        typescript: "^5.9.0",
        "@types/node": "^22.0.0",
      },
    }),
  );
  sh("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], app);
  console.log("✓ installed");

  writeFileSync(
    join(app, "consumer.mjs"),
    `import { connectionFetch, createWeaverClient, WeaverError } from "@scrapeloom/client";
const seen = [];
const fetch = async (url, init) => {
  seen.push({ url, auth: new Headers(init.headers).get("authorization"), body: init.body });
  if (url.endsWith("/me")) return Response.json({ user: { id: "u1", name: "A", email: "a@x" }, token: null });
  if (url.endsWith("/fetch")) return Response.json({ status: 200, statusText: "OK", url: "https://shop.example/x", headers: { "content-type": "image/png" }, body: "AAEC", bodyEncoding: "base64" });
  return Response.json({ error: { code: "NOT_FOUND", message: "Site not found" } }, { status: 404 });
};
const weaver = createWeaverClient({ url: "https://weaver.example/", token: "swk_test", fetch });
const me = await weaver.me();
if (me.user.id !== "u1" || seen[0].url !== "https://weaver.example/api/v1/me" || seen[0].auth !== "Bearer swk_test") throw new Error("me: " + JSON.stringify(seen[0]));
const res = await connectionFetch(weaver, "c1")("https://shop.example/x");
const bytes = new Uint8Array(await res.arrayBuffer());
if (res.status !== 200 || bytes.join() !== "0,1,2") throw new Error("connectionFetch: " + bytes.join());
try { await weaver.sites.get("nope"); throw new Error("no error"); } catch (e) { if (!(e instanceof WeaverError) || e.code !== "NOT_FOUND" || e.status !== 404) throw e; }
console.log("ok", me.user.id, res.status, bytes.length);
`,
  );
  console.log(`✓ runtime: ${sh("node", ["consumer.mjs"], app).trim()}`);

  writeFileSync(
    join(app, "consumer.ts"),
    `import { type Connection, connectionFetch, createWeaverClient, type WeaverErrorCode } from "@scrapeloom/client";
export async function main() {
  const weaver = createWeaverClient({ url: "https://weaver.example", token: "swk_x" });
  const logins: Connection[] = await weaver.connections.list({ kind: "site" });
  const result = await weaver.capabilities.run("shop", "orders.list", { connection: logins[0]!.id, input: {} });
  const code: WeaverErrorCode = "SIGN_IN_REQUIRED";
  const fetch: (url: string, init?: RequestInit) => Promise<Response> = connectionFetch(weaver, "c1");
  // @ts-expect-error not a connection kind
  await weaver.connections.list({ kind: "nope" });
  return { result, code, fetch };
}
`,
  );
  const tsc = join(app, "node_modules", "typescript", "bin", "tsc");
  for (const resolution of [
    ["--module", "nodenext", "--moduleResolution", "nodenext"],
    ["--module", "esnext", "--moduleResolution", "bundler"],
  ]) {
    sh(
      "node",
      [
        tsc,
        "--noEmit",
        "--strict",
        "--target",
        "es2022",
        "--lib",
        "es2022,dom",
        "--types",
        "node",
        ...resolution,
        "consumer.ts",
      ],
      app,
    );
    console.log(`✓ types (${resolution[3]})`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (process.exitCode) console.error("Package verification failed");
else console.log("Package verification passed");
