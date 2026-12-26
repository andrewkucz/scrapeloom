/**
 * `@scrapeloom/sites`: signed-in websites as data.
 *
 * - Sign-in definitions (`parseSignIn`): how to sign in to a site, as a closed set of steps a
 *   browser runs, with checks that tell whether a session is still signed in. Detection drafts
 *   them from page snapshots (`detectLoginForm`, `draftSignIn`).
 * - Sessions (`sessionFetch`, `checkSession`): a captured browser state used from code, bound to
 *   the site's domains. Pass a session fetch to `run()` from `@scrapeloom/core` to scrape as
 *   the signed-in user.
 * - Capabilities (`parseCapability`, `executeHttpCapability`, `replayFixture`): named, tested
 *   operations on a site (`orders.list`), as HTTP request templates or browser workflows.
 * - Recording (`redactCapture`, `detectCandidates`): what a person did once, redacted, turned
 *   into capability drafts.
 * - The bridge protocol (`commandSchema`): how a server drives a browser on someone's own
 *   computer (`@scrapeloom/bridge`) without being able to run code in it.
 *
 * Everything here is deterministic and runs in Node, browsers and edge runtimes alike: no
 * database, no browser automation, no network access except through the `fetch` you pass.
 */
export * from "./capability.ts";
export * from "./capture.ts";
export * from "./cookies.ts";
export * from "./detect.ts";
export * from "./domains.ts";
export * from "./evaluate.ts";
export * from "./http-capability.ts";
export * from "./limits.ts";
export * from "./outline.ts";
export * from "./protocol.ts";
export * from "./redact.ts";
export * from "./session.ts";
export * from "./sign-in.ts";
export * from "./snapshot.ts";
export * from "./totp.ts";
