import type { OAuthApp, OAuthAppInput } from "@scrapeloom/client";
import { type FormEvent, useState } from "react";
import { errorDetails } from "../api.ts";
import { Facts } from "../components/AccountBits.tsx";
import { ConnectDialog } from "../components/ConnectDialog.tsx";
import { CopyButton, Dialog, Empty, ErrorBox, plural } from "../components/common.tsx";
import {
  createOAuthApp,
  deleteOAuthApp,
  oauthCallbackUrl,
  updateOAuthApp,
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

const splitList = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);

function parseParams(text: string): Record<string, string> | string {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const at = trimmed.indexOf("=");
    if (at <= 0) return `"${trimmed}" isn't name=value`;
    out[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim();
  }
  return out;
}

/** Create or edit an OAuth app. The client secret is write-only. */
function OAuthAppDialog({
  app,
  onClose,
  onSaved,
}: {
  app: OAuthApp | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(app?.name ?? "");
  const [slug, setSlug] = useState(app?.slug ?? "");
  const [clientId, setClientId] = useState(app?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [removeSecret, setRemoveSecret] = useState(false);
  const [authorizationUrl, setAuthorizationUrl] = useState(app?.authorizationUrl ?? "");
  const [tokenUrl, setTokenUrl] = useState(app?.tokenUrl ?? "");
  const [scopes, setScopes] = useState(app?.scopes.join(" ") ?? "");
  const [params, setParams] = useState(
    Object.entries(app?.authParams ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
  );
  const [apiDomains, setApiDomains] = useState(app?.apiDomains.join(", ") ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // A new token URL or client ID is a new client: the server drops the saved secret (unless a
  // new one is entered) and the app's accounts must connect again.
  const newClient =
    app !== null && (tokenUrl.trim() !== app.tokenUrl || clientId.trim() !== app.clientId);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const authParams = parseParams(params);
    if (typeof authParams === "string") {
      setError(new Error(`Extra parameters: ${authParams}`));
      return;
    }
    const body: OAuthAppInput = {
      name: name.trim(),
      clientId: clientId.trim(),
      authorizationUrl: authorizationUrl.trim(),
      tokenUrl: tokenUrl.trim(),
      scopes: splitList(scopes),
      authParams,
      apiDomains: splitList(apiDomains),
    };
    if (slug.trim()) body.slug = slug.trim();
    // The secret is only sent when it changes: blank keeps the saved one.
    if (removeSecret) body.clientSecret = null;
    else if (clientSecret) body.clientSecret = clientSecret;
    setSaving(true);
    setError(null);
    try {
      if (app) await updateOAuthApp(app.id, body);
      else await createOAuthApp(body);
      await onSaved();
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog title={app ? `Edit ${app.name}` : "New OAuth app"} size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <div className="form-grid">
          <label className="field">
            <span>Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="GitHub"
              maxLength={100}
              required
              autoFocus
            />
          </label>
          <label className="field">
            <span>
              Slug <span className="muted">(optional)</span>
            </span>
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="from the name"
              maxLength={60}
            />
          </label>
        </div>
        <label className="field">
          <span>Client ID</span>
          <input
            type="text"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            required
          />
        </label>
        <label className="field">
          <span>Client secret</span>
          <input
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            autoComplete="new-password"
            spellCheck={false}
            disabled={removeSecret}
            placeholder={
              app?.hasClientSecret
                ? "Saved; leave blank to keep it"
                : "Leave blank for a public client"
            }
          />
        </label>
        {app?.hasClientSecret && (
          <label className="check">
            <input
              type="checkbox"
              checked={removeSecret}
              onChange={(e) => setRemoveSecret(e.target.checked)}
            />
            <span>Remove the saved secret (a public client)</span>
          </label>
        )}
        <label className="field">
          <span>Authorization URL</span>
          <input
            type="url"
            value={authorizationUrl}
            onChange={(e) => setAuthorizationUrl(e.target.value)}
            placeholder="https://github.com/login/oauth/authorize"
            required
          />
        </label>
        <label className="field">
          <span>Token URL</span>
          <input
            type="url"
            value={tokenUrl}
            onChange={(e) => setTokenUrl(e.target.value)}
            placeholder="https://github.com/login/oauth/access_token"
            required
          />
        </label>
        <label className="field">
          <span>
            Scopes <span className="muted">(space or comma separated)</span>
          </span>
          <input
            type="text"
            value={scopes}
            onChange={(e) => setScopes(e.target.value)}
            placeholder="repo read:user"
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>
            Extra authorization parameters <span className="muted">(name=value, one a line)</span>
          </span>
          <textarea
            value={params}
            onChange={(e) => setParams(e.target.value)}
            rows={3}
            placeholder={"access_type=offline\nprompt=consent"}
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>API domains</span>
          <input
            type="text"
            value={apiDomains}
            onChange={(e) => setApiDomains(e.target.value)}
            placeholder="api.github.com"
            spellCheck={false}
          />
          <small className="muted">
            The proxy sends this app's tokens only to these hosts (each covers its subdomains).
          </small>
        </label>
        {newClient && (
          <p className="warn-text">
            Changing the token URL or client ID{" "}
            {app?.hasClientSecret && !clientSecret
              ? "removes the saved client secret (enter it again to keep one) and "
              : ""}
            signs out{" "}
            {app?.connectionCount
              ? plural(app.connectionCount, "connected account")
              : "any connected accounts"}
            : they have to connect again.
          </p>
        )}
        {error !== null && <ErrorBox error={errorDetails(error)} title="Could not save" />}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "Saving…" : app ? "Save" : "Add app"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
