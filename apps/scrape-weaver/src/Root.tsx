import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { type SessionUser, useSession } from "./lib/auth.ts";
import { navigate, safeNext, useLocation } from "./lib/router.tsx";
import { Account } from "./pages/Account.tsx";
import { SignIn, SignUp } from "./pages/AuthPages.tsx";
import { Landing } from "./pages/Landing.tsx";
import { NotFound } from "./pages/NotFound.tsx";
import { VIEWS, Workbench } from "./Workbench.tsx";

// The connect page (an app's request) loads on its own, keeping it out of the main bundle.
const ConnectPageView = lazy(() =>
  import("./pages/Connect.tsx").then((m) => ({ default: m.ConnectPageView })),
);
const ConnectSignedOut = lazy(() =>
  import("./pages/Connect.tsx").then((m) => ({ default: m.ConnectSignedOut })),
);

// So does the API reference.
const ApiDocs = lazy(() => import("./pages/ApiDocs.tsx").then((m) => ({ default: m.ApiDocs })));

/** Old playground links (`/#/studio`) open the same view in the workbench. */
function legacyHashRoute(): string | null {
  const name = window.location.hash.replace(/^#\/?/, "").split("?")[0] ?? "";
  if (name === "catalog") return "/app/explore/curated";
  return (VIEWS as readonly string[]).includes(name) ? `/app/${name}` : null;
}

function Loading() {
  return (
    <div className="loading-screen" aria-busy="true">
      <img src="/favicon.svg" alt="" width="36" height="36" />
      <span className="muted">Loading…</span>
    </div>
  );
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return <Loading />;
}

/** Renders its children only for a signed-in user; everyone else goes to sign-in. */
function RequireUser({
  pathname,
  children,
}: {
  pathname: string;
  children: (user: SessionUser, token: string) => ReactNode;
}) {
  const { data: session, isPending } = useSession();
  if (isPending) return <Loading />;
  if (!session) {
    const next = pathname + window.location.search;
    return <Redirect to={`/sign-in?next=${encodeURIComponent(next)}`} />;
  }
  return children(session.user, session.session.token);
}

/**
 * `/connect/:id`: an app's request. Signed out, it says what the page is and links to sign-in,
 * which comes back here (query string included).
 */
function ConnectRoute({ id }: { id: string }) {
  const { data: session, isPending } = useSession();
  if (isPending) return <Loading />;
  return (
    <Suspense fallback={<Loading />}>
      {session ? <ConnectPageView id={id} user={session.user} /> : <ConnectSignedOut id={id} />}
    </Suspense>
  );
}

/** Signed-in users skip the sign-in and sign-up pages. */
function GuestOnly({ children }: { children: ReactNode }) {
  const { data: session, isPending } = useSession();
  const { search } = useLocation();
  if (isPending) return <Loading />;
  if (session) return <Redirect to={safeNext(search.get("next"))} />;
  return children;
}

export function Root() {
  const { pathname } = useLocation();

  const legacy = pathname === "/" ? legacyHashRoute() : null;
  if (legacy) return <Redirect to={legacy} />;

  if (pathname === "/") return <Landing />;
  if (pathname === "/docs" || pathname === "/docs/api") {
    return (
      <Suspense fallback={<Loading />}>
        <ApiDocs />
      </Suspense>
    );
  }
  if (pathname === "/sign-in") {
    return (
      <GuestOnly>
        <SignIn />
      </GuestOnly>
    );
  }
  if (pathname === "/sign-up") {
    return (
      <GuestOnly>
        <SignUp />
      </GuestOnly>
    );
  }
  if (pathname === "/account") {
    return (
      <RequireUser pathname={pathname}>
        {(user, token) => <Account user={user} sessionToken={token} />}
      </RequireUser>
    );
  }
  const connect = /^\/connect\/([^/]+)$/.exec(pathname);
  if (connect) {
    let id: string | null = null;
    try {
      id = decodeURIComponent(connect[1]!);
    } catch {
      id = null;
    }
    if (id) return <ConnectRoute key={id} id={id} />;
  }
  if (pathname === "/app" || pathname.startsWith("/app/")) {
    return <RequireUser pathname={pathname}>{(user) => <Workbench user={user} />}</RequireUser>;
  }
  return <NotFound />;
}
