/**
 * The internal API's shapes for connect sessions and grants (`/api/connect-sessions`,
 * `/api/grants`), shared by the server and the web app. Timestamps are epoch ms, like the rest
 * of the internal API; `Connection` is the public API's DTO (`@scrapeloom/client`).
 *
 * The public side (`/api/v1/connect-sessions`, `/api/v1/grant`) uses the client's types.
 */
import type {
  CapabilityEffect,
  Connection,
  ConnectSessionStatus,
  OAuthAppRef,
  OAuthAppSuggestion,
  SiteRef,
  WeaverUser,
} from "@scrapeloom/client";

export type ConnectSessionKind = "pair" | "oauth" | "site" | "repair";

/** What a session asks for, as the page shows it: resolved against the viewer's apps and sites. */
export type ConnectPageWant =
  | {
      kind: "oauth";
      /** The app the client named, when it's one of the viewer's; else pick or add one. */
      app: OAuthAppRef | null;
      /** The label the client suggested for a new account. */
      label: string | null;
      /** Settings to prefill a new OAuth app with. Never a secret. */
      suggest: OAuthAppSuggestion | null;
    }
  | {
      kind: "site";
      /** The site the client named, when it's one of the viewer's; else pick or add one. */
      site: SiteRef | null;
      /** Name and start URL to prefill a new site with. */
      suggest: { name: string; startUrl: string } | null;
    }
  | {
      kind: "repair";
      connection: Connection;
      mode: "auto" | "manual";
    };

/** Why the viewer can't act on a session. */
export type ConnectPageRefusal =
  /** It was made with another Scrape Weaver user's token. Nothing else about it is shown. */
  | "other-account"
  /** It's settled (see `status`). */
  | "settled";

/** `GET /api/connect-sessions/:id`: everything the `/connect/:id` page shows. */
export interface ConnectPage {
  id: string;
  kind: ConnectSessionKind;
  status: ConnectSessionStatus;
  /** Shown on both sides, so the person can tell the request is theirs. */
  code: string;
  /** Who is asking, as the app named itself: not verified. */
  client: { name: string; detail: string | null };
  /**
   * True when the connections picked here will be granted to an app (pairing, or a session made
   * by an app's scoped token); false for a session made with a personal token.
   */
  grants: boolean;
  /** Pairing: the effect ceiling the app asked for (the person may lower it when approving). */
  maxEffect: CapabilityEffect;
  /** Null for a plain pairing, and when `refusal` is `other-account`. */
  want: ConnectPageWant | null;
  /** Whether the signed-in user may act on it now (approve, decline, connect, sign in). */
  mayAct: boolean;
  refusal: ConnectPageRefusal | null;
  /**
   * The viewer's connections the person can pick from: an OAuth want's accounts (of its app,
   * when it names one), a site want's logins (of its site, when it names one). Empty otherwise,
   * and when the viewer may not act.
   */
  candidates: Connection[];
  /** Ids of connections added during the session (OAuth accounts connected from it): preselect them. */
  added: string[];
  /** `completed`: the connections picked, added or repaired. */
  connections: Connection[];
  /** Repairs of a site login: the sign-in run (watch it with `/api/sites/runs/:runId`). */
  run: { id: string; siteId: string; status: string; waitingFor: string | null } | null;
  /** `waiting`: what for (`"bridge"`: start the bridge, then retry). */
  waitingFor: string | null;
  /** `failed`: why. */
  error: string | null;
  /** Pairing, once approved: who approved it. */
  approvedBy: WeaverUser | null;
  expiresAt: number;
  settledAt: number | null;
  createdAt: number;
}

/** `POST /api/connect-sessions/:id/approve`. */
export interface ConnectApproval {
  /** The viewer's connections to grant (or pick): none for a plain pairing, at least one otherwise. */
  connections: string[];
  /** Pairing only: lower (or raise) the effect ceiling. Default: what the app asked for. */
  maxEffect?: CapabilityEffect;
}

/** `POST /api/connect-sessions/:id/oauth`: connect a new account (`app`) or authorize one again. */
export type ConnectOAuthStart = { app: string; label?: string } | { connection: string };

/** `POST /api/connect-sessions/:id/sign-in`: a repair's sign-in, again or by hand. */
export interface ConnectSignIn {
  mode?: "auto" | "manual";
}

// ---------------------------------------------------------------------------
// Grants (Settings › Connected apps)
// ---------------------------------------------------------------------------

/** A scoped token, as Settings › Connected apps and a connection's page show it. */
export interface GrantInfo {
  /** The token's id. */
  id: string;
  /** The app, as it named itself when pairing (not verified). */
  client: { name: string; detail: string | null };
  /** The token's first characters (`swk_AbC1x2`). */
  prefix: string;
  /** Who approved the pairing: the token acts as them. */
  approvedBy: WeaverUser;
  maxEffect: CapabilityEffect;
  connections: Connection[];
  createdAt: number;
  lastUsedAt: number | null;
}

/** `PATCH /api/grants/:id`. Omitted fields keep their value. */
export interface GrantUpdate {
  /** The whole new list (the viewer's connections). */
  connections?: string[];
  maxEffect?: CapabilityEffect;
}
