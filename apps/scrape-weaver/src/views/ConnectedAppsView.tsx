import type { CapabilityEffect, Connection } from "@scrapeloom/client";
import { type FormEvent, useMemo, useState } from "react";
import type { GrantInfo } from "../../server/connect/types.ts";
import { errorDetails } from "../api.ts";
import { ConnectionStatusBadge, Facts } from "../components/AccountBits.tsx";
import { Dialog, Empty, ErrorBox, plural } from "../components/common.tsx";
import {
  EFFECTS,
  effectLabel,
  revokeGrant,
  updateGrant,
  useGrants,
  useInvalidateGrants,
} from "../lib/connect-api.ts";
import { useConnections } from "../lib/connections-api.ts";
import { Link } from "../lib/router.tsx";
import { timeAgo } from "../lib/scrapers.ts";

const enc = encodeURIComponent;

/** Where a connection belongs: its site, or its OAuth app. */
export function connectionOwner(connection: Connection): string {
  return connection.kind === "site"
    ? `login of ${connection.site?.name ?? "a deleted site"}`
    : `${connection.app?.name ?? "deleted app"} account`;
}

/**
 * Settings › Connected apps: apps paired with this account (scoped tokens). Each can use only
 * the connections listed, up to its effect limit.
 */
export function ConnectedAppsView() {
  const grants = useGrants();
  const [editing, setEditing] = useState<GrantInfo | null>(null);

  return (
    <div className="stack">
      <div className="catalog-head">
        <div>
          <h1>Connected apps</h1>
          <p className="muted">
            Apps you allowed to use your Scrape Weaver account, from a pairing link they sent you.
            Each has its own token that can use only the connections listed here, up to its effect
            limit, and can't change your sites, OAuth apps or scrapers. Revoke one and it stops
            working at once.
          </p>
          <p className="muted small-text">
            Your own <Link to="/app/settings/tokens">API tokens</Link> are separate: they act as
            you, with everything you can reach.
          </p>
        </div>
      </div>

      {grants.isError ? (
        <ErrorBox error={errorDetails(grants.error)} title="Could not load your connected apps" />
      ) : grants.isPending ? (
        <Empty>Loading…</Empty>
      ) : grants.data.length === 0 ? (
        <Empty>
          <strong>No connected apps yet.</strong> When an app (such as scrapbook) asks to use your
          account, it sends you to a Scrape Weaver page with a code; once you allow it, it shows up
          here.
        </Empty>
      ) : (
        <div className="card-list">
          {grants.data.map((grant) => (
            <GrantCard key={grant.id} grant={grant} onEdit={() => setEditing(grant)} />
          ))}
        </div>
      )}

      {editing && <GrantConnectionsDialog grant={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function GrantCard({ grant, onEdit }: { grant: GrantInfo; onEdit: () => void }) {
  const invalidate = useInvalidateGrants();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const name = grant.client.name;

  const act = async (which: string, action: () => Promise<unknown>) => {
    setBusy(which);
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

  const revoke = () => {
    if (
      !window.confirm(
        `Revoke ${name}${grant.client.detail ? ` (${grant.client.detail})` : ""}? Its token stops working at once; to use Scrape Weaver again it has to pair again.`,
      )
    ) {
      return;
    }
    void act("revoke", () => revokeGrant(grant.id));
  };

  const setEffect = (maxEffect: CapabilityEffect) =>
    void act("effect", () => updateGrant(grant.id, { maxEffect }));

  return (
    <section className="panel stack">
      <div className="section-row">
        <h2>{name}</h2>
        <span
          className="code-pill warn"
          title="The name the app gave itself when pairing; Scrape Weaver can't check it"
        >
          not verified
        </span>
        <code className="code-pill">{grant.prefix}…</code>
        <span className="spacer" />
        <button
          type="button"
          className="small"
          aria-label={`Change the connections ${name} can use`}
          disabled={busy !== null}
          onClick={onEdit}
        >
          Change connections
        </button>
        <button
          type="button"
          className="small ghost danger-text"
          aria-label={`Revoke ${name}`}
          disabled={busy !== null}
          onClick={revoke}
        >
          {busy === "revoke" ? "Revoking…" : "Revoke"}
        </button>
      </div>
      {grant.client.detail && <p className="muted">{grant.client.detail}</p>}
      <Facts
        rows={[
          ["Approved by", grant.approvedBy.email],
          ["Paired", timeAgo(grant.createdAt)],
          ["Last used", grant.lastUsedAt ? timeAgo(grant.lastUsedAt) : "never"],
          [
            "Effect limit",
            <label className="connect-effect-select">
              <span className="sr-only">Effect limit for {name}</span>
              <select
                value={grant.maxEffect}
                disabled={busy !== null}
                onChange={(e) => setEffect(e.target.value as CapabilityEffect)}
              >
                {EFFECTS.map((effect) => (
                  <option key={effect.value} value={effect.value}>
                    {effect.label}
                  </option>
                ))}
              </select>{" "}
              <small className="muted">
                {EFFECTS.find((e) => e.value === grant.maxEffect)?.hint}
              </small>
            </label>,
          ],
          [
            "Connections",
            grant.connections.length ? (
              <ul className="grant-connections">
                {grant.connections.map((connection) => (
                  <li key={connection.id}>
                    <Link to={`/app/connections/${enc(connection.id)}`}>{connection.label}</Link>{" "}
                    <span className="muted small-text">{connectionOwner(connection)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="muted">none: it can't use anything until you add one</span>
            ),
          ],
        ]}
      />
      {busy === "effect" && <p className="muted small-text">Saving…</p>}
      {error !== null && <ErrorBox error={errorDetails(error)} title="Could not save" />}
    </section>
  );
}

/** Pick the whole list of connections an app may use. */
function GrantConnectionsDialog({ grant, onClose }: { grant: GrantInfo; onClose: () => void }) {
  const connections = useConnections();
  const invalidate = useInvalidateGrants();
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(grant.connections.map((c) => c.id)),
  );
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const all = connections.data ?? [];
    return needle
      ? all.filter((c) => `${c.label} ${connectionOwner(c)}`.toLowerCase().includes(needle))
      : all;
  }, [connections.data, filter]);

  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await updateGrant(grant.id, { connections: [...picked] });
      await invalidate();
      onClose();
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={`Connections ${grant.client.name} can use`}
      subtitle={`Effect limit: ${effectLabel(grant.maxEffect)}`}
      size="form"
      onClose={onClose}
    >
      <form className="form-stack" onSubmit={submit}>
        {connections.isError ? (
          <ErrorBox error={errorDetails(connections.error)} title="Could not load connections" />
        ) : connections.isPending ? (
          <p className="muted">Loading…</p>
        ) : connections.data.length === 0 ? (
          <p className="muted">You have no connections yet.</p>
        ) : (
          <fieldset className="connect-fieldset">
            <legend>Connections</legend>
            {connections.data.length > 8 && (
              <label className="field">
                <span className="sr-only">Filter connections</span>
                <input
                  type="search"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter…"
                />
              </label>
            )}
            {visible.map((connection) => (
              <label key={connection.id} className="check connect-pick">
                <input
                  type="checkbox"
                  checked={picked.has(connection.id)}
                  onChange={(e) => toggle(connection.id, e.target.checked)}
                />
                <span>
                  <span className="connect-pick-head">
                    <strong>{connection.label}</strong>
                    <ConnectionStatusBadge status={connection.status} />
                  </span>
                  <small className="muted">{connectionOwner(connection)}</small>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <p className="muted small-text">
          {plural(picked.size, "connection")} picked. Removing one takes effect at once: the app
          gets "not found" for it.
        </p>
        {error !== null && <ErrorBox error={errorDetails(error)} title="Could not save" />}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving || connections.isPending}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** On a connection's page: the connected apps that can use it, each removable. */
export function ConnectionGrants({ connection }: { connection: Connection }) {
  const grants = useGrants({ connection: connection.id });
  const invalidate = useInvalidateGrants();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const remove = async (grant: GrantInfo) => {
    if (!window.confirm(`Stop ${grant.client.name} from using "${connection.label}"?`)) return;
    setBusy(grant.id);
    setError(null);
    try {
      await updateGrant(grant.id, {
        connections: grant.connections.filter((c) => c.id !== connection.id).map((c) => c.id),
      });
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
        <h2>Apps that can use it</h2>
        <span className="spacer" />
        <Link to="/app/settings/connected-apps" className="small-text">
          Connected apps
        </Link>
      </div>
      {grants.isError ? (
        <ErrorBox error={errorDetails(grants.error)} title="Could not load connected apps" />
      ) : grants.isPending ? (
        <p className="muted">Loading…</p>
      ) : grants.data.length === 0 ? (
        <p className="muted">
          No connected app can use it. (Your own API tokens can use every connection.)
        </p>
      ) : (
        <ul className="grant-list">
          {grants.data.map((grant) => (
            <li key={grant.id} className="section-row">
              <div>
                <strong>{grant.client.name}</strong>{" "}
                <span className="muted small-text">
                  {grant.client.detail ? `${grant.client.detail} · ` : ""}
                  {effectLabel(grant.maxEffect).toLowerCase()} · used{" "}
                  {grant.lastUsedAt ? timeAgo(grant.lastUsedAt) : "never"}
                </span>
              </div>
              <span className="spacer" />
              <button
                type="button"
                className="small ghost danger-text"
                aria-label={`Stop ${grant.client.name} from using this connection`}
                disabled={busy !== null}
                onClick={() => void remove(grant)}
              >
                {busy === grant.id ? "Removing…" : "Remove"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error !== null && <ErrorBox error={errorDetails(error)} title="Could not remove it" />}
    </section>
  );
}
