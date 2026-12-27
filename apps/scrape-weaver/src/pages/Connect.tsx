import type { CapabilityEffect, Connection, OAuthApp } from "@scrapeloom/client";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ConnectPage, ConnectPageWant } from "../../server/connect/types.ts";
import { ApiError, errorDetails } from "../api.ts";
import { ConnectionStatusBadge, Notice } from "../components/AccountBits.tsx";
import { ConnectDialog } from "../components/ConnectDialog.tsx";
import { CreateSiteDialog } from "../components/CreateSiteDialog.tsx";
import { Empty, ErrorBox, plural } from "../components/common.tsx";
import { OAuthAppDialog } from "../components/OAuthAppDialog.tsx";
import { AddLoginDialog } from "../components/SiteLogins.tsx";
import { SiteLayout } from "../components/SiteLayout.tsx";
import { SiteRunPanel } from "../components/SiteRunPanel.tsx";
import { type SessionUser, signOut } from "../lib/auth.ts";
import {
  approveConnect,
  declineConnect,
  EFFECTS,
  isSettledStatus,
  startConnectOAuth,
  startConnectSignIn,
  useConnectPage,
} from "../lib/connect-api.ts";
import {
  oauthCallbackUrl,
  useInvalidateConnections,
  useOAuthApps,
} from "../lib/connections-api.ts";
import { Link, navigate, useLocation } from "../lib/router.tsx";
import { timeAgo } from "../lib/scrapers.ts";
import { hostOf, startSignIn, useSite, useSites } from "../lib/sites-api.ts";

type OAuthWant = Extract<ConnectPageWant, { kind: "oauth" }>;
type SiteWant = Extract<ConnectPageWant, { kind: "site" }>;

const enc = encodeURIComponent;
const connectPath = (id: string) => `/connect/${enc(id)}`;

/** Re-renders every `ms`, for relative times that move ("expires in 8 min"). */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** Signed out: what this page is, and a way to sign in and come back. */
export function ConnectSignedOut({ id }: { id: string }) {
  const next = connectPath(id) + window.location.search;
  return (
    <SiteLayout minimal>
      <div className="account-page connect-page">
        <section className="panel account-section">
          <h1>Sign in to continue</h1>
          <p>
            An app sent you here to connect it to your Scrape Weaver account, or to use one of your
            connections. Sign in to see what it asks for; nothing happens until you allow it.
          </p>
          <div className="form-actions">
            <Link className="button primary" to={`/sign-in?next=${enc(next)}`}>
              Sign in
            </Link>
          </div>
        </section>
      </div>
    </SiteLayout>
  );
}

/**
 * `/connect/:id`: where an app sends the person to pair with Scrape Weaver, pick or add
 * connections, or sign one in again. Everything the person types (passwords, client secrets)
 * stays on Scrape Weaver's pages; the app only learns the outcome by polling the session.
 */
export function ConnectPageView({ id, user }: { id: string; user: SessionUser }) {
  const { pathname, search } = useLocation();
  const page = useConnectPage(id);
  // The OAuth callback comes back with `?connection=<id>` or `?error=<message>`: read once, then
  // clear them so a reload doesn't show them again.
  const [returned, setReturned] = useState(() => ({
    connection: search.get("connection"),
    error: search.get("error"),
  }));
  const hasReturnParams = search.has("connection") || search.has("error");
  useEffect(() => {
    if (hasReturnParams) navigate(pathname, { replace: true });
  }, [hasReturnParams, pathname]);

  // Once a request this tab was working on settles, try to close the tab (browsers allow it for
  // tabs an app opened). The page says to go back either way.
  // Coming back from the provider counts: the person started that flow from this tab.
  const sawOpen = useRef(returned.connection !== null);
  const data = page.data;
  useEffect(() => {
    if (!data) return undefined;
    if (!isSettledStatus(data.status)) {
      if (data.mayAct) sawOpen.current = true;
      return undefined;
    }
    if (!sawOpen.current || (data.status !== "completed" && data.status !== "declined")) {
      return undefined;
    }
    const timer = setTimeout(() => window.close(), 2_500);
    return () => clearTimeout(timer);
  }, [data]);

  let body: ReactNode;
  if (page.isPending) body = <Empty>Loading…</Empty>;
  else if (page.isError) body = <LoadError error={page.error} />;
  else {
    body = (
      <ConnectBody
        page={page.data}
        user={user}
        returned={returned}
        onDismissReturned={() => setReturned({ connection: null, error: null })}
      />
    );
  }
  return (
    <SiteLayout minimal>
      <div className="account-page connect-page">{body}</div>
    </SiteLayout>
  );
}

