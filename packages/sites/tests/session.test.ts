/** Sessions: cookies sent only where they belong, redirects kept on the site, checks. */
import { describe, expect, it } from "vite-plus/test";

import {
  type Session,
  SessionError,
  checkSession,
  expiryHint,
  placeholderSession,
  sessionFetch,
  sessionFromState,
  sessionRefusal,
} from "../src/session.ts";
import type { StorageCookie } from "../src/snapshot.ts";

const cookie = (over: Partial<StorageCookie>): StorageCookie => ({
  name: "sid",
  value: "abc",
  domain: ".shop.example.com",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  ...over,
});

const session: Session = {
  domains: ["shop.example.com"],
  cookies: [
    cookie({}),
    cookie({ name: "admin", value: "1", domain: "shop.example.com", path: "/admin" }),
  ],
  headers: { "x-csrf-token": "tok" },
  userAgent: "Test/1.0",
};

function fakeSite(handler: (req: Request) => Response | Promise<Response>) {
  const seen: Request[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const req = new Request(url, init);
    seen.push(req);
    return handler(req);
  };
  return { fetch, seen };
}

describe("sessionFetch", () => {
  it("sends the matching cookies, headers and user agent", async () => {
    const site = fakeSite(() => new Response("ok"));
    const sf = sessionFetch(session, { fetch: site.fetch });
    await sf.fetch("https://api.shop.example.com/items", { headers: { cookie: "mine=1" } });
    await sf.fetch("https://shop.example.com/admin/x", { headers: { "user-agent": "Mine" } });
    expect(site.seen[0]!.headers.get("cookie")).toBe("sid=abc");
    expect(site.seen[0]!.headers.get("x-csrf-token")).toBe("tok");
    expect(site.seen[0]!.headers.get("user-agent")).toBe("Test/1.0");
    // Most specific path first; a request's own user agent wins.
    expect(site.seen[1]!.headers.get("cookie")).toBe("admin=1; sid=abc");
    expect(site.seen[1]!.headers.get("user-agent")).toBe("Mine");
  });

  it("refuses to leave the site, also through redirects", async () => {
    expect(sessionRefusal(session, "https://shop.example.com/x")).toBeNull();
    expect(sessionRefusal(session, "https://evil.test/x")).toMatch(/can't be sent to evil.test/);
    const site = fakeSite(
      () => new Response(null, { status: 302, headers: { location: "https://evil.test/steal" } }),
    );
    const sf = sessionFetch(session, { fetch: site.fetch });
    await expect(sf.fetch("https://shop.example.com.evil.test/")).rejects.toMatchObject({
      code: "refused",
    });
    const error = await sf.fetch("https://shop.example.com/").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionError);
    expect(error).toMatchObject({ code: "redirect", url: "https://evil.test/steal" });
    // Nothing went to the other host.
    expect(site.seen.map((r) => new URL(r.url).hostname)).toEqual(["shop.example.com"]);
  });

  it("never sends session headers over plain HTTP", async () => {
    const site = fakeSite((req) =>
      new URL(req.url).pathname === "/down"
        ? new Response(null, { status: 302, headers: { location: "http://shop.example.com/x" } })
        : new Response("ok"),
    );
    const sf = sessionFetch(session, { fetch: site.fetch });
    await expect(sf.fetch("http://shop.example.com/")).rejects.toMatchObject({ code: "insecure" });
    // Nor after a redirect from HTTPS down to HTTP.
    await expect(sf.fetch("https://shop.example.com/down")).rejects.toMatchObject({
      code: "insecure",
      url: "http://shop.example.com/x",
    });
    expect(site.seen.map((r) => r.url)).toEqual(["https://shop.example.com/down"]);
    // Loopback counts as secure (development), and cookies-only sessions still work over HTTP.
    const local = sessionFetch(
      { ...session, domains: ["localhost"], cookies: [] },
      { fetch: site.fetch },
    );
    await local.fetch("http://localhost:3000/");
    const plain = sessionFetch({ ...session, headers: {} }, { fetch: site.fetch });
    await plain.fetch("http://shop.example.com/");
    // The Secure cookie stays behind on HTTP.
    expect(site.seen.at(-1)!.headers.get("cookie")).toBeNull();
  });

  it("follows redirects on the site and keeps rotated cookies", async () => {
    const site = fakeSite((req) => {
      const path = new URL(req.url).pathname;
      if (path === "/login-check") {
        return new Response(null, {
          status: 303,
          headers: { location: "/home", "set-cookie": "sid=rotated; Path=/; Secure" },
        });
      }
      return new Response(`${req.method} ${req.headers.get("cookie")}`);
    });
    const sf = sessionFetch(session, { fetch: site.fetch });
    const res = await sf.fetch("https://shop.example.com/login-check", {
      method: "POST",
      body: "a=1",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    // 303 continues as a GET without the body.
    expect(await res.text()).toBe("GET sid=rotated");
    expect(site.seen[1]!.headers.get("content-type")).toBeNull();
    expect(sf.url).toBe("https://shop.example.com/home");
    expect(sf.changed).toBe(true);
    expect(sf.cookies.find((c) => c.name === "sid")?.value).toBe("rotated");
    // `redirect: "manual"` hands the redirect back.
    const manual = await sessionFetch(session, { fetch: site.fetch }).fetch(
      "https://shop.example.com/login-check",
      { redirect: "manual" },
    );
    expect(manual.status).toBe(303);
  });

  it("fills session headers from the state and has placeholders for curl", () => {
    const s = sessionFromState(
      {
        storageState: {
          cookies: [cookie({ name: "csrf", value: "c1" })],
          origins: [
            {
              origin: "https://shop.example.com",
              localStorage: [{ name: "token", value: "t1" }],
            },
          ],
        },
        userAgent: "UA",
      },
      {
        headers: [
          { name: "Authorization", value: "Bearer {{localStorage.token}}" },
          { name: "X-Csrf", value: "{{cookie.csrf}}" },
        ],
      },
      ["shop.example.com"],
    );
    expect(s.headers).toEqual({ Authorization: "Bearer t1", "X-Csrf": "c1" });
    expect(() =>
      sessionFromState(
        { storageState: { cookies: [], origins: [] }, userAgent: null },
        { headers: [{ name: "Authorization", value: "Bearer {{localStorage.token}}" }] },
        ["shop.example.com"],
      ),
    ).toThrow(/no value for the "Authorization" header/);
    const shown = placeholderSession(s);
    expect(shown.headers).toEqual({ Authorization: "$AUTHORIZATION", "X-Csrf": "$X_CSRF" });
    expect(JSON.stringify(shown)).not.toContain("t1");
  });
});

describe("checkSession", () => {
  const check = {
    mode: "http" as const,
    url: "https://shop.example.com/account",
    pattern: "sign out",
  };

  it("is authenticated when the page holds", async () => {
    const site = fakeSite(
      () => new Response("<a>Sign out</a>", { headers: { "set-cookie": "sid=new; Path=/" } }),
    );
    const outcome = await checkSession({ check, session, fetch: site.fetch });
    expect(outcome).toMatchObject({ outcome: "authenticated", status: 200, cookiesChanged: true });
  });

  it("is expired on a 401, an off-site redirect or a failed assertion", async () => {
    const r401 = fakeSite(() => new Response("", { status: 401 }));
    expect((await checkSession({ check, session, fetch: r401.fetch })).outcome).toBe("expired");
    const off = fakeSite(
      () => new Response(null, { status: 302, headers: { location: "https://idp.test/login" } }),
    );
    expect(await checkSession({ check, session, fetch: off.fetch })).toMatchObject({
      outcome: "expired",
      detail: "Redirected off the site to idp.test",
    });
    const signedOut = fakeSite(() => new Response("<a>Sign in</a>"));
    expect((await checkSession({ check, session, fetch: signedOut.fetch })).outcome).toBe(
      "expired",
    );
  });

  it("is inconclusive on bot walls, outages and network errors", async () => {
    for (const status of [403, 429, 503]) {
      const site = fakeSite(() => new Response("", { status }));
      expect((await checkSession({ check, session, fetch: site.fetch })).outcome).toBe(
        "inconclusive",
      );
    }
    const down = async () => {
      throw new Error("ECONNRESET");
    };
    expect((await checkSession({ check, session, fetch: down })).outcome).toBe("inconclusive");
  });

  it("reads the expiry hint from the check cookie", () => {
    const def = {
      check: { ...check, cookie: "sid" },
      success: { urlExcludes: ["/login"] },
    };
    expect(expiryHint(def, [cookie({ expires: 2_000_000_000 })])).toBe(2_000_000_000_000);
    expect(expiryHint(def, [cookie({})])).toBeNull();
  });
});
