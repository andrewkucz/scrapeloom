import { useCallback, useEffect, useState } from "react";
import type { DefinitionFormat } from "../server/types.ts";
import { EMPTY_DEFINITION, toText } from "./lib/definitionText.ts";
import { useStoredState } from "./lib/storage.ts";
import { CatalogView } from "./views/CatalogView.tsx";
import { InspectView } from "./views/InspectView.tsx";
import { StudioView, type StudioDraft, type StudioPreset } from "./views/StudioView.tsx";

const ROUTES = ["inspect", "studio", "catalog"] as const;
type Route = (typeof ROUTES)[number];

const ROUTE_LABELS: Record<Route, { label: string; hint: string }> = {
  inspect: { label: "Inspect", hint: "See everything ScrapeLoom can extract from a URL" },
  studio: { label: "Studio", hint: "Edit, run, trace and health-check a definition" },
  catalog: { label: "Catalog", hint: "Browse and check the curated definitions" },
};

function routeFromHash(): Route {
  const name = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  return (ROUTES as readonly string[]).includes(name ?? "") ? (name as Route) : "inspect";
}

/** Everything another view can hand to the studio. */
export interface OpenInStudio {
  definition: unknown;
  url?: string;
  inputs?: Record<string, unknown>;
}

export function App() {
  const [route, setRoute] = useState<Route>(routeFromHash);
  const [draft, setDraft] = useStoredState<StudioDraft>("playground:draft", {
    text: toText(EMPTY_DEFINITION, "json"),
    format: "json",
  });
  const [preset, setPreset] = useState<StudioPreset | null>(null);
  const [headers, setHeaders] = useStoredState<[string, string][]>("playground:headers", []);

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = (next: Route) => {
    window.location.hash = `/${next}`;
  };

  const openInStudio = useCallback(
    ({ definition, url, inputs }: OpenInStudio) => {
      setDraft((current) => {
        const format: DefinitionFormat = current.format;
        return { text: toText(definition, format), format };
      });
      setPreset({ url, inputs, nonce: Date.now() });
      window.location.hash = "/studio";
    },
    [setDraft],
  );

  return (
    <div className="app">
      <header className="top">
        <a className="brand" href="#/inspect" aria-label="ScrapeLoom playground">
          <img src="/favicon.svg" alt="" width="22" height="22" />
          <span>
            scrape<strong>loom</strong>
          </span>
          <span className="brand-tag">playground</span>
        </a>
        <nav className="tabs" aria-label="Views">
          {ROUTES.map((name) => (
            <button
              key={name}
              type="button"
              className={route === name ? "tab active" : "tab"}
              aria-current={route === name ? "page" : undefined}
              title={ROUTE_LABELS[name].hint}
              onClick={() => navigate(name)}
            >
              {ROUTE_LABELS[name].label}
            </button>
          ))}
        </nav>
        <a
          className="github-link"
          href="https://github.com/andrewkucz/scrapeloom"
          target="_blank"
          rel="noreferrer"
          title="ScrapeLoom on GitHub"
        >
          Docs ↗
        </a>
      </header>

      <main className="main">
        {/* Views stay mounted so switching tabs keeps their results. */}
        <div hidden={route !== "inspect"} className="view">
          <InspectView headers={headers} onHeadersChange={setHeaders} onOpen={openInStudio} />
        </div>
        <div hidden={route !== "studio"} className="view">
          <StudioView
            draft={draft}
            onDraftChange={setDraft}
            preset={preset}
            headers={headers}
            onHeadersChange={setHeaders}
          />
        </div>
        <div hidden={route !== "catalog"} className="view">
          <CatalogView onOpen={openInStudio} />
        </div>
      </main>
    </div>
  );
}
