import { SiteLayout } from "../components/SiteLayout.tsx";
import { useSession } from "../lib/auth.ts";
import { Link } from "../lib/router.tsx";

const FEATURES = [
  {
    title: "Inspect",
    to: "/app/inspect",
    body: "Say what you want from a page and AI writes a scraper, running it until it works. Or see everything ScrapeLoom can extract from a URL yourself: structured data, embedded state, feeds, data endpoints, and verified definitions ready to run.",
    points: [
      "Scrapers built with AI",
      "Verified suggestions",
      "Network capture in a real browser",
      "Searchable payloads",
    ],
  },
  {
    title: "Studio",
    to: "/app/studio",
    body: "Write a definition in JSON or YAML with live validation, then run it with a full report: per-field coverage, a filterable trace, diagnostics, and the redacted request log.",
    points: [
      "Inputs from JSON Schema",
      "Health checks against the live site",
      "A library in your browser",
    ],
  },
  {
    title: "Catalog",
    to: "/app/catalog",
    body: "Browse the curated definitions by category and tag, open any of them in the studio, and health-check one or all of them against the live sites.",
    points: ["Site-specific and generic", "One-click health checks", "Real example outputs"],
  },
];

const STEPS = [
  {
    title: "Inspect a URL",
    body: "Scrape Weaver fetches it and reports every structure it can read.",
  },
  {
    title: "Weave a definition",
    body: "Tell AI what you want or start from a suggestion, then refine fields in the studio.",
  },
  {
    title: "Run and check it",
    body: "Get typed output with a trace, and keep it healthy over time.",
  },
];

const SAMPLE_DEFINITION = `{
  "name": "npm-package",
  "inputs": { "properties": { "name": { "type": "string" } } },
  "source": {
    "type": "json",
    "url": "https://registry.npmjs.org/{+name}"
  },
  "extract": {
    "fields": {
      "name": { "path": "/name" },
      "version": { "jsonata": "\`dist-tags\`.latest" },
      "license": { "path": "/license" }
    }
  }
}`;

const SAMPLE_OUTPUT = `{
  "name": "left-pad",
  "version": "1.3.0",
  "license": "WTFPL"
}`;

export function Landing() {
  const { data: session } = useSession();

  return (
    <SiteLayout>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">Built on ScrapeLoom</p>
          <h1>Weave any page into structured data.</h1>
          <p className="lede">
            Scrape Weaver is a workbench for declarative scraping. Inspect a URL, turn what it finds
            into a definition, and run it with a report that shows where every value came from.
          </p>
          <div className="hero-actions">
            {session ? (
              <Link className="button primary large" to="/app">
                Open the workbench
              </Link>
            ) : (
              <>
                <Link className="button primary large" to="/sign-up">
                  Create an account
                </Link>
                <Link className="button large" to="/sign-in">
                  Sign in
                </Link>
              </>
            )}
          </div>
          {session ? null : (
            <p className="muted small-text">
              Access is invite-only: sign up with an email on this instance's access list.
            </p>
          )}
        </div>

        <figure className="hero-preview" aria-label="A definition and the output it produces">
          <div className="window">
            <div className="window-bar" aria-hidden="true">
              <span />
              <span />
              <span />
              <em>definition.json</em>
            </div>
            <pre>{SAMPLE_DEFINITION}</pre>
          </div>
          <div className="window window-output">
            <div className="window-bar" aria-hidden="true">
              <span />
              <span />
              <span />
              <em>output · name: "left-pad"</em>
            </div>
            <pre>{SAMPLE_OUTPUT}</pre>
          </div>
        </figure>
      </section>

      <section className="section" id="features">
        <header className="section-header">
          <h2>Three views, one loom</h2>
          <p className="muted">
            Everything you need to go from an unknown page to a dependable scraper.
          </p>
        </header>
        <div className="feature-grid">
          {FEATURES.map((feature) => (
            <article className="feature" key={feature.title}>
              <h3>{feature.title}</h3>
              <p>{feature.body}</p>
              <ul>
                {feature.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
              {session ? (
                <Link className="feature-link" to={feature.to}>
                  Open {feature.title} →
                </Link>
              ) : null}
            </article>
          ))}
        </div>
      </section>

      <section className="section" id="how-it-works">
        <header className="section-header">
          <h2>How it works</h2>
        </header>
        <ol className="steps">
          {STEPS.map((step, index) => (
            <li key={step.title}>
              <span className="step-number" aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <h3>{step.title}</h3>
                <p className="muted">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="section">
        <div className="cta">
          <div>
            <h2>{session ? "Pick up where you left off" : "Have an invite?"}</h2>
            <p className="muted">
              {session
                ? "Your drafts, library and recent URLs are saved in this browser."
                : "Create an account with the email you were invited with."}
            </p>
          </div>
          <Link className="button primary large" to={session ? "/app" : "/sign-up"}>
            {session ? "Open the workbench" : "Create an account"}
          </Link>
        </div>
      </section>
    </SiteLayout>
  );
}
