import type { Connection, ConnectionKind } from "@scrapeloom/client";
import { useMemo, useState } from "react";
import { errorDetails } from "../api.ts";
import { ConnectionStatusBadge } from "../components/AccountBits.tsx";
import { ConnectDialog } from "../components/ConnectDialog.tsx";
import { Empty, ErrorBox, plural } from "../components/common.tsx";
import { isoAgo, useConnections, useOAuthApps } from "../lib/connections-api.ts";
import { Link, navigate, useLocation } from "../lib/router.tsx";
import { ConnectionDetailView } from "./ConnectionDetailView.tsx";

/** `/app/connections` (every connection) or `/app/connections/<id>` (one). */
export function ConnectionsView({ id }: { id: string | null }) {
  if (id) return <ConnectionDetailView id={id} />;
  return <ConnectionList />;
}

type KindFilter = ConnectionKind | null;

const KIND_LABELS: Record<ConnectionKind, string> = {
  site: "Site logins",
  oauth: "OAuth accounts",
};

function ConnectionList() {
  const { search } = useLocation();
  // The OAuth callback lands here with `?error=` when connecting failed before a connection existed.
  const callbackError = search.get("error");
  const app = search.get("app") ?? undefined;
  const connections = useConnections(app ? { app } : {});
  const apps = useOAuthApps();
  const [kind, setKind] = useState<KindFilter>(null);
  const [filter, setFilter] = useState("");
  const [connecting, setConnecting] = useState(false);

  const counts = useMemo(() => {
    const out: Record<ConnectionKind, number> = { site: 0, oauth: 0 };
    for (const connection of connections.data ?? []) out[connection.kind] += 1;
    return out;
  }, [connections.data]);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (connections.data ?? []).filter(
      (c) =>
        (!kind || c.kind === kind) &&
        (!needle ||
          c.label.toLowerCase().includes(needle) ||
          c.hint.toLowerCase().includes(needle) ||
          (c.site?.name ?? c.app?.name ?? "").toLowerCase().includes(needle)),
    );
  }, [connections.data, kind, filter]);

  const appName = app ? apps.data?.find((a) => a.id === app || a.slug === app)?.name : null;

  return (
    <div className="stack">
      <div className="catalog-head">
        <div>
          <h1>Connections</h1>
          <p className="muted">
            Accounts Scrape Weaver makes requests as: <strong>site logins</strong>, whose sessions
            come from signing in through your bridge, and <strong>OAuth accounts</strong>, connected
            with an OAuth app. Passwords, sessions and tokens stay sealed on the server.
          </p>
        </div>
        <div className="panel-actions">
          <Link to="/app/sites" className="button">
            Add a site login
          </Link>
          <button type="button" className="primary" onClick={() => setConnecting(true)}>
            Connect an OAuth account
          </button>
        </div>
      </div>

      {callbackError && (
        <ErrorBox
          error={{ name: "OAuth", code: "NOT_CONNECTED", message: callbackError }}
          title="The account wasn't connected"
        />
      )}
      {app && (
        <div className="filter-note">
          Showing accounts of <strong>{appName ?? app}</strong>.{" "}
          <Link to="/app/connections">Show all</Link>
        </div>
      )}

      {connections.isError ? (
        <ErrorBox error={errorDetails(connections.error)} title="Could not load your connections" />
      ) : connections.isPending ? (
        <Empty>Loading…</Empty>
      ) : connections.data.length === 0 ? (
        <Empty>
          <strong>No connections yet.</strong> Add a login on a <Link to="/app/sites">site</Link>'s
          page and sign in with your <Link to="/app/settings/bridge">bridge</Link>, or connect an
          account with an <Link to="/app/settings/oauth-apps">OAuth app</Link>.
        </Empty>
      ) : (
        <>
          <div className="toolbar">
            <input
              type="search"
              className="search"
              placeholder="Filter by label, site or app…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter connections"
            />
            <div className="chips" role="group" aria-label="Kind">
              <button
                type="button"
                className={kind === null ? "chip active" : "chip"}
                aria-pressed={kind === null}
                onClick={() => setKind(null)}
              >
                All <span className="chip-count">{connections.data.length}</span>
              </button>
              {(Object.keys(KIND_LABELS) as ConnectionKind[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={kind === key ? "chip active" : "chip"}
                  aria-pressed={kind === key}
                  onClick={() => setKind(kind === key ? null : key)}
                >
                  {KIND_LABELS[key]} <span className="chip-count">{counts[key]}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="table-wrap panel flush">
            <table className="scraper-table connection-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Connection</th>
                  <th>For</th>
                  <th>Stored</th>
                  <th>Last checked</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((connection) => (
                  <ConnectionRow key={connection.id} connection={connection} />
                ))}
              </tbody>
            </table>
            {visible.length === 0 && <Empty>No connection matches the filter.</Empty>}
          </div>
          <p className="muted small-text">{plural(connections.data.length, "connection")}</p>
        </>
      )}

      {connecting && <ConnectDialog apps={apps.data ?? []} onClose={() => setConnecting(false)} />}
    </div>
  );
}

function ConnectionRow({ connection }: { connection: Connection }) {
  const href = `/app/connections/${encodeURIComponent(connection.id)}`;
  return (
    <tr className="clickable" onClick={() => navigate(href)}>
      <td>
        <ConnectionStatusBadge status={connection.status} />
      </td>
      <td>
        <Link to={href} className="scraper-title" onClick={(e) => e.stopPropagation()}>
          {connection.label}
        </Link>
        <div className="muted small-text">
          {connection.kind === "site" ? "site login" : "OAuth account"}
          {connection.statusDetail && <> · {connection.statusDetail}</>}
        </div>
      </td>
      <td>
        {connection.site ? (
          <Link
            to={`/app/sites/${encodeURIComponent(connection.site.id)}`}
            onClick={(e) => e.stopPropagation()}
          >
            {connection.site.name}
          </Link>
        ) : connection.app ? (
          <span>{connection.app.name}</span>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="muted small-text">{connection.hint}</td>
      <td className="muted small-text">
        {connection.kind === "site" ? isoAgo(connection.session?.checkedAt) : "—"}
      </td>
    </tr>
  );
}