function LoadError({ error }: { error: unknown }) {
  if (error instanceof ApiError && error.details.code === "NOT_FOUND") {
    return (
      <section className="panel account-section">
        <h1>This link doesn't work any more</h1>
        <p>
          The request it was for is gone: it finished or expired a while ago, or the link is
          mistyped. Start again from the app that sent you here.
        </p>
        <div className="form-actions">
          <Link className="button" to="/app">
            Open the workbench
          </Link>
        </div>
      </section>
    );
  }
  return <ErrorBox error={errorDetails(error)} title="Could not open this request" />;
}

function ConnectBody({
  page,
  user,
  returned,
  onDismissReturned,
}: {
  page: ConnectPage;
  user: SessionUser;
  returned: { connection: string | null; error: string | null };
  onDismissReturned: () => void;
}) {
  if (page.refusal === "other-account") return <OtherAccount page={page} user={user} />;
  const settled = isSettledStatus(page.status);
  const added = returned.connection
    ? page.candidates.find((c) => c.id === returned.connection)
    : undefined;
  return (
    <>
      <ConnectHeader page={page} user={user} />
      {!settled && returned.error && (
        <div className="warning-box connect-returned" role="alert">
          <div>
            <strong>The account wasn't connected.</strong> {returned.error}
          </div>
          <button type="button" className="ghost small" onClick={onDismissReturned}>
            Dismiss
          </button>
        </div>
      )}
      {!settled && added && (
        <Notice onDismiss={onDismissReturned}>
          <strong>Connected.</strong> "{added.label}" is saved and selected below.
        </Notice>
      )}
      {settled ? <Settled page={page} /> : <Ask page={page} />}
    </>
  );
}

// ---- Header ----------------------------------------------------------------------

function askLine(page: ConnectPage): string {
  const want = page.want;
  const pairing = page.kind === "pair" ? "wants to use your Scrape Weaver account" : null;
  const what =
    want?.kind === "oauth"
      ? `asks for ${want.app?.name ?? want.suggest?.name ?? "OAuth"} accounts`
      : want?.kind === "site"
        ? `asks for logins of ${want.site?.name ?? want.suggest?.name ?? "a website"}`
        : want?.kind === "repair"
          ? want.connection.kind === "oauth"
            ? `asks you to authorize "${want.connection.label}" again`
            : `asks you to sign "${want.connection.label}" in again`
          : null;
  if (pairing && what) return `${pairing}, and ${what}`;
  return pairing ?? what ?? "sent this request";
}

function ConnectHeader({ page, user }: { page: ConnectPage; user: SessionUser }) {
  const now = useNow(30_000);
  const settled = isSettledStatus(page.status);
  return (
    <header className="panel connect-head">
      <div className="connect-client">
        <div className="section-row">
          <h1>{page.client.name}</h1>
          <span
            className="code-pill warn"
            title="Scrape Weaver can't check who the app is: this is the name it gave itself"
          >
            not verified
          </span>
        </div>
        {page.client.detail && <span className="muted">{page.client.detail}</span>}
        <p>{askLine(page)}.</p>
      </div>
      {!settled && (
        <div className="connect-code" role="group" aria-label="Request code">
          <span className="muted small-text">Code</span>
          <strong className="connect-code-value">{page.code}</strong>
          <span className="muted small-text">
            Check this matches the code shown in {page.client.name}. If it doesn't, or you didn't
            start this, deny it.
          </span>
        </div>
      )}
      <p className="muted small-text">
        You're signed in as <strong>{user.email}</strong>.
        {!settled && now < page.expiresAt && ` This request expires ${timeAgo(page.expiresAt)}.`}
      </p>
    </header>
  );
}

