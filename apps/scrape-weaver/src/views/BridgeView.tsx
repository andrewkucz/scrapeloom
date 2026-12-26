import { type FormEvent, useState } from "react";
import type { BridgeStatus, BridgeTry, CreatedToken } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import { Facts, OneTimeSecret, Snippet } from "../components/AccountBits.tsx";
import { Empty, ErrorBox } from "../components/common.tsx";
import { CreateTokenForm, TokenList } from "../components/TokenList.tsx";
import { timeAgo } from "../lib/scrapers.ts";
import { serverOrigin, tryBridge, useBridgeStatus } from "../lib/settings-api.ts";

/** Settings › Bridge: the browser on your computer that signs in to sites for you. */
export function BridgeView() {
  const status = useBridgeStatus();
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const origin = serverOrigin();

  return (
    <div className="stack">
      <div className="catalog-head">
        <div>
          <h1>Bridge</h1>
          <p className="muted">
            The bridge runs a browser on your computer and connects out to Scrape Weaver. Sign-ins,
            recordings and browser capabilities run in it, so your passwords are typed on your
            machine, into the site's own pages, and nowhere else.
          </p>
        </div>
      </div>

      <section className="panel stack" aria-live="polite">
        <div className="section-row">
          <h2>Status</h2>
          {status.data ? (
            <span
              className={`status-badge ${status.data.connected ? "status-ok" : "status-unreachable"}`}
            >
              {status.data.connected ? "connected" : "not connected"}
            </span>
          ) : null}
        </div>
        {status.isError ? (
          <ErrorBox error={errorDetails(status.error)} title="Could not read the bridge's status" />
        ) : status.isPending ? (
          <p className="muted">Loading…</p>
        ) : (
          <StatusDetails status={status.data} />
        )}
      </section>

      <section className="panel stack">
        <h2>Connect a bridge</h2>
        <ol className="bridge-steps">
          <li>
            <p>Make a token for the computer the bridge runs on.</p>
            <CreateTokenForm kind="bridge" placeholder="My laptop" onCreated={setCreated} />
            {created && (
              <OneTimeSecret
                label={`Bridge token "${created.name}"`}
                value={created.token}
                onDone={() => setCreated(null)}
              >
                <p className="muted small-text">Pair the bridge with it, on that computer:</p>
                <Snippet
                  label="Pair command"
                  code={`npx @scrapeloom/bridge pair --server ${origin} --token ${created.token}`}
                />
              </OneTimeSecret>
            )}
          </li>
          <li>
            <p>
              Pair it (the command is shown with a new token), or set{" "}
              <code>SCRAPELOOM_BRIDGE_SERVER</code> and <code>SCRAPELOOM_BRIDGE_TOKEN</code>:
            </p>
            <Snippet
              label="Pair command"
              code={`npx @scrapeloom/bridge pair --server ${origin} --token swb_…`}
            />
          </li>
          <li>
            <p>Start it, and leave it running while you use sites:</p>
            <Snippet label="Start command" code="npx @scrapeloom/bridge" />
            <p className="muted small-text">
              It uses Chromium from Playwright; if none is installed, run{" "}
              <code>npx @scrapeloom/bridge install-browser</code> or start it with{" "}
              <code>--channel chrome</code>. One bridge per account is live at a time: a new one
              replaces the old.
            </p>
          </li>
        </ol>
      </section>

      <section className="panel stack">
        <h2>Bridge tokens</h2>
        <TokenList
          kind="bridge"
          emptyText="No bridge tokens yet. Make one above to connect a bridge."
        />
      </section>

      <TryPage connected={status.data?.connected ?? false} />
    </div>
  );
}

function StatusDetails({ status }: { status: BridgeStatus }) {
  if (!status.connected) {
    return (
      <p className="muted">
        No bridge is connected. Start one with the steps below; this page updates when it connects.
        Bridges connect to <code className="mono">{status.connectUrl}</code> (protocol{" "}
        {status.protocol}).
      </p>
    );
  }
  const hello = status.hello;
  return (
    <>
      <Facts
        rows={[
          ["Token", status.tokenName],
          ["Connected", status.connectedAt === null ? null : timeAgo(status.connectedAt)],
          ["Version", hello?.version],
          ["Browser", hello ? `${hello.browser}${hello.headless ? " (headless)" : ""}` : null],
          ["Platform", hello?.platform],
          ["Protocol", hello?.protocol === null ? null : String(hello?.protocol ?? "")],
        ]}
      />
      {status.sessions.length > 0 && (
        <div className="stack-tight">
          <strong className="small-text">Open browser sessions</strong>
          <ul className="plain-list small-text">
            {status.sessions.map((session) => (
              <li key={session.session}>
                <code className="mono">{session.session}</code> {session.title || session.url}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function TryPage({ connected }: { connected: boolean }) {
  const [url, setUrl] = useState("https://example.com/");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BridgeTry | null>(null);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      setResult(await tryBridge(url.trim()));
    } catch (caught) {
      setError(caught);
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="panel stack">
      <h2>Try a page</h2>
      <p className="muted">
        Opens a page in the bridge's browser, looks for a sign-in and closes it again: a quick way
        to see the bridge works.
      </p>
      <form className="try-form" onSubmit={submit}>
        <label className="field grow">
          <span>URL</span>
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/"
            required
          />
        </label>
        <button type="submit" className="primary" disabled={!connected || running}>
          {running ? "Opening…" : "Try it"}
        </button>
      </form>
      {!connected && <p className="muted small-text">Connect a bridge first.</p>}
      {error !== null && <ErrorBox error={errorDetails(error)} title="The bridge couldn't" />}
      {result && (
        <div className="try-result">
          <img
            className="try-shot"
            src={result.screenshot}
            alt={`Screenshot of ${result.title || result.url}`}
          />
          <div className="stack-tight">
            <Facts
              rows={[
                ["Page", result.title || "(no title)"],
                ["URL", <code className="mono">{result.url}</code>],
                ["Status", result.status === null ? null : String(result.status)],
                [
                  "Sign-in",
                  result.loginForm
                    ? `a ${result.loginForm} form`
                    : result.loginEntry
                      ? `a link: "${result.loginEntry}"`
                      : "none found",
                ],
                ["Challenge", result.challenge],
                ["Requests", String(result.requests)],
              ]}
            />
            <details>
              <summary className="small-text">Page outline (what an AI proposer sees)</summary>
              {result.outline ? (
                <pre className="snippet outline">{result.outline}</pre>
              ) : (
                <Empty>No outline.</Empty>
              )}
            </details>
          </div>
        </div>
      )}
    </section>
  );
}
