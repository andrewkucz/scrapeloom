import { useDeferredValue, useId, useMemo, useState } from "react";
import type { HtmlPage } from "../../server/types.ts";
import { BLANK_DEFINITION } from "../lib/builder.ts";
import {
  describeElement,
  type ElementHit,
  inScripts,
  searchElements,
  selectorFor,
} from "../lib/pick/html.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import { plural } from "./common.tsx";
import { Match } from "./Match.tsx";

const SHOWN = 5;

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

function scraperName(url: string): string {
  const host = new URL(url).hostname.replace(/^www\./, "");
  return host.replace(/[^a-z\d]+/gi, "-").replace(/^-|-$/g, "") || BLANK_DEFINITION.name;
}

/**
 * For what no suggestion covers: finds text in the page's HTML and opens the
 * Studio's page picker on it, or says where else the text comes from.
 */
export function HtmlCard({
  page,
  html,
  rendered,
  onOpen,
  onShow,
}: {
  page: HtmlPage;
  /** The page as the server sent it, which is what a scraper reads. */
  html: string;
  /** The page after its scripts ran, once a browser has loaded it. */
  rendered: string | undefined;
  onOpen: (open: OpenInStudio) => void;
  onShow: (tab: "network" | "payloads") => void;
}) {
  const hint = useId();
  const [query, setQuery] = useState("");
  const wanted = useDeferredValue(query).trim();
  const searching = wanted !== "";
  const document = useMemo(() => (searching ? parse(html) : null), [searching, html]);
  const found = useMemo(
    () => (document ? searchElements([document], wanted, SHOWN) : null),
    [document, wanted],
  );
  const missing = found?.total === 0;
  const renderedDocument = useMemo(
    () => (missing && rendered ? parse(rendered) : null),
    [missing, rendered],
  );
  const elsewhere = useMemo(() => {
    if (!missing || !document) return null;
    if (inScripts(document, wanted)) return "scripts";
    return renderedDocument && searchElements([renderedDocument], wanted, 1).total > 0
      ? "rendered"
      : "nowhere";
  }, [missing, document, renderedDocument, wanted]);

  const open = (hit?: ElementHit) =>
    onOpen({
      definition: { ...BLANK_DEFINITION, name: scraperName(page.source.url), source: page.source },
      pick: {
        search: query.trim(),
        ...(hit && document
          ? { selector: selectorFor([document], hit.element), take: hit.take }
          : {}),
      },
    });

  return (
    <article className="card html-card">
      <header>
        <h3>Can’t find the data you’re looking for?</h3>
        <p className="muted" id={hint}>
          You might need HTML selectors. Search for something you can see on the page, like a title
          or a price, and choose it: the Studio writes the selector for you.
        </p>
      </header>
      <input
        type="search"
        className="search"
        placeholder="Text on the page"
        aria-label="Search the page’s HTML"
        aria-describedby={hint}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          // Not while the results are still for what was typed before.
          if (found?.hits[0] && wanted === query.trim()) open(found.hits[0]);
        }}
      />
      {found && found.total > 0 && (
        <div className="html-hits">
          {found.hits.map((hit, i) => (
            <button
              key={i}
              type="button"
              className="html-hit"
              title="Pick this in the Studio"
              onClick={() => open(hit)}
            >
              <Match text={hit.text} query={wanted} />
              <code>
                {describeElement(hit.element)}
                {hit.take.startsWith("attr:") && ` ${hit.take.slice(5)}`}
              </code>
            </button>
          ))}
        </div>
      )}
      <p className="muted small-text html-card-status" role="status">
        {found && found.total > 0
          ? found.total > SHOWN
            ? `The first ${SHOWN} of ${found.total} matches. Type more to narrow them down.`
            : plural(found.total, "match", "matches")
          : elsewhere === "scripts"
            ? `“${wanted}” is in data inside the page’s scripts, not in its HTML. A suggestion above may already read it.`
            : elsewhere === "rendered"
              ? `“${wanted}” is added by scripts after the page loads, so selectors won’t find it. Look for the API it comes from.`
              : elsewhere === "nowhere"
                ? `“${wanted}” is not in the page’s HTML. If you see it in your browser, scripts may add it later.`
                : null}
      </p>
      <footer>
        <button type="button" className="small" onClick={() => open()}>
          Pick from the page
        </button>
        {elsewhere === "scripts" && (
          <button type="button" className="small" onClick={() => onShow("payloads")}>
            Search payloads
          </button>
        )}
        {(elsewhere === "rendered" || elsewhere === "nowhere") && (
          <button type="button" className="small" onClick={() => onShow("network")}>
            Open Network
          </button>
        )}
      </footer>
    </article>
  );
}