function OtherAccount({ page, user }: { page: ConnectPage; user: SessionUser }) {
  const [busy, setBusy] = useState(false);
  const switchAccount = async () => {
    setBusy(true);
    await signOut().catch(() => {});
    navigate(`/sign-in?next=${enc(connectPath(page.id))}`, { replace: true });
  };
  return (
    <section className="panel account-section" role="alert">
      <h1>This request belongs to another account</h1>
      <p>
        It was made for another Scrape Weaver account (or someone else already approved it), so it
        can't be used as <strong>{user.email}</strong>. Sign in as the account the app is connected
        to, or start again from the app.
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void switchAccount()}
        >
          Sign in as another account
        </button>
        <Link className="button ghost" to="/app">
          Open the workbench
        </Link>
      </div>
    </section>
  );
}

// ---- Asking ----------------------------------------------------------------------

function Ask({ page }: { page: ConnectPage }) {
  const want = page.want;
  if (want?.kind === "repair") {
    return want.connection.kind === "oauth" ? (
      <OAuthRepair page={page} connection={want.connection} />
    ) : (
      <SiteRepair page={page} connection={want.connection} />
    );
  }
  if (page.kind === "repair") {
    return (
      <section className="panel account-section">
        <h2>The connection is gone</h2>
        <p>The connection this request asks to repair was deleted. Deny it, then start again.</p>
        <Decision page={page} />
      </section>
    );
  }
  if (want?.kind === "oauth") return <OAuthAsk page={page} want={want} />;
  if (want?.kind === "site") return <SiteAsk page={page} want={want} />;
  return <PairAsk page={page} />;
}

/** Approve or decline, then show the settled session at once. */
function useDecision(id: string) {
  const client = useQueryClient();
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = async (which: "allow" | "deny", action: () => Promise<ConnectPage>) => {
    setBusy(which);
    setError(null);
    try {
      client.setQueryData(["connect-session", id], await action());
      await client.invalidateQueries({ queryKey: ["grants"] });
    } catch (caught) {
      setError(caught);
      await client.invalidateQueries({ queryKey: ["connect-session", id] });
    } finally {
      setBusy(null);
    }
  };
  return {
    busy,
    error,
    allow: (connections: string[], maxEffect?: CapabilityEffect) =>
      run("allow", () => approveConnect(id, { connections, ...(maxEffect ? { maxEffect } : {}) })),
    deny: () => run("deny", () => declineConnect(id)),
  };
}

/** Allow / Deny, with the code and the unverified name right next to them. */
function Decision({
  page,
  onAllow,
  canAllow = false,
  allowLabel = "Allow",
  hint,
}: {
  page: ConnectPage;
  onAllow?: (decision: ReturnType<typeof useDecision>) => void;
  canAllow?: boolean;
  allowLabel?: string;
  hint?: ReactNode;
}) {
  const decision = useDecision(page.id);
  return (
    <div className="stack connect-decision">
      {decision.error !== null && (
        <ErrorBox error={errorDetails(decision.error)} title="Could not finish" />
      )}
      <div className="form-actions">
        {onAllow && (
          <button
            type="button"
            className="primary"
            disabled={!canAllow || decision.busy !== null}
            onClick={() => onAllow(decision)}
          >
            {decision.busy === "allow" ? "Allowing…" : allowLabel}
          </button>
        )}
        <button
          type="button"
          className="ghost"
          disabled={decision.busy !== null}
          onClick={() => void decision.deny()}
        >
          {decision.busy === "deny" ? "Denying…" : "Deny"}
        </button>
        <span className="muted small-text">
          {page.client.name} (not verified) · code <strong>{page.code}</strong>
        </span>
      </div>
      {hint && <p className="muted small-text">{hint}</p>}
    </div>
  );
}

