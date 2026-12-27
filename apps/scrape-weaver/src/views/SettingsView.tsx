import { Link } from "../lib/router.tsx";
import { BridgeView } from "./BridgeView.tsx";
import { ConnectedAppsView } from "./ConnectedAppsView.tsx";
import { OAuthAppsView } from "./OAuthAppsView.tsx";
import { TokensView } from "./TokensView.tsx";

export const SETTINGS_PAGES = ["tokens", "connected-apps", "bridge", "oauth-apps"] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

const LABELS: Record<SettingsPage, string> = {
  tokens: "API tokens",
  "connected-apps": "Connected apps",
  bridge: "Bridge",
  "oauth-apps": "OAuth apps",
};

/** `/app/settings/<page>`: API tokens (the default), connected apps, the bridge, and OAuth apps. */
export function SettingsView({ page }: { page: string | null }) {
  const current: SettingsPage = (SETTINGS_PAGES as readonly string[]).includes(page ?? "")
    ? (page as SettingsPage)
    : "tokens";
  return (
    <div className="settings stack">
      <nav className="subtabs" aria-label="Settings">
        {SETTINGS_PAGES.map((name) => (
          <Link
            key={name}
            to={`/app/settings/${name}`}
            className={current === name ? "subtab active" : "subtab"}
            aria-current={current === name ? "page" : undefined}
          >
            {LABELS[name]}
          </Link>
        ))}
      </nav>
      {current === "tokens" && <TokensView />}
      {current === "connected-apps" && <ConnectedAppsView />}
      {current === "bridge" && <BridgeView />}
      {current === "oauth-apps" && <OAuthAppsView />}
    </div>
  );
}
