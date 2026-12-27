import { type FormEvent, useState } from "react";
import type { SiteInfo, SiteLogin } from "../../server/sites/types.ts";
import { isoAgo } from "../lib/connections-api.ts";
import { Link } from "../lib/router.tsx";
import { createLogin, startSignIn, useInvalidateSites, useLogins } from "../lib/sites-api.ts";
import { ConnectionStatusBadge } from "./AccountBits.tsx";
import { Dialog, Empty } from "./common.tsx";
import { SiteError } from "./SiteBits.tsx";

/** The site's logins: add one, sign one in (by the steps, or by hand). */
export function SiteLogins({ site, onRun }: { site: SiteInfo; onRun: (runId: string) => void }) {
  const logins = useLogins(site.id);
  const invalidate = useInvalidateSites();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const signIn = async (login: SiteLogin, mode: "auto" | "manual") => {
    setBusy(login.id);
    setError(null);
    try {
      const run = await startSignIn(site.id, { connection: login.id, mode });
      onRun(run.id);
      await invalidate();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="panel stack">
      <div className="section-row">
        <h2>Logins</h2>
        <span className="spacer" />
        <button type="button" className="small primary" onClick={() => setAdding(true)}>
          Add a login
        </button>
      </div>
      {error !== null && <SiteError error={error} title="Could not start the sign-in" />}
      {logins.isError ? (
        <SiteError error={logins.error} title="Could not load the logins" />
      ) : logins.isPending ? (
        <p className="muted">Loading…</p>
      ) : logins.data.length === 0 ? (
        <Empty>
          No logins yet. Add the account you sign in with; the password and TOTP secret are sealed
          and only ever typed by your bridge.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="login-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Login</th>
                <th>Session</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {logins.data.map((login) => (
                <tr key={login.id}>
                  <td>
                    <ConnectionStatusBadge status={login.status} />
                  </td>
                  <td>
                    <Link
                      to={`/app/connections/${encodeURIComponent(login.id)}`}
                      className="scraper-title"
                    >
                      {login.label}
                    </Link>
                    <div className="muted small-text">{login.hint}</div>
                  </td>
                  <td className="muted small-text">
                    {login.session ? (
                      <>
                        signed in {isoAgo(login.session.authenticatedAt)}
                        {login.signInVersion !== null && ` with v${login.signInVersion}`}
                        {login.session.checkedAt && (
                          <div>checked {isoAgo(login.session.checkedAt)}</div>
                        )}
                      </>
                    ) : (
                      "not signed in"
                    )}
                  </td>
                  <td className="row-actions">
                    {login.activeRunId ? (
                      <button
                        type="button"
                        className="small"
                        onClick={() => onRun(login.activeRunId!)}
                      >
                        Watch sign-in
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="small primary"
                          disabled={busy !== null || !site.signIn}
                          title={
                            site.signIn
                              ? `Runs sign-in v${site.signIn.version} in your bridge`
                              : "No sign-in definition is in use yet: sign in by hand, or test a draft from the Sign-in section"
                          }
                          onClick={() => void signIn(login, "auto")}
                        >
                          Sign in
                        </button>{" "}
                        <button
                          type="button"
                          className="small"
                          disabled={busy !== null}
                          title={
                            site.signIn
                              ? "Opens the sign-in page in your bridge and waits for you"
                              : "Opens the start page in your bridge and waits while you sign in; that becomes the site's sign-in definition"
                          }
                          onClick={() => void signIn(login, "manual")}
                        >
                          By hand
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <AddLoginDialog site={site} onClose={() => setAdding(false)} />}
    </section>
  );
}

/** A new login. Secrets are write-only: no API ever returns them. */
export function AddLoginDialog({
  site,
  onClose,
  onAdded,
}: {
  site: SiteInfo;
  onClose: () => void;
  onAdded?: (login: SiteLogin) => void;
}) {
  const invalidate = useInvalidateSites();
  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const login = await createLogin(site.id, {
        label: label.trim(),
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(password ? { password } : {}),
        ...(totpSecret.trim() ? { totpSecret: totpSecret.trim() } : {}),
      });
      await invalidate();
      onAdded?.(login);
      onClose();
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog title="Add a login" subtitle={site.name} size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit} autoComplete="off">
        <label className="field">
          <span>Label</span>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="My account"
            maxLength={200}
            required
            autoFocus
          />
        </label>
        <label className="field">
          <span>
            Username <span className="muted">(optional)</span>
          </span>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={500}
          />
        </label>
        <label className="field">
          <span>
            Password <span className="muted">(optional)</span>
          </span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          <small className="muted">Without one, every sign-in waits for you to type it.</small>
        </label>
        <label className="field">
          <span>
            TOTP secret <span className="muted">(optional)</span>
          </span>
          <input
            type="password"
            value={totpSecret}
            onChange={(e) => setTotpSecret(e.target.value)}
            placeholder="Base32 secret or otpauth:// URI"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="muted small-text">
          Stored sealed. Only your bridge types them, and only into pages on{" "}
          {site.domains.join(", ")}.
        </p>
        {error !== null && <SiteError error={error} title="Could not add the login" />}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "Adding…" : "Add login"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
