import type { Connection, ConnectionUpdate } from "@scrapeloom/client";
import { type FormEvent, useState } from "react";
import { errorDetails } from "../api.ts";
import { ConnectionStatusBadge, Facts, Notice } from "../components/AccountBits.tsx";
import { ConnectDialog } from "../components/ConnectDialog.tsx";
import { Empty, ErrorBox } from "../components/common.tsx";
import {
  CONNECTION_STATUS,
  type ConnectionCheck,
  checkConnection,
  deleteConnection,
  isoAgo,
  signOutConnection,
  updateConnection,
  useConnection,
  useInvalidateConnections,
  useOAuthApps,
} from "../lib/connections-api.ts";
import { Link, navigate, useLocation } from "../lib/router.tsx";
import { ConnectionGrants } from "./ConnectedAppsView.tsx";

const CHECK_OUTCOMES: Record<ConnectionCheck["outcome"], { text: string; tone: string }> = {
  authenticated: { text: "Still signed in", tone: "ok-text" },
  expired: { text: "Signed out: the session expired", tone: "danger-text" },
  inconclusive: { text: "Inconclusive: the site didn't say either way", tone: "warn-text" },
};

/** `/app/connections/<id>`: one site login or OAuth account. */
export function ConnectionDetailView({ id }: { id: string }) {
  const { pathname, search } = useLocation();
  const query = useConnection(id);
  const invalidate = useInvalidateConnections();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [check, setCheck] = useState<ConnectionCheck | null>(null);
  const [checkedOAuth, setCheckedOAuth] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  // The OAuth callback lands here with `?connection=<id>` once the account is connected.
  const justConnected = search.get("connection") === id && query.data?.kind === "oauth";
  const dismissConnected = () => navigate(pathname, { replace: true });

  if (query.isPending) return <Empty>Loading…</Empty>;
  if (query.isError) {
    return (
      <div className="stack">
        <Link to="/app/connections">← Connections</Link>
        <ErrorBox error={errorDetails(query.error)} title="Could not open this connection" />
      </div>
    );
  }
  const connection = query.data;

  const act = async (name: string, action: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await action();
      await invalidate();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const runCheck = () =>
    act("check", async () => {
      const result = await checkConnection(connection.id);
      setCheck(result.check);
      setCheckedOAuth(connection.kind === "oauth");
    });
  const signOut = () => {
    if (!window.confirm(`Forget the session of "${connection.label}"? The login stays saved.`)) {
      return;
    }
    void act("sign-out", () => signOutConnection(connection.id));
  };
  const remove = () => {
    const what =
      connection.kind === "site"
        ? "its saved login and session"
        : "its tokens (the provider may still list the app as authorized)";
    if (!window.confirm(`Delete "${connection.label}" and ${what}?`)) return;
    void act("delete", async () => {
      await deleteConnection(connection.id);
      navigate("/app/connections");
    });
  };

  return (
    <div className="stack connection-detail">
      <Link to="/app/connections" className="muted">
        ← Connections
      </Link>

      {justConnected && (
        <Notice onDismiss={dismissConnected}>
          <strong>Connected.</strong> {connection.app?.name ?? "The"} account is saved as "
          {connection.label}".
        </Notice>
      )}

      <section className="panel scraper-head">
        <div className="scraper-head-main">
          <div className="section-row">
            <h1>{connection.label}</h1>
            <ConnectionStatusBadge status={connection.status} />
          </div>
          <div className="muted">
            {connection.kind === "site" ? (
              <>
                Site login for{" "}
                {connection.site ? (
                  <Link to={`/app/sites/${encodeURIComponent(connection.site.id)}`}>
                    {connection.site.name}
                  </Link>
                ) : (
                  "a deleted site"
                )}
              </>
            ) : (
              <>OAuth account of {connection.app?.name ?? "a deleted app"}</>
            )}{" "}
            · {connection.hint}
          </div>
          {connection.statusDetail && <p>{connection.statusDetail}</p>}
        </div>
        <div className="panel-actions">
          <button
            type="button"
            className="primary"
            onClick={() => void runCheck()}
            disabled={busy !== null || (connection.kind === "site" && !connection.session)}
            title={
              connection.kind === "site"
                ? "Checks that the session is still signed in"
                : "Refreshes the token if it has to"
            }
          >
            {busy === "check" ? "Checking…" : "Check now"}
          </button>
          {connection.kind === "site" && connection.session && (
            <button type="button" onClick={signOut} disabled={busy !== null}>
              Sign out
            </button>
          )}
          {connection.kind === "oauth" && connection.app && (
            <button type="button" onClick={() => setReconnecting(true)} disabled={busy !== null}>
              Connect again
            </button>
          )}
          <button
            type="button"
            className="ghost danger-text"
            onClick={remove}
            disabled={busy !== null}
          >
            Delete
          </button>
        </div>
      </section>

      {error !== null && <ErrorBox error={errorDetails(error)} />}
      {check && (
        <Notice tone="info" onDismiss={() => setCheck(null)}>
          <strong className={CHECK_OUTCOMES[check.outcome].tone}>
            {CHECK_OUTCOMES[check.outcome].text}
          </strong>{" "}
          <span className="muted">
            ({check.mode} check) {check.detail}
          </span>
        </Notice>
      )}
      {checkedOAuth && !check && (
        <Notice tone="info" onDismiss={() => setCheckedOAuth(false)}>
          {connection.status === "ready"
            ? "The token works (refreshed if it was about to expire)."
            : CONNECTION_STATUS[connection.status].hint}
        </Notice>
      )}

      <div className="scraper-columns">
        <div className="stack">
          {connection.kind === "site" && <SessionSection connection={connection} />}
          <section className="panel stack">
            <h2>Details</h2>
            <Facts
              rows={[
                ["Kind", connection.kind === "site" ? "site login" : "OAuth account"],
                ["Status", CONNECTION_STATUS[connection.status].hint],
                ["Stored", connection.hint],
                [
                  connection.kind === "site" ? "Domains" : "API domains",
                  connection.domains.length ? connection.domains.join(", ") : "none",
                ],
                ["Scopes", connection.scopes.join(" ")],
                ["Expires", connection.expiresAt ? isoAgo(connection.expiresAt) : null],
                ["Created", isoAgo(connection.createdAt)],
                ["Updated", isoAgo(connection.updatedAt)],
                ["ID", <code className="mono">{connection.id}</code>],
              ]}
            />
          </section>
        </div>
        <div className="stack">
          <EditSection connection={connection} onSaved={invalidate} />
          <ConnectionGrants connection={connection} />
        </div>
      </div>

      {reconnecting && connection.app && (
        <ConnectAgain connection={connection} onClose={() => setReconnecting(false)} />
      )}
    </div>
  );
}

function SessionSection({ connection }: { connection: Connection }) {
  const session = connection.session;
  return (
    <section className="panel stack">
      <div className="section-row">
        <h2>Session</h2>
        {session && (
          <span
            className={`status-badge ${
              session.status === "authenticated"
                ? "status-ok"
                : session.status === "expired"
                  ? "status-degraded"
                  : "status-error"
            }`}
          >
            {session.status}
          </span>
        )}
      </div>
      {session ? (
        <Facts
          rows={[
            ["Signed in", isoAgo(session.authenticatedAt)],
            ["Last checked", session.checkedAt ? isoAgo(session.checkedAt) : "never"],
            ["Check said", session.checkError],
            ["Cookie expires", session.expiresAt ? isoAgo(session.expiresAt) : null],
          ]}
        />
      ) : (
        <p className="muted">Not signed in yet.</p>
      )}
      <p className="muted small-text">
        Sessions come from signing in through your <Link to="/app/settings/bridge">bridge</Link>.{" "}
        {connection.site && (
          <>
            Sign in (again) from the{" "}
            <Link to={`/app/sites/${encodeURIComponent(connection.site.id)}`}>site's page</Link>.
          </>
        )}
      </p>
    </section>
  );
}

/** Label, and for site logins the stored login. Secrets are write-only: blank keeps them. */
function EditSection({
  connection,
  onSaved,
}: {
  connection: Connection;
  onSaved: () => Promise<void>;
}) {
  const [label, setLabel] = useState(connection.label);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [clearTotp, setClearTotp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Bumped after a save: the secret inputs are new elements, so nothing typed stays in the DOM.
  const [round, setRound] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const site = connection.kind === "site";

  const changes = (): ConnectionUpdate => {
    const out: ConnectionUpdate = {};
    if (label.trim() && label.trim() !== connection.label) out.label = label.trim();
    if (!site) return out;
    if (username.trim()) out.username = username.trim();
    if (clearPassword) out.password = "";
    else if (password) out.password = password;
    if (clearTotp) out.totpSecret = "";
    else if (totpSecret.trim()) out.totpSecret = totpSecret.trim();
    return out;
  };
  const pending = changes();
  const dirty = Object.keys(pending).length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.username !== undefined) {
      const ok = window.confirm(
        "A new username signs this login out: its session belongs to the old account. Continue?",
      );
      if (!ok) return;
    }
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      await updateConnection(connection.id, pending);
      setUsername("");
      setPassword("");
      setTotpSecret("");
      setClearPassword(false);
      setClearTotp(false);
      setRound((n) => n + 1);
      setSaved(true);
      await onSaved();
    } catch (caught) {
      setError(caught);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="panel stack">
      <h2>Edit</h2>
      <form className="stack" onSubmit={submit} autoComplete="off">
        <label className="field">
          <span>Label</span>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={200}
            required
          />
        </label>
        {site && (
          <>
            <p className="muted small-text">
              Stored: {connection.hint}. Saved values are never shown; leave a field blank to keep
              it.
            </p>
            <label className="field">
              <span>Username</span>
              <input
                key={`username-${round}`}
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Leave blank to keep"
                autoComplete="off"
                spellCheck={false}
                maxLength={500}
              />
            </label>
            <label className="field">
              <span>Password</span>
              <input
                key={`password-${round}`}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank to keep"
                autoComplete="new-password"
                disabled={clearPassword}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={clearPassword}
                onChange={(e) => setClearPassword(e.target.checked)}
              />
              <span>Remove the password (every sign-in then waits for you)</span>
            </label>
            <label className="field">
              <span>TOTP secret</span>
              <input
                key={`totp-${round}`}
                type="password"
                value={totpSecret}
                onChange={(e) => setTotpSecret(e.target.value)}
                placeholder="Base32 secret or otpauth:// URI; blank keeps"
                autoComplete="off"
                spellCheck={false}
                disabled={clearTotp}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={clearTotp}
                onChange={(e) => setClearTotp(e.target.checked)}
              />
              <span>Remove the TOTP secret</span>
            </label>
          </>
        )}
        {error !== null && <ErrorBox error={errorDetails(error)} title="Could not save" />}
        <div className="form-actions">
          {saved && !dirty && (
            <span className="ok-text small-text" role="status">
              Saved.
            </span>
          )}
          <button type="submit" className="primary" disabled={saving || !dirty}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
    </section>
  );
}

/** Connects the same app again: the provider's new grant replaces this connection's tokens. */
function ConnectAgain({ connection, onClose }: { connection: Connection; onClose: () => void }) {
  const apps = useOAuthApps();
  const app = apps.data?.find((candidate) => candidate.id === connection.app?.id);
  if (apps.isPending) return null;
  return (
    <ConnectDialog
      apps={app ? [app] : []}
      initialLabel={connection.label}
      reconnect={connection.id}
      note="You'll approve access again; this connection keeps its id and gets the new tokens."
      onClose={onClose}
    />
  );
}
