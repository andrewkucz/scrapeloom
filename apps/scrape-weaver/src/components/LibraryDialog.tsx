import { useMemo, useState } from "react";
import type { DefinitionFormat, ScraperSummary } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import { importLibrary, timeAgo, useInvalidateScrapers, useMyScrapers } from "../lib/scrapers.ts";
import { useStoredState } from "../lib/storage.ts";
import { Dialog, Empty, ErrorBox, plural, StatusBadge } from "./common.tsx";

/** Definitions the Studio kept in `localStorage` before saving moved to the account. */
export interface BrowserDefinition {
  name: string;
  text: string;
  format: DefinitionFormat;
  savedAt: string;
}

export const BROWSER_LIBRARY_KEY = "playground:library";

/** Offers to move definitions saved in this browser into the account, once. */
export function BrowserLibraryImport() {
  const [library, setLibrary] = useStoredState<BrowserDefinition[]>(BROWSER_LIBRARY_KEY, []);
  const invalidate = useInvalidateScrapers();
  const [state, setState] = useState<
    | { state: "idle" }
    | { state: "busy" }
    | { state: "done"; message: string }
    | { state: "error"; error: unknown }
  >({ state: "idle" });
  if (library.length === 0 && state.state !== "done") return null;

  const run = async () => {
    setState({ state: "busy" });
    try {
      const result = await importLibrary(
        library.map(({ name, text, format }) => ({ name, text, format })),
      );
      const failedNames = new Set(result.failed.map((f) => f.name));
      setLibrary((previous) => previous.filter((d) => failedNames.has(d.name)));
      await invalidate();
      setState({
        state: "done",
        message:
          `Imported ${plural(result.imported, "definition")}.` +
          (result.failed.length > 0
            ? ` ${plural(result.failed.length, "definition")} did not validate and stayed in this browser: ${result.failed.map((f) => f.name).join(", ")}.`
            : ""),
      });
    } catch (error) {
      setState({ state: "error", error });
    }
  };

  return (
    <div className="import-box">
      {state.state === "done" ? (
        <span>{state.message}</span>
      ) : (
        <>
          <span>
            <strong>{plural(library.length, "definition")}</strong> saved in this browser's library
            from before accounts. Import them as private scrapers?
          </span>
          <button
            type="button"
            className="small primary"
            onClick={run}
            disabled={state.state === "busy"}
          >
            {state.state === "busy" ? "Importing…" : "Import"}
          </button>
        </>
      )}
      {state.state === "error" && (
        <ErrorBox error={errorDetails(state.error)} title="Import failed" />
      )}
    </div>
  );
}

/** Pick one of your saved scrapers to open in the Studio. */
export function LibraryDialog({
  onOpen,
  onClose,
}: {
  onOpen: (scraper: ScraperSummary) => void;
  onClose: () => void;
}) {
  const scrapers = useMyScrapers();
  const [filter, setFilter] = useState("");
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (scrapers.data ?? []).filter(
      (s) =>
        !needle ||
        s.title.toLowerCase().includes(needle) ||
        s.slug.includes(needle) ||
        (s.sourceHost ?? "").includes(needle),
    );
  }, [scrapers.data, filter]);

  return (
    <Dialog title="Open a saved scraper" subtitle="Your scrapers, newest first" onClose={onClose}>
      <div className="form-stack">
        <BrowserLibraryImport />
        <input
          type="search"
          className="search"
          placeholder="Filter by name or host…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          autoFocus
        />
        {scrapers.isError ? (
          <ErrorBox error={errorDetails(scrapers.error)} title="Could not load your scrapers" />
        ) : scrapers.isPending ? (
          <Empty>Loading…</Empty>
        ) : visible.length === 0 ? (
          <Empty>
            {scrapers.data.length === 0
              ? "Nothing saved yet. Save a definition from the Studio to keep it in your account."
              : "No saved scraper matches."}
          </Empty>
        ) : (
          <ul className="library">
            {visible.map((scraper) => (
              <li key={scraper.id}>
                <button type="button" className="library-open" onClick={() => onOpen(scraper)}>
                  <strong>{scraper.title}</strong>
                  <code className="muted">{scraper.slug}</code>
                  {scraper.lastCheck && <StatusBadge status={scraper.lastCheck.status} />}
                  <span className="muted small-text">
                    r{scraper.revision} · {timeAgo(scraper.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
