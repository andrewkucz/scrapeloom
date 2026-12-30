import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { currentAllowlist, parseAllowlist } from "../server/allowlist.ts";

describe("parseAllowlist", () => {
  test("matches exact addresses case-insensitively", () => {
    const list = parseAllowlist("Ada@Example.com, grace@example.org");
    expect(list.size).toBe(2);
    expect(list.allows("ada@example.com")).toBe(true);
    expect(list.allows(" GRACE@example.org ")).toBe(true);
    expect(list.allows("alan@example.com")).toBe(false);
  });

  test("matches whole domains with @domain and *@domain", () => {
    const list = parseAllowlist("@example.com\n*@example.org");
    expect(list.allows("anyone@example.com")).toBe(true);
    expect(list.allows("anyone@example.org")).toBe(true);
    expect(list.allows("anyone@sub.example.com")).toBe(false);
    expect(list.allows("example.com@evil.test")).toBe(false);
  });

  test("ignores comments and blank lines", () => {
    const list = parseAllowlist("# team\n\nada@example.com # lead\n  # nobody@example.com\n");
    expect(list.size).toBe(1);
    expect(list.allows("nobody@example.com")).toBe(false);
  });

  test("lets nobody in when empty, and everyone with *", () => {
    expect(parseAllowlist("").allows("ada@example.com")).toBe(false);
    expect(parseAllowlist("*").allows("ada@example.com")).toBe(true);
    expect(parseAllowlist("*").allows("not-an-email")).toBe(false);
  });
});

describe("currentAllowlist", () => {
  test("combines the inline list with the file, and rereads the file when it changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "scrape-weaver-"));
    const file = join(dir, "allowed.txt");
    writeFileSync(file, "grace@example.org\n");
    const env = {
      SCRAPE_WEAVER_ALLOWED_EMAILS: "ada@example.com",
      SCRAPE_WEAVER_ALLOWED_EMAILS_FILE: file,
    };

    const first = currentAllowlist(env);
    expect(first.allows("ada@example.com")).toBe(true);
    expect(first.allows("grace@example.org")).toBe(true);

    writeFileSync(file, "alan@example.net\n");
    // Bump the mtime past filesystem timestamp granularity.
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    const second = currentAllowlist(env);
    expect(second.allows("grace@example.org")).toBe(false);
    expect(second.allows("alan@example.net")).toBe(true);
  });

  test("fails closed when the file is missing, and says why in one line", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const list = currentAllowlist({
      SCRAPE_WEAVER_ALLOWED_EMAILS_FILE: "/nonexistent/allowed.txt",
    });
    expect(list.size).toBe(0);
    expect(list.allows("ada@example.com")).toBe(false);
    expect(warn.mock.calls[0]).toEqual([
      expect.stringMatching(
        /^\[scrape-weaver\] Could not read SCRAPE_WEAVER_ALLOWED_EMAILS_FILE: ENOENT.*$/,
      ),
    ]);
  });
});
