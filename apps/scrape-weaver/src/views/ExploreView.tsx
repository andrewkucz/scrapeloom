import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import type { ScraperSummary } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import { Empty, ErrorBox, StatusBadge } from "../components/common.tsx";
import { Link, navigate } from "../lib/router.tsx";
import {
  forkScraper,
  getScraper,
  listPublic,
  timeAgo,
  useInvalidateScrapers,
} from "../lib/scrapers.ts";
import { CatalogView } from "./CatalogView.tsx";
import { draftFromScraper, type StudioDraft } from "./StudioView.tsx";

type Tab = "community" | "curated";

/** Scrapers shared publicly on this instance, and the curated catalog. */
export function ExploreView({
  tab,
  onOpen,
  onOpenDraft,
}: {
  tab: Tab;
  onOpen: (open: OpenInStudio) => void;
  onOpenDraft: (draft: StudioDraft) => void;
}) {
  return (
    <div className="explore stack">
      <nav className="subtabs" aria-label="Explore">
        <Link
          to="/app/explore"
          className={tab === "community" ? "subtab active" : "subtab"}
          aria-current={tab === "community" ? "page" : undefined}
        >
          Shared scrapers
        </Link>
        <Link
          to="/app/explore/curated"
          className={tab === "curated" ? "subtab active" : "subtab"}
          aria-current={tab === "curated" ? "page" : undefined}
        >
          Curated catalog
        </Link>
      </nav>
      {tab === "community" ? (
        <Community onOpenDraft={onOpenDraft} />
      ) : (
        <CatalogView onOpen={onOpen} />
      )}
    </div>
  );
}

function Community({ onOpenDraft }: { onOpenDraft: (draft: StudioDraft) => void }) {
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const scrapers = useQuery({
    queryKey: ["scrapers", "public", query],
    queryFn: ({ signal }) => listPublic(query, signal),
    placeholderData: (previous) => previous,
  });
  const invalidate = useInvalidateScrapers();
  const [error, setError] = useState<unknown>(null);

  const fork = async (scraper: ScraperSummary) => {
    setError(null);
    try {
      const copy = await forkScraper(scraper.id);
      await invalidate();
      navigate(`/app/scrapers/${copy.id}`);
    } catch (caught) {
      setError(caught);
    }
  };
  const openInStudio = async (scraper: ScraperSummary) => {
    setError(null);
    try {
      onOpenDraft(draftFromScraper(await getScraper(scraper.id)));
    } catch (caught) {
      setError(caught);
    }
  };

  return (
    <>
      <div className="catalog-head">
        <div>
          <h1>Shared scrapers</h1>
          <p className="muted">
            Definitions people on this instance made public. Fork one to keep your own copy (with
            its own health checks), or open it in the Studio to try it.
          </p>
        </div>
        <input
          type="search"
          className="search small-search"
          placeholder="Search name, host, tag…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search shared scrapers"
        />
      </div>
      {error !== null && <ErrorBox error={errorDetails(error)} />}
      {scrapers.isError ? (
        <ErrorBox error={errorDetails(scrapers.error)} title="Could not load shared scrapers" />
      ) : scrapers.isPending ? (
        <Empty>Loading…</Empty>
      ) : scrapers.data.length === 0 ? (
        <Empty>
          {query
            ? "Nothing shared matches that."
            : "Nobody has shared a scraper yet. Make one of yours public from its page."}
        </Empty>
      ) : (
        <div className="card-grid">
          {scrapers.data.map((scraper) => (
            <article key={scraper.id} className="card">
              <header>
                <h3>
                  <Link to={`/app/scrapers/${scraper.id}`}>{scraper.title}</Link>
                </h3>
                {scraper.lastCheck && <StatusBadge status={scraper.lastCheck.status} />}
              </header>
              {scraper.description && <p>{scraper.description}</p>}
              <div className="chips">
                <span className="code-pill">{scraper.sourceType}</span>
                {scraper.sourceHost && <span className="code-pill">{scraper.sourceHost}</span>}
                {scraper.tags.slice(0, 4).map((tag) => (
                  <span key={tag} className="chip">
                    {tag}
                  </span>
                ))}
              </div>
              <footer>
                <span className="muted small-text">
                  {scraper.mine ? "You" : scraper.owner.name} · {timeAgo(scraper.updatedAt)}
                </span>
                <span className="spacer" />
                <button type="button" className="small" onClick={() => void openInStudio(scraper)}>
                  Open in Studio
                </button>
                {!scraper.mine && (
                  <button
                    type="button"
                    className="small primary"
                    onClick={() => void fork(scraper)}
                  >
                    Fork
                  </button>
                )}
              </footer>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
