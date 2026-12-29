import type { InspectReport, InspectSuggestion } from "@scrapeloom/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import type { CuratedMatch, ScraperMatch } from "../../server/types.ts";
import { fetchCatalog } from "../api.ts";
import { intentTerms, relevance, type Relevance } from "../lib/intent.ts";
import { Link } from "../lib/router.tsx";
import { getScraper, matchScrapers } from "../lib/scrapers.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import { draftFromScraper, type StudioDraft } from "../views/StudioView.tsx";
import { AiButton, AiCallout } from "./Ai.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import { CopyButton, Dialog, Empty, formatNumber, plural, StatusBadge } from "./common.tsx";

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** Compact single-line JSON for selectors and extractors. */
const inline = (value: unknown) => JSON.stringify(value);

function sourceType(definition: InspectSuggestion["definition"]): string {
  const source = definition.source as { type?: string } | undefined;
  return source?.type ?? "source";
}

export function SuggestionCard({
  suggestion,
  onOpen,
  fit,
}: {
  suggestion: InspectSuggestion;
  onOpen: (open: OpenInStudio) => void;
  /** How well it fits what the user asked for, when they said. */
  fit?: Relevance;
}) {
  const [viewing, setViewing] = useState(false);
  const example = json(suggestion.definition.example ?? null);
  const lines = example.split("\n");
  const preview = lines.length > 14 ? `${lines.slice(0, 14).join("\n")}\n…` : example;
  const text = json(suggestion.definition);
  return (
    <article className={fit && fit.score > 0 ? "card suggestion fits" : "card suggestion"}>
      <header>
        <span className="code-pill">{sourceType(suggestion.definition)}</span>
        <h3>{suggestion.title}</h3>
        {fit && fit.score > 0 && (
          <span className="code-pill ok" title="Matches what you asked for">
            {fit.matched.join(", ")}
          </span>
        )}
      </header>
      <p className="muted">{suggestion.description}</p>
      <pre className="example-preview">{preview}</pre>
      <footer>
        <button
          type="button"
          className="primary small"
          onClick={() => onOpen({ definition: suggestion.definition })}
        >
          Open in Studio
        </button>
        <button type="button" className="small" onClick={() => setViewing(true)}>
          View definition
        </button>
        <CopyButton text={text} label="Copy JSON" />
      </footer>
      {viewing && (
        <Dialog
          title={suggestion.title}
          subtitle="Verified against the inspected response; its example is real output."
          onClose={() => setViewing(false)}
          actions={<CopyButton text={text} />}
        >
          <CodeEditor className="dialog-editor" value={text} language="json" readOnly />
        </Dialog>
      )}
    </article>
  );
}

