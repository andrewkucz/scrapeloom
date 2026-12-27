import type { OAuthApp, OAuthAppSuggestion } from "@scrapeloom/client";
import { type FormEvent, type ReactNode, useState } from "react";
import type { OAuthAppInput } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import { createOAuthApp, updateOAuthApp } from "../lib/connections-api.ts";
import { Dialog, ErrorBox, plural } from "./common.tsx";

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

/**
 * Create or edit an OAuth app. The client secret is write-only. A new app can be prefilled from
 * settings an app suggested (`suggest`, never a secret): the person checks them and types the
 * client ID and secret here.
 */
export function OAuthAppDialog({
  app,
  suggest,
  note,
  onClose,
  onSaved,
}: {
  app: OAuthApp | null;
  suggest?: OAuthAppSuggestion | null;
  note?: ReactNode;
  onClose: () => void;
  onSaved: (app: OAuthApp) => Promise<void> | void;
}) {
  const initial = app ?? suggest ?? null;
  const [name, setName] = useState(initial?.name ?? "");
  const [slug, setSlug] = useState(app?.slug ?? "");
  const [clientId, setClientId] = useState(app?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [removeSecret, setRemoveSecret] = useState(false);
  const [authorizationUrl, setAuthorizationUrl] = useState(initial?.authorizationUrl ?? "");
  const [tokenUrl, setTokenUrl] = useState(initial?.tokenUrl ?? "");
  const [scopes, setScopes] = useState(initial?.scopes?.join(" ") ?? "");
  const [params, setParams] = useState(
    Object.entries(initial?.authParams ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
  );
  const [apiDomains, setApiDomains] = useState(initial?.apiDomains?.join(", ") ?? "");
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
      const saved = app ? await updateOAuthApp(app.id, body) : await createOAuthApp(body);
      await onSaved(saved);
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog title={app ? `Edit ${app.name}` : "New OAuth app"} size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        {note && <div className="muted small-text">{note}</div>}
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
