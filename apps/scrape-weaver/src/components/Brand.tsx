import { Link } from "../lib/router.tsx";

export function Brand({ to = "/", tag }: { to?: string; tag?: string }) {
  return (
    <Link className="brand" to={to} aria-label="Scrape Weaver">
      <img src="/favicon.svg" alt="" width="22" height="22" />
      <span>
        scrape<strong>weaver</strong>
      </span>
      {tag ? <span className="brand-tag">{tag}</span> : null}
    </Link>
  );
}
