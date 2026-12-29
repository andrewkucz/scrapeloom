import type { ReactNode } from "react";
import { useSession } from "../lib/auth.ts";
import { Link } from "../lib/router.tsx";
import { Brand } from "./Brand.tsx";
import { UserMenu } from "./UserMenu.tsx";

/** Header and footer for the pages outside the workbench. */
export function SiteLayout({
  children,
  minimal = false,
}: {
  children: ReactNode;
  minimal?: boolean;
}) {
  const { data: session, isPending } = useSession();

  return (
    <div className="site">
      <header className="site-header">
        <div className="site-header-inner">
          <Brand />
          {minimal ? null : (
            <nav className="site-nav" aria-label="Site">
              <a href="/#features">Features</a>
              <a href="/#how-it-works">How it works</a>
              <Link to="/docs/api">API</Link>
              <a href="https://github.com/andrewkucz/scrapeloom" target="_blank" rel="noreferrer">
                ScrapeLoom ↗
              </a>
            </nav>
          )}
          <div className="site-actions">
            {isPending ? null : session ? (
              <>
                <Link className="button primary" to="/app">
                  Open workbench
                </Link>
                <UserMenu user={session.user} />
              </>
            ) : (
              <>
                <Link className="button ghost" to="/sign-in">
                  Sign in
                </Link>
                <Link className="button primary" to="/sign-up">
                  Create account
                </Link>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="site-main">{children}</main>
      <footer className="site-footer">
        <div className="site-footer-inner">
          <span>
            Scrape Weaver runs on{" "}
            <a href="https://github.com/andrewkucz/scrapeloom" target="_blank" rel="noreferrer">
              ScrapeLoom
            </a>
            , the standards-first toolkit for declarative web data extraction.
          </span>
          <span className="muted">
            <Link to="/docs/api">API reference</Link> · Invite-only. MIT licensed.
          </span>
        </div>
      </footer>
    </div>
  );
}
