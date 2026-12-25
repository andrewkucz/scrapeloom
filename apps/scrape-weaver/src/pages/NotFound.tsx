import { SiteLayout } from "../components/SiteLayout.tsx";
import { Link } from "../lib/router.tsx";

export function NotFound() {
  return (
    <SiteLayout>
      <div className="empty-page">
        <p className="eyebrow">404</p>
        <h1>This thread leads nowhere.</h1>
        <p className="muted">The page you were looking for doesn't exist.</p>
        <div className="hero-actions">
          <Link className="button primary" to="/">
            Go home
          </Link>
          <Link className="button" to="/app">
            Open the workbench
          </Link>
        </div>
      </div>
    </SiteLayout>
  );
}
