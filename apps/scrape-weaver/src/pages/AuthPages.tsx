import { type FormEvent, type ReactNode, useState } from "react";
import { SiteLayout } from "../components/SiteLayout.tsx";
import { signIn, signUp } from "../lib/auth.ts";
import { Link, navigate, safeNext, useLocation } from "../lib/router.tsx";

const MIN_PASSWORD = 8;

function AuthCard({
  title,
  subtitle,
  notice,
  error,
  children,
  footer,
}: {
  title: string;
  subtitle: ReactNode;
  notice?: ReactNode;
  error: string | null;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <SiteLayout minimal>
      <div className="auth-page">
        <div className="auth-card">
          <header>
            <h1>{title}</h1>
            <p className="muted">{subtitle}</p>
          </header>
          {notice ? <div className="auth-notice">{notice}</div> : null}
          {error ? (
            <div className="auth-error" role="alert">
              {error}
            </div>
          ) : null}
          {children}
          <footer className="auth-footer">{footer}</footer>
        </div>
      </div>
    </SiteLayout>
  );
}

/** Carries `?next=` between the sign-in and sign-up pages. */
function withNext(path: string, next: string | null): string {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}

export function SignIn() {
  const { search } = useLocation();
  const next = search.get("next");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const notice = search.has("signedOut")
    ? "You're signed out."
    : search.has("expired")
      ? "Your session ended. Sign in again to continue."
      : next
        ? "Sign in to open the workbench."
        : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    const { error } = await signIn.email({ email: email.trim(), password });
    setPending(false);
    if (error) {
      setError(error.message ?? "Could not sign in. Check your email and password.");
      return;
    }
    navigate(safeNext(next), { replace: true });
  };

  return (
    <AuthCard
      title="Sign in"
      subtitle="Welcome back to Scrape Weaver."
      notice={notice}
      error={error}
      footer={
        <>
          New here? <Link to={withNext("/sign-up", next)}>Create an account</Link>
        </>
      }
    >
      <form className="auth-form" onSubmit={submit}>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="email"
            required
            autoFocus
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button type="submit" className="primary large" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </AuthCard>
  );
}

export function SignUp() {
  const { search } = useLocation();
  const next = search.get("next");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters for your password.`);
      return;
    }
    setPending(true);
    setError(null);
    const { error } = await signUp.email({
      name: name.trim() || email.trim().split("@")[0]!,
      email: email.trim(),
      password,
    });
    setPending(false);
    if (error) {
      setError(error.message ?? "Could not create the account.");
      return;
    }
    navigate(safeNext(next), { replace: true });
  };

  return (
    <AuthCard
      title="Create an account"
      subtitle="Scrape Weaver is invite-only."
      notice="Use the email address you were invited with. Addresses that aren't on this instance's access list can't sign up."
      error={error}
      footer={
        <>
          Already have an account? <Link to={withNext("/sign-in", next)}>Sign in</Link>
        </>
      }
    >
      <form className="auth-form" onSubmit={submit}>
        <label className="field">
          <span>
            Name <span className="muted optional">optional</span>
          </span>
          <input
            type="text"
            autoComplete="name"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <small className="muted">At least {MIN_PASSWORD} characters.</small>
        </label>
        <button type="submit" className="primary large" disabled={pending}>
          {pending ? "Creating account…" : "Create account"}
        </button>
      </form>
    </AuthCard>
  );
}
