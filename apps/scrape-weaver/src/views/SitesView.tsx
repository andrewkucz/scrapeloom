import { useMemo, useState } from "react";
import type { SiteInfo } from "../../server/sites/types.ts";
import { Empty, plural } from "../components/common.tsx";
import { CreateSiteDialog } from "../components/CreateSiteDialog.tsx";
import { RunStatusBadge, SiteError } from "../components/SiteBits.tsx";
import { useAi } from "../lib/ai.ts";
import { Link, navigate } from "../lib/router.tsx";
import { timeAgo } from "../lib/scrapers.ts";
import { runLabel, useSites } from "../lib/sites-api.ts";
import { SiteDetailView } from "./SiteDetailView.tsx";

/** `/app/sites` (every site) or `/app/sites/<id>` (one site). */
export function SitesView({ id }: { id: string | null }) {
  if (id) return <SiteDetailView id={id} />;
  return <SiteList />;
}

function SiteList() {
  const sites = useSites();
  const { enabled: aiEnabled } = useAi();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("");

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (sites.data ?? []).filter(
      (s) =>
        !needle ||
        s.name.toLowerCase().includes(needle) ||
        s.slug.includes(needle) ||
        s.domains.some((d) => d.includes(needle)),
    );
  }, [sites.data, filter]);

  return (
    <div className="stack">
      <div className="catalog-head">
        <div>
          <h1>Sites</h1>
          <p className="muted">
            A site is a website you sign in to. Scrape Weaver learns how to sign in (your bridge
            does the signing in, on your computer), keeps each login's session sealed, and turns
            what you do on the site into tested capabilities that run as your logins, over the API.
          </p>
        </div>
        <div className="panel-actions">
          <button type="button" className="primary" onClick={() => setCreating(true)}>
            Add a site
          </button>
        </div>
      </div>

      {sites.isError ? (
        <SiteError error={sites.error} title="Could not load your sites" />
      ) : sites.isPending ? (
        <Empty>Loading…</Empty>
      ) : sites.data.length === 0 ? (
        <Empty>
          <strong>No sites yet.</strong> Add one with its start page; then inspect it with your{" "}
          <Link to="/app/settings/bridge">bridge</Link> to draft a sign-in
          {aiEnabled && " with AI"}.
        </Empty>
      ) : (
        <>
          <div className="toolbar">
            <input
              type="search"
              className="search"
              placeholder="Filter by name or domain…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter sites"
            />
          </div>
          <div className="table-wrap panel flush">
            <table className="scraper-table site-table">
              <thead>
                <tr>
                  <th>Site</th>
                  <th>Sign-in</th>
                  <th>Logins</th>
                  <th>Capabilities</th>
                  <th>Last run</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((site) => (
                  <SiteRow key={site.id} site={site} />
                ))}
              </tbody>
            </table>
            {visible.length === 0 && <Empty>No site matches the filter.</Empty>}
          </div>
          <p className="muted small-text">{plural(sites.data.length, "site")}</p>
        </>
      )}

      {creating && (
        <CreateSiteDialog
          onClose={() => setCreating(false)}
          onCreated={(site) => navigate(`/app/sites/${encodeURIComponent(site.id)}`)}
        />
      )}
    </div>
  );
}

function SiteRow({ site }: { site: SiteInfo }) {
  const href = `/app/sites/${encodeURIComponent(site.id)}`;
  const { authenticated, expired, error } = site.sessions;
  return (
    <tr className="clickable" onClick={() => navigate(href)}>
      <td>
        <Link to={href} className="scraper-title" onClick={(e) => e.stopPropagation()}>
          {site.name}
        </Link>
        <div className="muted small-text">{site.domains.join(", ")}</div>
      </td>
      <td>
        {site.signIn ? (
          <span className="code-pill ok">
            v{site.signIn.version} · {site.signIn.strategy}
          </span>
        ) : site.signInVersions > 0 ? (
          <span
            className="code-pill warn"
            title="Drafts exist; none has been tested and made active"
          >
            {plural(site.signInVersions, "draft")}
          </span>
        ) : (
          <span className="muted small-text">none yet</span>
        )}
      </td>
      <td className="small-text">
        {site.connections.total === 0 ? (
          <span className="muted">none</span>
        ) : (
          <>
            {plural(site.connections.total, "login")}
            <div className="muted">
              {authenticated} signed in
              {expired > 0 && <span className="warn-text"> · {expired} expired</span>}
              {error > 0 && <span className="danger-text"> · {error} failing</span>}
            </div>
          </>
        )}
      </td>
      <td className="small-text">
        {site.capabilities.length === 0 ? (
          <span className="muted">{site.draftCapabilities > 0 ? "none active" : "none"}</span>
        ) : (
          <>
            {plural(site.capabilities.length, "capability", "capabilities")}
            {site.degraded > 0 && (
              <div>
                <span className="status-badge status-degraded">{site.degraded} degraded</span>
              </div>
            )}
          </>
        )}
        {site.draftCapabilities > 0 && (
          <div className="muted">{plural(site.draftCapabilities, "draft")} to test</div>
        )}
      </td>
      <td className="small-text">
        {site.lastRun ? (
          <>
            {runLabel(site.lastRun)} <RunStatusBadge status={site.lastRun.status} />
            <div className="muted">{timeAgo(Date.parse(site.lastRun.createdAt))}</div>
          </>
        ) : (
          <span className="muted">never</span>
        )}
      </td>
    </tr>
  );
}
