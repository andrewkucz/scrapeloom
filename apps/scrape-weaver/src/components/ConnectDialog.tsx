import type { OAuthApp } from "@scrapeloom/client";
import { type FormEvent, type ReactNode, useState } from "react";
import { errorDetails } from "../api.ts";
import { startConnect } from "../lib/connections-api.ts";
import { Link } from "../lib/router.tsx";
import { Dialog, ErrorBox } from "./common.tsx";

function providerHost(app: OAuthApp | undefined): string {
  try {
    return app ? new URL(app.authorizationUrl).host : "the provider";
  } catch {
    return "the provider";
  }
}

/**
 * Connects an account with an OAuth app: names the connection, then sends the browser to the
 * provider. The provider sends it back to the new connection's page, or, with `start`, wherever
 * that flow says (a connect session's page).
 */
export function ConnectDialog({
  apps,
  initialLabel = "",
  reconnect,
  note,
  start,
  onClose,
}: {
  apps: OAuthApp[];
  initialLabel?: string;
  /** Connect again: this connection's tokens are replaced, and it keeps its id. */
  reconnect?: string;
  note?: ReactNode;
  /** Starts the flow some other way (from a connect session); default: the app's own connect. */
  start?: (app: OAuthApp, label: string) => Promise<{ url: string }>;
  onClose: () => void;
}) {
  const [appId, setAppId] = useState(apps[0]?.id ?? "");
  const [label, setLabel] = useState(initialLabel);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const app = apps.find((candidate) => candidate.id === appId);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!app) return;
    setStarting(true);
    setError(null);
    try {
      const { url } = start
        ? await start(app, label.trim())
        : await startConnect(app.id, {
            label: label.trim(),
            ...(reconnect ? { connection: reconnect } : {}),
          });
      window.location.assign(url);
    } catch (caught) {
      setError(caught);
      setStarting(false);
    }
  };

  return (
    <Dialog
      title={reconnect ? "Connect again" : "Connect an account"}
      subtitle={apps.length === 1 && app ? `With ${app.name}` : undefined}
      size="form"
      onClose={onClose}
    >
      {apps.length === 0 ? (
        <div className="form-stack">
          <p>
            Accounts are connected with an OAuth app. Add one in{" "}
            <Link to="/app/settings/oauth-apps" onClick={onClose}>
              Settings › OAuth apps
            </Link>{" "}
            first.
          </p>
        </div>
      ) : (
        <form className="form-stack" onSubmit={submit}>
          {note && <p className="muted small-text">{note}</p>}
          {apps.length > 1 && (
            <label className="field">
              <span>OAuth app</span>
              <select value={appId} onChange={(e) => setAppId(e.target.value)}>
                {apps.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>Label</span>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Work account"
              maxLength={200}
              required
              autoFocus
            />
            <small className="muted">To tell this account apart from others of the same app.</small>
          </label>
          {app && app.apiDomains.length === 0 && (
            <div className="warning-box small-text">
              {app.name} has no API domains, so requests can't be made with its tokens through
              Scrape Weaver. Apps that only need the token itself still work.
            </div>
          )}
          <p className="muted small-text">
            You'll go to {providerHost(app)} to approve access, then come back here.
          </p>
          {error !== null && <ErrorBox error={errorDetails(error)} title="Could not start" />}
          <div className="form-actions">
            <button type="button" className="ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={starting || !label.trim()}>
              {starting ? "Opening the provider…" : "Continue"}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