export function Suggestions({
  report,
  matches,
  url,
  intent,
  onOpen,
  onOpenDraft,
  onGenerate,
}: {
  report: InspectReport;
  matches: CuratedMatch[];
  url: string;
  /** What the user said they want; ranks the suggestions. */
  intent: string;
  onOpen: (open: OpenInStudio) => void;
  onOpenDraft: (draft: StudioDraft) => void;
  /** Starts AI generation, when it is available. */
  onGenerate?: () => void;
}) {
  const saved = useQuery({
    queryKey: ["scrapers", "match", url],
    queryFn: ({ signal }) => matchScrapers(url, signal),
  });
  const ranked = useMemo(() => {
    const terms = intentTerms(intent);
    return report.suggestions
      .map((suggestion, index) => ({
        suggestion,
        index,
        fit: relevance(terms, {
          title: suggestion.title,
          description: suggestion.description,
          example: suggestion.definition.example,
          extra: sourceType(suggestion.definition),
        }),
      }))
      .sort((a, b) => b.fit.score - a.fit.score || a.index - b.index);
  }, [report.suggestions, intent]);
  const anyFit = ranked.some((r) => r.fit.score > 0);

  return (
    <div className="stack">
      {onGenerate && (
        <AiCallout
          usage={false}
          title={
            intent.trim() && !anyFit
              ? `No suggestion mentions “${intent.trim()}”. AI can build it.`
              : "Want exactly the data you have in mind?"
          }
          action={
            <AiButton primary onClick={onGenerate}>
              Build with AI
            </AiButton>
          }
        >
          {intent.trim()
            ? "A model writes a definition for what you asked for, and runs it until it works."
            : "Describe it at the top of the page. A model writes the definition, and runs it until it works."}
        </AiCallout>
      )}
      {(saved.data?.length ?? 0) > 0 && (
        <section className="panel">
          <h2>
            Saved scrapers for this URL <span className="count">{saved.data!.length}</span>
          </h2>
          <p className="muted">Yours and public ones whose URL pattern accepts this page.</p>
          <div className="match-list">
            {saved.data!.map((match) => (
              <SavedMatchRow key={match.scraper.id} match={match} onOpenDraft={onOpenDraft} />
            ))}
          </div>
        </section>
      )}
      {matches.length > 0 && (
        <section className="panel">
          <h2>
            Curated definitions for this URL <span className="count">{matches.length}</span>
          </h2>
          <p className="muted">
            From <code>@scrapeloom/definitions</code>: site-specific ones whose URL pattern matches,
            and generic ones this page has the data for.
          </p>
          <div className="match-list">
            {matches.map((match) => (
              <CuratedMatchRow key={match.name} match={match} url={url} onOpen={onOpen} />
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="section-row section-title">
          <h2>
            Suggested definitions <span className="count">{report.suggestions.length}</span>
            {intent.trim() && (
              <span className="muted small-text">
                {" "}
                {anyFit
                  ? `· best matches for “${intent.trim()}” first`
                  : `· none mention “${intent.trim()}”`}
              </span>
            )}
          </h2>
        </div>
        {report.suggestions.length === 0 ? (
          <Empty>No verified suggestions for this response.</Empty>
        ) : (
          <div className="card-grid">
            {ranked.map(({ suggestion, index, fit }) => (
              <SuggestionCard
                key={index}
                suggestion={suggestion}
                onOpen={onOpen}
                {...(intent.trim() ? { fit } : {})}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function SavedMatchRow({
  match,
  onOpenDraft,
}: {
  match: ScraperMatch;
  onOpenDraft: (draft: StudioDraft) => void;
}) {
  const [loading, setLoading] = useState(false);
  const { scraper } = match;
  const open = async () => {
    setLoading(true);
    try {
      onOpenDraft(draftFromScraper(await getScraper(scraper.id)));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="match-row">
      <span className={`code-pill match-${match.match}`}>{scraper.mine ? "yours" : "public"}</span>
      <Link to={`/app/scrapers/${scraper.id}`}>
        <strong>{scraper.title}</strong>
      </Link>
      <span className="muted match-desc">
        {scraper.mine ? "" : `by ${scraper.owner.name} · `}
        {Object.keys(match.inputs).length > 0
          ? `inputs ${JSON.stringify(match.inputs)}`
          : scraper.description}
      </span>
      {scraper.lastCheck && <StatusBadge status={scraper.lastCheck.status} />}
      <button type="button" className="small" disabled={loading} onClick={() => void open()}>
        Open in Studio
      </button>
    </div>
  );
}

function CuratedMatchRow({
  match,
  url,
  onOpen,
}: {
  match: CuratedMatch;
  url: string;
  onOpen: (open: OpenInStudio) => void;
}) {
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const open = async () => {
    setLoading(true);
    try {
      const catalog = await queryClient.fetchQuery({
        queryKey: ["catalog"],
        queryFn: () => fetchCatalog(),
      });
      const entry = catalog.find((d) => d.name === match.name);
      if (entry) onOpen({ definition: entry.definition, url, inputs: match.inputs });
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="match-row">
      <span className={`code-pill match-${match.match}`}>{match.match}</span>
      <strong>{match.name}</strong>
      <span className="muted match-desc" title={match.description}>
        {match.reason}
      </span>
      <button type="button" className="small" disabled={loading} onClick={() => void open()}>
        Run in Studio
      </button>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Block({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="panel">
      <h2>
        {title} {count !== undefined && <span className="count">{formatNumber(count)}</span>}
      </h2>
      {children}
    </section>
  );
}

const Code = ({ children }: { children: string }) => <code className="wrap">{children}</code>;

const Status = ({ status }: { status: number | null }) =>
  status === null ? (
    <span className="muted">not fetched</span>
  ) : (
    <span className={`code-pill ${status < 400 ? "ok" : "danger"}`}>{status}</span>
  );

/** Everything `inspect()` detected, one block per non-empty report field. */
export function Detected({ report }: { report: InspectReport }) {
  const og = Object.entries(report.openGraph);
  const blocks: ReactNode[] = [];

  if (report.embedded.length > 0) {
    blocks.push(
      <Block key="embedded" title="Embedded data" count={report.embedded.length}>
        <Table
          head={["Kind", "Summary", "Selector"]}
          rows={report.embedded.map((e) => [
            <span className="code-pill">{e.name ? `${e.kind} · ${e.name}` : e.kind}</span>,
            e.summary,
            <Code>{inline(e.selector)}</Code>,
          ])}
        />
      </Block>,
    );
  }
  if (report.jsonLd.length > 0) {
    blocks.push(
      <Block key="jsonld" title="JSON-LD" count={report.jsonLd.length}>
        <Table
          head={["Types", "Summary"]}
          rows={report.jsonLd.map((n) => [n.types.join(", "), n.summary])}
        />
      </Block>,
    );
  }
  for (const [key, title] of [
    ["microdata", "Microdata"],
    ["rdfa", "RDFa"],
    ["microformats", "Microformats"],
  ] as const) {
    const items = report[key];
    if (items.length > 0) {
      // Pages repeat the same item shape many times; show each shape once, with a count.
      const groups = new Map<string, { types: string; properties: string; count: number }>();
      for (const item of items) {
        const types = item.types.join(", ") || "—";
        const properties = item.properties.join(", ") || "—";
        const id = `${types}|${properties}`;
        const group = groups.get(id) ?? { types, properties, count: 0 };
        group.count++;
        groups.set(id, group);
      }
      blocks.push(
        <Block key={key} title={title} count={items.length}>
          <Table
            head={["Types", "Properties", "Items"]}
            rows={[...groups.values()].map((g) => [g.types, g.properties, formatNumber(g.count)])}
          />
        </Block>,
      );
    }
  }
  if (og.length > 0) {
    blocks.push(
      <Block key="og" title="Open Graph" count={og.length}>
        <Table
          head={["Property", "Value"]}
          rows={og.map(([k, v]) => [k, <Code>{typeof v === "string" ? v : inline(v)}</Code>])}
        />
      </Block>,
    );
  }
  if (report.lists.length > 0) {
    blocks.push(
      <Block key="lists" title="Repeated lists" count={report.lists.length}>
        <Table
          head={["Item selector", "Items", "Proposed fields", "Score"]}
          rows={report.lists.map((l) => [
            <Code>{l.selector}</Code>,
            formatNumber(l.count),
            Object.keys(l.fields).join(", ") || "—",
            l.score.toFixed(1),
          ])}
        />
      </Block>,
    );
  }
  if (report.tables.length > 0) {
    blocks.push(
      <Block key="tables" title="Tables" count={report.tables.length}>
        <Table
          head={["Selector", "Rows", "Columns"]}
          rows={report.tables.map((t) => [
            <Code>{t.selector}</Code>,
            formatNumber(t.rows),
            t.columns.join(", ") || "—",
          ])}
        />
      </Block>,
    );
  }
  if (report.pagination.length > 0) {
    blocks.push(
      <Block key="pagination" title="Pagination" count={report.pagination.length}>
        <Table
          head={["Next page", "Extractor"]}
          rows={report.pagination.map((p) => [<Code>{p.url}</Code>, <Code>{inline(p.next)}</Code>])}
        />
      </Block>,
    );
  }
  if (report.routeData.length > 0) {
    blocks.push(
      <Block key="route" title="Route-data endpoints" count={report.routeData.length}>
        <Table
          head={["Framework", "Endpoint", "Format", "Status", "Summary"]}
          rows={report.routeData.map((r) => [
            r.framework,
            <Code>{r.url}</Code>,
            r.format,
            <Status status={r.status} />,
            r.summary,
          ])}
        />
      </Block>,
    );
  }
  if (report.linkedEndpoints.length > 0) {
    blocks.push(
      <Block key="linked" title="Linked endpoints" count={report.linkedEndpoints.length}>
        <Table
          head={["Kind", "URL", "Found in", "Status", "Summary"]}
          rows={report.linkedEndpoints.map((l) => [
            <span className="code-pill">{l.kind}</span>,
            <Code>{l.url}</Code>,
            l.sources.join(", "),
            <Status status={l.status} />,
            l.summary,
          ])}
        />
      </Block>,
    );
  }
  if (report.frameworks.length > 0) {
    blocks.push(
      <Block
        key="frameworks"
        title="Server-rendered UI frameworks"
        count={report.frameworks.length}
      >
        <ul className="plain-list">
          {report.frameworks.map((f, i) => (
            <li key={i}>{f.summary}</li>
          ))}
        </ul>
      </Block>,
    );
  }
  if (report.feeds.length > 0) {
    blocks.push(
      <Block key="feeds" title="Feeds" count={report.feeds.length}>
        <Table
          head={["Type", "Title", "URL"]}
          rows={report.feeds.map((f) => [f.type ?? "—", f.title ?? "—", <Code>{f.href}</Code>])}
        />
      </Block>,
    );
  }
  if (report.rsc) {
    blocks.push(
      <Block key="rsc" title="React Server Components">
        <p>
          {plural(report.rsc.elements, "element")} and {plural(report.rsc.props, "props object")};
          root <code>{report.rsc.root}</code>.
        </p>
      </Block>,
    );
  }
  if (report.jsonArrays.length > 0) {
    blocks.push(
      <Block key="arrays" title="JSON arrays" count={report.jsonArrays.length}>
        <Table
          head={["Pointer", "Length", "Item keys"]}
          rows={report.jsonArrays.map((a) => [
            <Code>{a.pointer || "/"}</Code>,
            formatNumber(a.length),
            a.keys.join(", ") || "—",
          ])}
        />
      </Block>,
    );
  }
  if (report.skipped.length > 0) {
    blocks.push(
      <Block key="skipped" title="Skipped" count={report.skipped.length}>
        <ul className="plain-list muted">
          {report.skipped.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      </Block>,
    );
  }

  return blocks.length > 0 ? (
    <div className="stack">{blocks}</div>
  ) : (
    <Empty>Nothing structured was detected.</Empty>
  );
}
