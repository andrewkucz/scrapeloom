import type { OAuthApp } from "@scrapeloom/client";
import { useState } from "react";
import { errorDetails } from "../api.ts";
import { Facts } from "../components/AccountBits.tsx";
import { ConnectDialog } from "../components/ConnectDialog.tsx";
import { CopyButton, Empty, ErrorBox, plural } from "../components/common.tsx";
import { OAuthAppDialog } from "../components/OAuthAppDialog.tsx";
import {
  deleteOAuthApp,
  oauthCallbackUrl,
  useInvalidateConnections,
  useOAuthApps,
} from "../lib/connections-api.ts";
import { Link } from "../lib/router.tsx";

/** Settings › OAuth apps: OAuth 2 clients that accounts are connected with. */
export function OAuthAppsView() {
  const apps = useOAuthApps();
  const invalidate = useInvalidateConnections();
  const [editing, setEditing] = useState<OAuthApp | "new" | null>(null);
  const [connecting, setConnecting] = useState<OAuthApp | null>(null);
  const [error, setError] = useState<unknown>(null);
  const redirectUri = apps.data?.[0]?.redirectUri ?? oauthCallbackUrl();

  const remove = async (app: OAuthApp) => {
    const accounts =
      app.connectionCount > 0
        ? ` Its ${plural(app.connectionCount, "connected account")} will be deleted too.`
        : "";
    if (!window.confirm(`Delete the OAuth app "${app.name}"?${accounts}`)) return;
    setError(null);
    try {
      await deleteOAuthApp(app.id);
      await invalidate();
    } catch (caught) {
      setError(caught);
    }
  };

  return (
    <div className="stack">
      <div className="catalog-head">
        <div>
          <h1>OAuth apps</h1>
          <p className="muted">
            An OAuth app is a client you registered with a provider (GitHub, Google, Notion…).
            Connect accounts with it, and Scrape Weaver keeps their tokens, refreshes them, and
            sends requests with them only to the app's API domains.
          </p>
        </div>
        <div className="panel-actions">
          <button type="button" className="primary" onClick={() => setEditing("new")}>
            New OAuth app
          </button>
        </div>
      </div>

      <section className="panel stack">
        <div className="section-row">
          <h2>Redirect URI</h2>
          <span className="muted small-text">Register this callback URL with the provider.</span>
        </div>
        <div className="secret-row">
          <code className="secret-value">{redirectUri}</code>
          <CopyButton text={redirectUri} />
        </div>
      </section>

      {error !== null && <ErrorBox error={errorDetails(error)} />}

      {apps.isError ? (
        <ErrorBox error={errorDetails(apps.error)} title="Could not load your OAuth apps" />
      ) : apps.isPending ? (
        <Empty>Loading…</Empty>
      ) : apps.data.length === 0 ? (
        <Empty>
          <strong>No OAuth apps yet.</strong> Register an app with the provider using the redirect
          URI above, then add its client ID and secret here.
        </Empty>
      ) : (
        <div className="card-list">
          {apps.data.map((app) => (
            <section key={app.id} className="panel stack">
              <div className="section-row">
                <h2>{app.name}</h2>
                <code className="code-pill">{app.slug}</code>
                <span className="spacer" />
                <button
                  type="button"
                  className="primary small"
                  aria-label={`Connect an account with ${app.name}`}
                  onClick={() => setConnecting(app)}
                >
                  Connect an account
                </button>
                <button
                  type="button"
                  className="small"
                  aria-label={`Edit ${app.name}`}
                  onClick={() => setEditing(app)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="small ghost danger-text"
                  aria-label={`Delete ${app.name}`}
                  onClick={() => void remove(app)}
                >
                  Delete
                </button>
              </div>
              <Facts
                rows={[
                  ["Client ID", <code className="mono">{app.clientId}</code>],
                  ["Client secret", app.hasClientSecret ? "saved" : "none (public client)"],
                  ["Authorize", <code className="mono">{app.authorizationUrl}</code>],
                  ["Token", <code className="mono">{app.tokenUrl}</code>],
                  ["Scopes", app.scopes.length ? app.scopes.join(" ") : "none"],
                  [
                    "Extra parameters",
                    Object.entries(app.authParams)
                      .map(([key, value]) => `${key}=${value}`)
                      .join(" "),
                  ],
                  [
                    "API domains",
                    app.apiDomains.length ? (
                      app.apiDomains.join(", ")
                    ) : (
                      <span className="warn-text">
                        none: the proxy can't send this app's tokens anywhere
                      </span>
                    ),
                  ],
                  [
                    "Accounts",
                    app.connectionCount ? (
                      <Link to={`/app/connections?app=${encodeURIComponent(app.id)}`}>
                        {plural(app.connectionCount, "connected account")}
                      </Link>
                    ) : (
                      "none yet"
                    ),
                  ],
                ]}
              />
            </section>
          ))}
        </div>
      )}

      {editing && (
        <OAuthAppDialog
          app={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            await invalidate();
            setEditing(null);
          }}
        />
      )}
      {connecting && <ConnectDialog apps={[connecting]} onClose={() => setConnecting(null)} />}
    </div>
  );
}
