import { useCallback, useState } from "react";
import type { DefinitionFormat } from "../server/types.ts";
import { Brand } from "./components/Brand.tsx";
import { UserMenu } from "./components/UserMenu.tsx";
import type { SessionUser } from "./lib/auth.ts";
import { EMPTY_DEFINITION, toText } from "./lib/definitionText.ts";
import { Link, navigate, useLocation } from "./lib/router.tsx";
import { useStoredState } from "./lib/storage.ts";
import { CatalogView } from "./views/CatalogView.tsx";
import { InspectView } from "./views/InspectView.tsx";
import { StudioView, type StudioDraft, type StudioPreset } from "./views/StudioView.tsx";

export const VIEWS = ["inspect", "studio", "catalog"] as const;
export type View = (typeof VIEWS)[number];

const VIEW_LABELS: Record<View, { label: string; hint: string }> = {
  inspect: { label: "Inspect", hint: "See everything ScrapeLoom can extract from a URL" },
  studio: { label: "Studio", hint: "Edit, run, trace and health-check a definition" },
  catalog: { label: "Catalog", hint: "Browse and check the curated definitions" },
};

/** `/app/<view>`; anything else under `/app` is the Inspect view. */
export function viewFromPath(pathname: string): View {
  const name = pathname.split("/")[2] ?? "";
  return (VIEWS as readonly string[]).includes(name) ? (name as View) : "inspect";
}

/** Everything another view can hand to the studio. */
export interface OpenInStudio {
  definition: unknown;
  url?: string;
  inputs?: Record<string, unknown>;
}

/**
 * The signed-in workbench. Its `localStorage` keys keep the `playground:`
 * prefix from before the rename, so existing drafts and libraries carry over.
 */
export function Workbench({ user }: { user: SessionUser }) {
  const view = viewFromPath(useLocation().pathname);
  const [draft, setDraft] = useStoredState<StudioDraft>("playground:draft", {
    text: toText(EMPTY_DEFINITION, "json"),
    format: "json",
  });
  const [preset, setPreset] = useState<StudioPreset | null>(null);
  const [headers, setHeaders] = useStoredState<[string, string][]>("playground:headers", []);

  const openInStudio = useCallback(
    ({ definition, url, inputs }: OpenInStudio) => {
      setDraft((current) => {
        const format: DefinitionFormat = current.format;
        return { text: toText(definition, format), format };
      });
      setPreset({ url, inputs, nonce: Date.now() });
      navigate("/app/studio");
    },
    [setDraft],
  );

  return (
    <div className="app">
      <header className="top">
        <Brand to="/app" tag="workbench" />
        <nav className="tabs" aria-label="Views">
          {VIEWS.map((name) => (
            <Link
              key={name}
              to={`/app/${name}`}
              className={view === name ? "tab active" : "tab"}
              aria-current={view === name ? "page" : undefined}
              title={VIEW_LABELS[name].hint}
            >
              {VIEW_LABELS[name].label}
            </Link>
          ))}
        </nav>
        <div className="top-end">
          <a
            className="github-link"
            href="https://github.com/andrewkucz/scrapeloom"
            target="_blank"
            rel="noreferrer"
            title="ScrapeLoom on GitHub"
          >
            Docs ↗
          </a>
          <UserMenu user={user} />
        </div>
      </header>

      <main className="main">
        {/* Views stay mounted so switching tabs keeps their results. */}
        <div hidden={view !== "inspect"} className="view">
          <InspectView headers={headers} onHeadersChange={setHeaders} onOpen={openInStudio} />
        </div>
        <div hidden={view !== "studio"} className="view">
          <StudioView
            draft={draft}
            onDraftChange={setDraft}
            preset={preset}
            headers={headers}
            onHeadersChange={setHeaders}
          />
        </div>
        <div hidden={view !== "catalog"} className="view">
          <CatalogView onOpen={openInStudio} />
        </div>
      </main>
    </div>
  );
}