function EffectChoice({
  value,
  asked,
  client,
  onChange,
}: {
  value: CapabilityEffect;
  asked: CapabilityEffect;
  client: string;
  onChange: (effect: CapabilityEffect) => void;
}) {
  const name = useId();
  return (
    <fieldset className="connect-fieldset">
      <legend>What {client} may do</legend>
      {EFFECTS.map((effect) => (
        <label key={effect.value} className="check">
          <input
            type="radio"
            name={name}
            value={effect.value}
            checked={value === effect.value}
            onChange={() => onChange(effect.value)}
          />
          <span>
            <strong>
              {effect.label}
              {effect.value === asked && (
                <span className="muted small-text"> · what it asked for</span>
              )}
            </strong>
            <small className="muted">{effect.hint}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

const PAIRING_POINTS = (client: string) => [
  `${client} gets its own token. It can use only the connections you allow it, and run capabilities of their sites.`,
  "It can ask you for more (or to sign one in again), always on a Scrape Weaver page like this one.",
  "It never sees your passwords, and can't change your sites, OAuth apps, scrapers or tokens.",
];

function PairAsk({ page }: { page: ConnectPage }) {
  const [effect, setEffect] = useState<CapabilityEffect>(page.maxEffect);
  return (
    <section className="panel account-section">
      <h2>Allow {page.client.name} to use your Scrape Weaver account?</h2>
      <ul className="connect-points">
        {PAIRING_POINTS(page.client.name).map((point) => (
          <li key={point}>{point}</li>
        ))}
        <li>
          You can change or revoke it at any time in{" "}
          <Link to="/app/settings/connected-apps">Settings › Connected apps</Link>.
        </li>
      </ul>
      <EffectChoice
        value={effect}
        asked={page.maxEffect}
        client={page.client.name}
        onChange={setEffect}
      />
      <Decision
        page={page}
        canAllow
        onAllow={(decision) => void decision.allow([], effect)}
        hint="Allowing gives the app a token now; it collects it the next time it checks."
      />
    </section>
  );
}

/** The picked ids; connections added during the session (new OAuth accounts) join it. */
function usePicked(added: string[]) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(added));
  const seen = useRef(new Set(added));
  useEffect(() => {
    const fresh = added.filter((id) => !seen.current.has(id));
    if (!fresh.length) return;
    for (const id of fresh) seen.current.add(id);
    setPicked((prev) => new Set([...prev, ...fresh]));
  }, [added]);
  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return { picked, toggle };
}

function grantCopy(page: ConnectPage, what: string): string {
  return page.grants
    ? `${page.client.name} will be able to use the ${what} you pick here, and nothing else of yours.`
    : `${page.client.name} uses your personal API token, which can already use every connection; it will use the ${what} you pick here.`;
}

/** A connection to tick, with optional actions beside it. */
function PickRow({
  connection,
  checked,
  onToggle,
  detail,
  children,
}: {
  connection: Connection;
  checked: boolean;
  onToggle: (on: boolean) => void;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="connect-pick">
      <label className="check">
        <input type="checkbox" checked={checked} onChange={(e) => onToggle(e.target.checked)} />
        <span>
          <span className="connect-pick-head">
            <strong>{connection.label}</strong>
            <ConnectionStatusBadge status={connection.status} />
          </span>
          <small className="muted">{detail ?? connection.hint}</small>
        </span>
      </label>
      {children && <div className="row-actions">{children}</div>}
    </div>
  );
}

function OAuthAsk({ page, want }: { page: ConnectPage; want: OAuthWant }) {
  const apps = useOAuthApps();
  const invalidate = useInvalidateConnections();
  const { picked, toggle } = usePicked(page.added);
  const [effect, setEffect] = useState<CapabilityEffect>(page.maxEffect);
  const [appId, setAppId] = useState<string | null>(want.app?.id ?? null);
  const [adding, setAdding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const client = page.client.name;

  // Choose an app for the person: the one an account added here is of, else one matching what
  // the app suggested, else the only one (when nothing was suggested).
  useEffect(() => {
    if (appId || !apps.data) return;
    const fromAdded = page.candidates.find((c) => page.added.includes(c.id))?.app?.id;
    const suggested = want.suggest
      ? apps.data.find((a) => a.authorizationUrl === want.suggest!.authorizationUrl)?.id
      : undefined;
    const only = !want.suggest && apps.data.length === 1 ? apps.data[0]!.id : undefined;
    const next = fromAdded ?? suggested ?? only;
    if (next) setAppId(next);
  }, [appId, apps.data, page.added, page.candidates, want.suggest]);

  const app: OAuthApp | undefined = apps.data?.find((a) => a.id === appId);
  const accounts = useMemo(
    () => (appId ? page.candidates.filter((c) => c.app?.id === appId) : []),
    [appId, page.candidates],
  );
  const chosen = accounts.filter((c) => picked.has(c.id)).map((c) => c.id);
  const appName = want.app?.name ?? app?.name ?? want.suggest?.name ?? "OAuth";

  return (
    <section className="panel account-section">
      <h2>Choose the {appName} accounts</h2>
      <p className="muted">{grantCopy(page, "accounts")}</p>

      <div className="connect-step stack">
        <h3>OAuth app</h3>
        {want.app ? (
          <p>
            {want.app.name}
            {!app && apps.isPending && <span className="muted"> (loading…)</span>}
          </p>
        ) : apps.isError ? (
          <ErrorBox error={errorDetails(apps.error)} title="Could not load your OAuth apps" />
        ) : apps.isPending ? (
          <p className="muted">Loading…</p>
        ) : (
          <>
            {apps.data.length > 0 ? (
              <label className="field">
                <span>Connect with</span>
                <select value={appId ?? ""} onChange={(e) => setAppId(e.target.value || null)}>
                  <option value="">Choose an OAuth app…</option>
                  {apps.data.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="muted">
                You have no OAuth apps yet. An OAuth app is the client you register with the
                provider; accounts are connected with it.
              </p>
            )}
            <div>
              <button type="button" className="small" onClick={() => setAdding(true)}>
                {want.suggest ? `Add an OAuth app for ${want.suggest.name}` : "Add an OAuth app"}
              </button>
            </div>
          </>
        )}
      </div>

      {appId && (
        <fieldset className="connect-fieldset">
          <legend>Accounts</legend>
          {accounts.length === 0 ? (
            <p className="muted">No {appName} accounts yet: connect one.</p>
          ) : (
            accounts.map((connection) => (
              <PickRow
                key={connection.id}
                connection={connection}
                checked={picked.has(connection.id)}
                onToggle={(on) => toggle(connection.id, on)}
              />
            ))
          )}
          {app && (
            <div>
              <button type="button" className="small" onClick={() => setConnecting(true)}>
                Connect a new {app.name} account
              </button>
            </div>
          )}
        </fieldset>
      )}

      {page.kind === "pair" && (
        <EffectChoice value={effect} asked={page.maxEffect} client={client} onChange={setEffect} />
      )}

      <Decision
        page={page}
        canAllow={chosen.length > 0}
        allowLabel={chosen.length > 1 ? `Allow ${chosen.length} accounts` : "Allow"}
        onAllow={(decision) =>
          void decision.allow(chosen, page.kind === "pair" ? effect : undefined)
        }
      />

      {adding && (
        <OAuthAppDialog
          app={null}
          suggest={want.suggest}
          note={
            <>
              {want.suggest && `${client} suggested these settings: check them. `}Register{" "}
              <code>{oauthCallbackUrl()}</code> as the redirect URI with the provider, then enter
              its client ID and secret here. The secret stays in Scrape Weaver; {client} never sees
              it.
            </>
          }
          onClose={() => setAdding(false)}
          onSaved={async (saved) => {
            await invalidate();
            setAppId(saved.id);
            setAdding(false);
          }}
        />
      )}
      {connecting && app && (
        <ConnectDialog
          apps={[app]}
          initialLabel={want.label ?? ""}
          note="You'll come back to this page to allow it."
          start={(chosenApp, label) => startConnectOAuth(page.id, { app: chosenApp.id, label })}
          onClose={() => setConnecting(false)}
        />
      )}
    </section>
  );
}

function SiteAsk({ page, want }: { page: ConnectPage; want: SiteWant }) {
  const sites = useSites();
  const { picked, toggle } = usePicked(page.added);
  const [effect, setEffect] = useState<CapabilityEffect>(page.maxEffect);
  const [siteId, setSiteId] = useState<string | null>(want.site?.id ?? null);
  const [creating, setCreating] = useState(false);
  const client = page.client.name;

  // Choose the site for the person when the suggestion matches one of theirs.
  useEffect(() => {
    if (siteId || !sites.data) return;
    const suggest = want.suggest;
    const match = suggest
      ? (sites.data.find((s) => s.startUrl === suggest.startUrl) ??
        sites.data.find((s) => hostOf(s.startUrl) === hostOf(suggest.startUrl)))
      : sites.data.length === 1
        ? sites.data[0]
        : undefined;
    if (match) setSiteId(match.id);
  }, [siteId, sites.data, want.suggest]);

  const logins = useMemo(
    () => (siteId ? page.candidates.filter((c) => c.site?.id === siteId) : []),
    [siteId, page.candidates],
  );
  const chosen = logins.filter((c) => picked.has(c.id)).map((c) => c.id);
  const siteName =
    want.site?.name ??
    sites.data?.find((s) => s.id === siteId)?.name ??
    want.suggest?.name ??
    "the site";

  return (
    <section className="panel account-section">
      <h2>Choose the logins of {siteName}</h2>
      <p className="muted">
        {grantCopy(page, "logins")} Passwords are typed here and only ever by your bridge, never by{" "}
        {client}.
      </p>

      {!want.site && (
        <div className="connect-step stack">
          <h3>Website</h3>
          {sites.isError ? (
            <ErrorBox error={errorDetails(sites.error)} title="Could not load your sites" />
          ) : sites.isPending ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
              {sites.data.length > 0 ? (
                <label className="field">
                  <span>Site</span>
                  <select value={siteId ?? ""} onChange={(e) => setSiteId(e.target.value || null)}>
                    <option value="">Choose a site…</option>
                    {sites.data.map((site) => (
                      <option key={site.id} value={site.id}>
                        {site.name} ({hostOf(site.startUrl)})
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="muted">You have no sites yet.</p>
              )}
              <div>
                <button type="button" className="small" onClick={() => setCreating(true)}>
                  {want.suggest ? `Add ${want.suggest.name} as a site` : "Add a site"}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {siteId && (
        <SiteLoginPicks
          page={page}
          siteId={siteId}
          logins={logins}
          picked={picked}
          toggle={toggle}
        />
      )}

      {page.kind === "pair" && (
        <EffectChoice value={effect} asked={page.maxEffect} client={client} onChange={setEffect} />
      )}

      <Decision
        page={page}
        canAllow={chosen.length > 0}
        allowLabel={chosen.length > 1 ? `Allow ${chosen.length} logins` : "Allow"}
        onAllow={(decision) =>
          void decision.allow(chosen, page.kind === "pair" ? effect : undefined)
        }
        hint="A login doesn't have to be signed in to allow it, but the app can't use it until it is."
      />

      {creating && (
        <CreateSiteDialog
          initial={want.suggest}
          note={want.suggest ? `${client} suggested this name and start page: check them.` : null}
          onClose={() => setCreating(false)}
          onCreated={(site) => {
            setSiteId(site.id);
            setCreating(false);
          }}
        />
      )}
    </section>
  );
}

/** A site's logins to tick: add one, or sign one in through the bridge, without leaving. */
function SiteLoginPicks({
  page,
  siteId,
  logins,
  picked,
  toggle,
}: {
  page: ConnectPage;
  siteId: string;
  logins: Connection[];
  picked: Set<string>;
  toggle: (id: string, on: boolean) => void;
}) {
  const site = useSite(siteId);
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refreshPage = () => client.invalidateQueries({ queryKey: ["connect-session", page.id] });

  const signIn = async (login: Connection, mode: "auto" | "manual") => {
    setBusy(login.id);
    setError(null);
    try {
      const run = await startSignIn(siteId, { connection: login.id, mode });
      setRunId(run.id);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const info = site.data;
  return (
    <fieldset className="connect-fieldset">
      <legend>Logins</legend>
      {site.isError && (
        <ErrorBox error={errorDetails(site.error)} title="Could not load the site" />
      )}
      {logins.length === 0 ? (
        <p className="muted">No logins of this site yet: add the account you sign in with.</p>
      ) : (
        logins.map((login) => (
          <PickRow
            key={login.id}
            connection={login}
            checked={picked.has(login.id)}
            onToggle={(on) => toggle(login.id, on)}
            detail={
              <>
                {login.hint}
                {login.session
                  ? ` · signed in ${timeAgo(Date.parse(login.session.authenticatedAt))}`
                  : " · not signed in"}
              </>
            }
          >
            <button
              type="button"
              className="small"
              disabled={busy !== null || !info?.signIn}
              title={
                info?.signIn
                  ? `Runs sign-in v${info.signIn.version} in your bridge`
                  : "No sign-in definition is in use yet: sign in by hand"
              }
              onClick={() => void signIn(login, "auto")}
            >
              Sign in
            </button>
            <button
              type="button"
              className="small ghost"
              disabled={busy !== null || !info}
              title="Opens the sign-in page in your bridge and waits for you"
              onClick={() => void signIn(login, "manual")}
            >
              By hand
            </button>
          </PickRow>
        ))
      )}
      <div>
        <button type="button" className="small" disabled={!info} onClick={() => setAdding(true)}>
          Add a login
        </button>
      </div>
      {error !== null && (
        <ErrorBox error={errorDetails(error)} title="Could not start the sign-in" />
      )}
      {runId && (
        <SiteRunPanel
          siteId={siteId}
          runId={runId}
          onClose={() => {
            setRunId(null);
            void refreshPage();
          }}
        />
      )}
      {adding && info && (
        <AddLoginDialog
          site={info}
          onClose={() => setAdding(false)}
          onAdded={(login) => {
            toggle(login.id, true);
            void refreshPage();
          }}
        />
      )}
    </fieldset>
  );
}

// ---- Repairs -----------------------------------------------------------------------

function OAuthRepair({ page, connection }: { page: ConnectPage; connection: Connection }) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const authorize = async () => {
    setStarting(true);
    setError(null);
    try {
      const { url } = await startConnectOAuth(page.id, { connection: connection.id });
      window.location.assign(url);
    } catch (caught) {
      setError(caught);
      setStarting(false);
    }
  };
  return (
    <section className="panel account-section">
      <h2>Authorize "{connection.label}" again</h2>
      <div className="connect-pick-head">
        <span>
          {connection.app?.name ?? "OAuth"} account · {connection.hint}
        </span>
        <ConnectionStatusBadge status={connection.status} />
      </div>
      {connection.statusDetail && <p className="muted">{connection.statusDetail}</p>}
      <p className="muted small-text">
        You'll go to the provider to approve access, then come back here. The account keeps its id,
        so the apps that use it keep working.
      </p>
      {error !== null && <ErrorBox error={errorDetails(error)} title="Could not start" />}
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={starting}
          onClick={() => void authorize()}
        >
          {starting ? "Opening the provider…" : "Authorize again"}
        </button>
      </div>
      <Decision page={page} />
    </section>
  );
}

function SiteRepair({ page, connection }: { page: ConnectPage; connection: Connection }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showRun, setShowRun] = useState(true);

  const retry = async (mode?: "manual") => {
    setBusy(true);
    setError(null);
    try {
      const next = await startConnectSignIn(page.id, mode ? { mode } : {});
      client.setQueryData(["connect-session", page.id], next);
      setShowRun(true);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const bridge = page.waitingFor === "bridge";
  // Waiting without a run: the sign-in couldn't start, and `waitingFor` says why.
  const couldNotStart = page.status === "waiting" && !bridge && !page.run;
  return (
    <section className="panel account-section">
      <h2>Sign "{connection.label}" in again</h2>
      <p className="muted">
        {connection.site?.name ?? "The site"} · {connection.hint}. Your bridge signs in; you're only
        needed for a CAPTCHA, a code, or to confirm.
      </p>

      {bridge ? (
        <div className="warning-box" role="status">
          <strong>Your bridge isn't connected.</strong> Start it on your computer (see{" "}
          <Link to="/app/settings/bridge">Settings › Bridge</Link>), then try again.
        </div>
      ) : couldNotStart ? (
        <div className="warning-box" role="status">
          <strong>The sign-in couldn't start.</strong> {page.waitingFor}
        </div>
      ) : page.status === "working" ? (
        <p role="status">Signing in…</p>
      ) : page.status === "waiting" ? (
        <p role="status" className="warn-text">
          The sign-in needs you
          {page.waitingFor && page.waitingFor !== "you" ? `: ${page.waitingFor}` : ""}. Use the
          panel below.
        </p>
      ) : (
        <p className="muted">The sign-in hasn't started.</p>
      )}
      {page.error && <p className="danger-text">{page.error}</p>}
      {error !== null && (
        <ErrorBox error={errorDetails(error)} title="Could not start the sign-in" />
      )}

      {page.run &&
        (showRun ? (
          <SiteRunPanel
            siteId={page.run.siteId}
            runId={page.run.id}
            onClose={() => setShowRun(false)}
          />
        ) : (
          <div>
            <button type="button" className="small" onClick={() => setShowRun(true)}>
              Show the sign-in
            </button>
          </div>
        ))}

      <div className="form-actions">
        {(bridge || couldNotStart || page.status === "pending") && (
          <button type="button" className="primary" disabled={busy} onClick={() => void retry()}>
            {busy ? "Starting…" : "Try again"}
          </button>
        )}
        {!bridge && (
          <button type="button" disabled={busy} onClick={() => void retry("manual")}>
            Sign in by hand{page.run ? " instead" : ""}
          </button>
        )}
      </div>
      <Decision page={page} />
    </section>
  );
}

// ---- Settled -----------------------------------------------------------------------

function ConnectionList({ connections }: { connections: Connection[] }) {
  if (!connections.length) return null;
  return (
    <ul className="connect-done-list">
      {connections.map((c) => (
        <li key={c.id}>
          <Link to={`/app/connections/${enc(c.id)}`}>{c.label}</Link>{" "}
          <span className="muted small-text">
            {c.kind === "site"
              ? `login of ${c.site?.name ?? "a site"}`
              : `${c.app?.name ?? "OAuth"} account`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Settled({ page }: { page: ConnectPage }) {
  const client = page.client.name;
  const back = <p>You can close this tab and go back to {client}.</p>;
  switch (page.status) {
    case "completed":
      return (
        <section className="panel account-section" role="status">
          <h2 className="ok-text">Done</h2>
          <p>
            {page.kind === "pair"
              ? `${client} is connected to your Scrape Weaver account.`
              : page.kind === "repair"
                ? `${page.connections[0]?.label ?? "The connection"} works again.`
                : page.grants
                  ? `${client} can now use ${plural(page.connections.length, "connection")}.`
                  : `${client} will use ${plural(page.connections.length, "connection")}.`}
          </p>
          <ConnectionList connections={page.connections} />
          {page.approvedBy && (
            <p className="muted small-text">Approved by {page.approvedBy.email}.</p>
          )}
          {back}
          {page.grants && (
            <p className="muted small-text">
              See, change or revoke what it can use in{" "}
              <Link to="/app/settings/connected-apps">Settings › Connected apps</Link>.
            </p>
          )}
        </section>
      );
    case "declined":
      return (
        <section className="panel account-section" role="status">
          <h2>You denied this request</h2>
          <p className="muted">{client} got nothing from it.</p>
          {back}
        </section>
      );
    case "failed":
      return (
        <section className="panel account-section" role="status">
          <h2 className="danger-text">This request failed</h2>
          {page.error && <p>{page.error}</p>}
          <p>Start again from {client}.</p>
        </section>
      );
    case "expired":
      return (
        <section className="panel account-section" role="status">
          <h2>This request expired</h2>
          <p>Nothing was allowed. Start again from {client}.</p>
        </section>
      );
    case "cancelled":
      return (
        <section className="panel account-section" role="status">
          <h2>{client} cancelled this request</h2>
          <p className="muted">Nothing was allowed. You can close this tab.</p>
        </section>
      );
    default:
      return null;
  }
}
