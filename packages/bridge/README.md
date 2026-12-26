# @scrapeloom/bridge

A browser on your computer for [Scrape Weaver](https://github.com/andrewkucz/scrapeloom/tree/main/apps/scrape-weaver). Scrape Weaver uses it to sign in to your sites, record a task once, and run browser capabilities, so it can reach the data and actions behind a sign-in. You watch the browser window and step in for CAPTCHAs and codes.

It needs Node.js 22.18 or later.

## Use

Create a bridge token in Scrape Weaver under **Settings › Bridge**, then run this on the computer whose browser should do the signing in:

```sh
npx @scrapeloom/bridge@latest --server https://weaver.example.com
```

The first time, it asks for the token and downloads Chromium (once per Playwright version, into Playwright's shared cache). It keeps the server URL and token in `~/.scrapeloom-bridge/config.json` (mode 600). After that, start it with:

```sh
npx @scrapeloom/bridge@latest
```

`pnpm dlx @scrapeloom/bridge@latest` and `vpx @scrapeloom/bridge@latest` work the same way. Installed globally (`npm install --global @scrapeloom/bridge`), the command is `scrapeloom-bridge`.

| Command               | What it does                                   |
| --------------------- | ---------------------------------------------- |
| `start` (default)     | Connect and wait for work                      |
| `pair --server <url>` | Save a server and a token (asks for the token) |
| `install-browser`     | Download Chromium now                          |
| `forget`              | Delete the saved server and token              |

| Option             | What it does                                                            |
| ------------------ | ----------------------------------------------------------------------- |
| `--server <url>`   | Scrape Weaver URL (default: saved, or `SCRAPELOOM_BRIDGE_SERVER`)       |
| `--token <token>`  | Bridge token, `swb_…` (default: saved, or `SCRAPELOOM_BRIDGE_TOKEN`)    |
| `--headless`       | No windows; sign-ins that need you wait                                 |
| `--channel chrome` | Use your installed Chrome (or `msedge`) instead of downloading Chromium |
| `--allow-private`  | Let the server open localhost and LAN addresses (development only)      |

`SCRAPELOOM_BRIDGE_HOME` moves the config folder. The server must use https; http works only for `localhost`.

Scrape Weaver keeps one bridge per account. When you start a bridge on another computer, the older one stops instead of reconnecting. A revoked token, or a bridge too old for the server, also stops it with a message saying what to do.

## What it can do

The bridge dials out to Scrape Weaver over one WebSocket (`/api/bridge/connect`); nothing listens on your computer. It runs only a fixed set of browser commands (open, navigate, click, fill, read a page outline, record, extract, and so on), never code the server sends. The command set is the bridge protocol in [`@scrapeloom/sites`](https://github.com/andrewkucz/scrapeloom/tree/main/packages/sites).

- It opens pages only on the domains of the site the server opened the browser session for, over http or https, and never local or LAN addresses (also when a public name points at one). Requests the pages themselves make to local or LAN addresses (images, scripts, fetches, WebSockets, pop-ups) are blocked too. A redirect can still land a page on one; the bridge then refuses to read it (outline, screenshot, extract, check), so nothing from your network reaches the server.
- It types a password only into a field whose frame is on that site's sign-in domains, checked on the field right before typing. Scrape Weaver sends the password for that one command; it is never logged, and it is removed from everything the bridge reports.
- Page outlines never read what's typed in a field, and reported URLs lose their query values.
- Recordings keep only the site's own requests and are redacted on your computer: cookie values, typed secrets, and sensitive headers and fields are removed before they're sent.
- The signed-in browser state (cookies and storage) goes only to Scrape Weaver, which stores it encrypted and sends the cookies only to the site's own domains.

## Testing a server against it

The package also exports what the command is built from, so a server can test its side of the protocol against a real browser without a WebSocket:

```ts
import { answerCommand, BrowserController, silentLogger } from "@scrapeloom/bridge";
import { startFixtureSite } from "@scrapeloom/bridge/testing";

const site = await startFixtureSite({ email: "reader@fixture.test", password: "secret" });
const browser = new BrowserController({ headless: true, allowPrivate: true });
const reply = await answerCommand(browser, silentLogger, "1", {
  op: "open",
  session: "test",
  domains: ["localhost"],
});
```

`startFixtureSite` serves a small sign-in site on localhost: a password form with an optional code step or CAPTCHA, a JSON API behind the session cookie, a page that loads its list from that API (to record), and a server-rendered list (to extract).

## License

MIT
