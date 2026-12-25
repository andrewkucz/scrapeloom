import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { SiteLayout } from "../components/SiteLayout.tsx";
import { initials, signOutAndLeave } from "../components/UserMenu.tsx";
import { authClient, type SessionUser, useSession } from "../lib/auth.ts";
import { Link } from "../lib/router.tsx";

type Status = { kind: "ok" | "error"; message: string } | null;

function StatusLine({ status }: { status: Status }) {
  if (!status) return null;
  return (
    <p
      className={status.kind === "ok" ? "form-status ok-text" : "form-status danger-text"}
      role="status"
    >
      {status.message}
    </p>
  );
}

function ProfileSection({ user }: { user: SessionUser }) {
  const { refetch } = useSession();
  const [name, setName] = useState(user.name);
  const [status, setStatus] = useState<Status>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    const { error } = await authClient.updateUser({ name: name.trim() });
    setPending(false);
    if (error) {
      setStatus({ kind: "error", message: error.message ?? "Could not save your name." });
      return;
    }
    setStatus({ kind: "ok", message: "Saved." });
    await refetch();
  };

  return (
    <section className="panel account-section">
      <h2>Profile</h2>
      <div className="account-identity">
        <span className="avatar large" aria-hidden="true">
          {initials(user)}
        </span>
        <div>
          <strong>{user.name || user.email}</strong>
          <span className="muted">{user.email}</span>
          <span className="muted small-text">
            Member since {new Date(user.createdAt).toLocaleDateString()}
          </span>
        </div>
      </div>
      <form className="account-form" onSubmit={submit}>
        <label className="field">
          <span>Name</span>
          <input
            type="text"
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Email</span>
          <input type="email" value={user.email} disabled readOnly />
          <small className="muted">
            Your email is your access-list entry, so it can't be changed here.
          </small>
        </label>
        <div className="form-actions">
          <button type="submit" className="primary" disabled={pending || name.trim() === user.name}>
            Save profile
          </button>
          <StatusLine status={status} />
        </div>
      </form>
    </section>
  );
}

function PasswordSection() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [status, setStatus] = useState<Status>(null);
  const [pending, setPending] = useState(false);
  const queryClient = useQueryClient();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next.length < 8) {
      setStatus({ kind: "error", message: "Use at least 8 characters for your new password." });
      return;
    }
    setPending(true);
    const { error } = await authClient.changePassword({
      currentPassword: current,
      newPassword: next,
      revokeOtherSessions: revokeOthers,
    });
    setPending(false);
    if (error) {
      setStatus({ kind: "error", message: error.message ?? "Could not change your password." });
      return;
    }
    setCurrent("");
    setNext("");
    setStatus({ kind: "ok", message: "Password changed." });
    await queryClient.invalidateQueries({ queryKey: ["sessions"] });
  };

  return (
    <section className="panel account-section">
      <h2>Password</h2>
      <form className="account-form" onSubmit={submit}>
        <label className="field">
          <span>Current password</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </label>
        <label className="field">
          <span>New password</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={next}
            onChange={(event) => setNext(event.target.value)}
          />
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={revokeOthers}
            onChange={(event) => setRevokeOthers(event.target.checked)}
          />
          Sign out of every other device
        </label>
        <div className="form-actions">
          <button type="submit" className="primary" disabled={pending}>
            Change password
          </button>
          <StatusLine status={status} />
        </div>
      </form>
    </section>
  );
}

function describeAgent(userAgent: string | null | undefined): string {
  if (!userAgent) return "Unknown device";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\//.test(userAgent)
      ? "Firefox"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : "Browser";
  const os = /Mac OS X/.test(userAgent)
    ? "macOS"
    : /Windows/.test(userAgent)
      ? "Windows"
      : /Android/.test(userAgent)
        ? "Android"
        : /iPhone|iPad/.test(userAgent)
          ? "iOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

function SessionsSection({ currentToken }: { currentToken: string }) {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: ["sessions"],
    queryFn: async () => {
      const { data, error } = await authClient.listSessions();
      if (error) throw new Error(error.message ?? "Could not list sessions.");
      return data;
    },
  });
  const [status, setStatus] = useState<Status>(null);

  const revokeOthers = async () => {
    const { error } = await authClient.revokeOtherSessions();
    setStatus(
      error
        ? { kind: "error", message: error.message ?? "Could not sign out other sessions." }
        : { kind: "ok", message: "Signed out of every other session." },
    );
    await queryClient.invalidateQueries({ queryKey: ["sessions"] });
  };

  const others = (sessions.data ?? []).filter((session) => session.token !== currentToken).length;

  return (
    <section className="panel account-section">
      <h2>Sessions</h2>
      {sessions.isPending ? (
        <p className="muted">Loading…</p>
      ) : sessions.isError ? (
        <p className="danger-text">{sessions.error.message}</p>
      ) : (
        <ul className="session-list">
          {sessions.data.map((session) => (
            <li key={session.id}>
              <div>
                <strong>{describeAgent(session.userAgent)}</strong>
                {session.token === currentToken ? (
                  <span className="badge">This browser</span>
                ) : null}
              </div>
              <span className="muted small-text">
                Signed in {new Date(session.createdAt).toLocaleString()}
                {session.ipAddress ? ` · ${session.ipAddress}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="form-actions">
        <button type="button" disabled={others === 0} onClick={() => void revokeOthers()}>
          Sign out other sessions
        </button>
        <button type="button" className="ghost" onClick={() => void signOutAndLeave()}>
          Sign out
        </button>
        <StatusLine status={status} />
      </div>
    </section>
  );
}

export function Account({ user, sessionToken }: { user: SessionUser; sessionToken: string }) {
  return (
    <SiteLayout minimal>
      <div className="account-page">
        <header className="account-header">
          <div>
            <h1>Account settings</h1>
            <p className="muted">Manage your profile, password and signed-in devices.</p>
          </div>
          <Link className="button" to="/app">
            Back to the workbench
          </Link>
        </header>
        <ProfileSection user={user} />
        <PasswordSection />
        <SessionsSection currentToken={sessionToken} />
      </div>
    </SiteLayout>
  );
}
