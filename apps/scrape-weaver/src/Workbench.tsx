import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { DefinitionFormat } from "../server/types.ts";
import { Brand } from "./components/Brand.tsx";
import type { PickStart } from "./components/builder/context.ts";
import { UserMenu } from "./components/UserMenu.tsx";
import type { SessionUser } from "./lib/auth.ts";
import { BLANK_DEFINITION } from "./lib/builder.ts";
import { refreshStarter, toText } from "./lib/definitionText.ts";
import { Link, navigate, useLocation } from "./lib/router.tsx";
import { useStoredState } from "./lib/storage.ts";
import { ExploreView } from "./views/ExploreView.tsx";
import { InspectView } from "./views/InspectView.tsx";
import { ScrapersView } from "./views/ScrapersView.tsx";
import { StudioView, type StudioDraft, type StudioPreset } from "./views/StudioView.tsx";

// Sites, connections and settings load on first visit, keeping them out of the main bundle.
const SitesView = lazy(() =>
  import("./views/SitesView.tsx").then((m) => ({ default: m.SitesView })),
);
const ConnectionsView = lazy(() =>
  import("./views/ConnectionsView.tsx").then((m) => ({ default: m.ConnectionsView })),
);
const SettingsView = lazy(() =>
  import("./views/SettingsView.tsx").then((m) => ({ default: m.SettingsView })),
);

export const VIEWS = [
  "inspect",
  "studio",
  "scrapers",
  "explore",
  "sites",
  "connections",
  "settings",
] as const;
export type View = (typeof VIEWS)[number];

const VIEW_LABELS: Record<View, { label: string; hint: string }> = {
  inspect: { label: "Inspect", hint: "See what a URL offers, or have AI build a scraper for it" },
  studio: { label: "Studio", hint: "Edit, run, trace and health-check a definition" },
  scrapers: { label: "Scrapers", hint: "Your saved scrapers and their health" },
  explore: { label: "Explore", hint: "Scrapers others shared, and the curated catalog" },
  sites: { label: "Sites", hint: "Websites you sign in to, and what Scrape Weaver can do on them" },
  connections: {
    label: "Connections",
    hint: "Site logins and OAuth accounts requests are made as",
  },
  settings: { label: "Settings", hint: "API tokens, connected apps, the bridge, and OAuth apps" },
};

/** `/app/<view>[/<sub>]`; anything else under `/app` is the Inspect view. */
export function viewFromPath(pathname: string): { view: View; sub: string | null } {
  const [, , name = "", sub = null] = pathname.split("/");
  const view = (VIEWS as readonly string[]).includes(name) ? (name as View) : "inspect";
  return { view, sub: sub ? decodeURIComponent(sub) : null };
}

/** Everything another view can hand to the studio. */
export interface OpenInStudio {
  definition: unknown;
  url?: string;
  inputs?: Record<string, unknown>;
  /** Opens the page picker right away, starting here. */
  pick?: PickStart;
}

/**
 * The signed-in workbench. Its `localStorage` keys keep the `playground:`
 * prefix from before the rename, so existing drafts and libraries carry over.
 */
export function Workbench({ user }: { user: SessionUser }) {
  const { pathname } = useLocation();
  const { view, sub } = viewFromPath(pathname);
  // The catalog moved under Explore.
  useEffect(() => {
    if (pathname === "/app/catalog") navigate("/app/explore/curated", { replace: true });
  }, [pathname]);
  const [draft, setDraft] = useStoredState<StudioDraft>("playground:draft", {
    text: toText(BLANK_DEFINITION, "json"),
    format: "json",
  });
  useEffect(() => {
    setDraft((current) => {
      const text = refreshStarter(current.text, current.format);
      return text === current.text ? current : { ...current, text };
    });
  }, [setDraft]);
  const [preset, setPreset] = useState<StudioPreset | null>(null);

  const [aiRequest, setAiRequest] = useState(0);
  /** Goes to where AI builds a scraper, ready to type. */
  const buildWithAi = useCallback(() => {
    setAiRequest((n) => n + 1);
    navigate("/app/inspect");
  }, []);

  const openInStudio = useCallback(
    ({ definition, url, inputs, pick }: OpenInStudio) => {
      setDraft((current) => {
        const format: DefinitionFormat = current.format;
        return { text: toText(definition, format), format };
      });
      setPreset({ url, inputs, pick, nonce: Date.now() });
      navigate("/app/studio");
    },
    [setDraft],
  );
  const openDraft = useCallback(
    (next: StudioDraft) => {
      setDraft(next);
      setPreset({ nonce: Date.now() });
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
          <InspectView aiRequest={aiRequest} onOpen={openInStudio} onOpenDraft={openDraft} />
        </div>
        <div hidden={view !== "studio"} className="view">
          <StudioView
            draft={draft}
            onDraftChange={setDraft}
            preset={preset}
            onBuildWithAi={buildWithAi}
          />
        </div>
        {view === "scrapers" && (
          <div className="view">
            <ScrapersView id={sub} onOpenDraft={openDraft} onBuildWithAi={buildWithAi} />
          </div>
        )}
        {view === "explore" && (
          <div className="view">
            <ExploreView
              tab={sub === "curated" ? "curated" : "community"}
              onOpen={openInStudio}
              onOpenDraft={openDraft}
            />
          </div>
        )}
        <Suspense fallback={<div className="empty">Loading…</div>}>
          {view === "sites" && (
            <div className="view">
              <SitesView id={sub} />
            </div>
          )}
          {view === "connections" && (
            <div className="view">
              <ConnectionsView id={sub} />
            </div>
          )}
          {view === "settings" && (
            <div className="view">
              <SettingsView page={sub} />
            </div>
          )}
        </Suspense>
      </main>
    </div>
  );
}
