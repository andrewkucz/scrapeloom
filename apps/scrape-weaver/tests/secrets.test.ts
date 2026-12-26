import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { hashToken, newToken, SecretBox, secrets } from "../server/secrets.ts";

describe("SecretBox", () => {
  const box = new SecretBox(randomBytes(32));

  it("seals and opens JSON values", () => {
    const sealed = box.seal({ password: "hunter2", n: 1 });
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed).not.toContain("hunter2");
    expect(box.open(sealed)).toEqual({ password: "hunter2", n: 1 });
  });

  it("uses a fresh IV every time", () => {
    expect(box.seal("same")).not.toBe(box.seal("same"));
  });

  it("refuses tampered values and other keys", () => {
    const sealed = box.seal("secret");
    const [v, iv, tag, data] = sealed.split(".");
    const flipped = Buffer.from(data!, "base64url");
    flipped[0]! ^= 1;
    expect(() => box.open([v, iv, tag, flipped.toString("base64url")].join("."))).toThrow();
    expect(new SecretBox(randomBytes(32)).tryOpen(sealed)).toBeNull();
    expect(box.tryOpen("not sealed")).toBeNull();
  });

  it("needs a 32-byte key", () => {
    expect(() => new SecretBox(randomBytes(16))).toThrow(/32 bytes/);
  });

  it("reads the key from the environment", () => {
    expect(secrets().open(secrets().seal("x"))).toBe("x");
  });
});

describe("tokens", () => {
  it("makes prefixed random tokens and hashes them", () => {
    const a = newToken("swk_");
    expect(a).toMatch(/^swk_[\w-]{43}$/);
    expect(newToken("swk_")).not.toBe(a);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).toBe(hashToken(a));
  });
});
