import type { InspectSuggestion } from "@scrapeloom/core";
import { useState } from "react";
import type { Relevance } from "../lib/intent.ts";
import { type Inspected, originOf } from "../lib/origin.ts";
import type { OpenInStudio } from "../Workbench.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import { CopyButton, Dialog } from "./common.tsx";

const PREVIEW_LINES = 14;

const json = (value: unknown) => JSON.stringify(value, null, 2);

function InfoIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 7.25v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="4.75" r="0.95" fill="currentColor" />
    </svg>
  );
}

/** A definition `inspect()` proposed: what it returns, and where that comes from. */
export function SuggestionCard({
  suggestion,
  inspected,
  onOpen,
  fit,
}: {
  suggestion: InspectSuggestion;
  inspected: Inspected;
  onOpen: (open: OpenInStudio) => void;
  /** How well it fits what the user asked for, when they said. */
  fit?: Relevance;
}) {
  const [dialog, setDialog] = useState<"definition" | "origin" | null>(null);
  const { definition } = suggestion;
  const example = json(definition.example ?? null);
  const lines = example.split("\n");
  const preview =
    lines.length > PREVIEW_LINES ? `${lines.slice(0, PREVIEW_LINES).join("\n")}\n…` : example;
  const text = json(definition);
  const origin = originOf(definition, inspected);
  const fits = fit !== undefined && fit.score > 0;
  return (
    <article className={fits ? "card suggestion fits" : "card suggestion"}>
      <header>
        <h3>{suggestion.title}</h3>
        <p className="muted">{suggestion.description}</p>
      </header>
      <pre className="example-preview">{preview}</pre>
      <div className="suggestion-meta">
        <button
          type="button"
          className="origin"
          aria-haspopup="dialog"
          title="Where this data comes from"
          onClick={() => setDialog("origin")}
        >
          <InfoIcon />
          {origin.label}
        </button>
        {fits && (
          <span className="code-pill ok" title="Matches what you asked for">
            {fit.matched.join(", ")}
          </span>
        )}
      </div>
      <footer>
        <button type="button" className="primary small" onClick={() => onOpen({ definition })}>
          Open in Studio
        </button>
        <button type="button" className="small" onClick={() => setDialog("definition")}>
          View definition
        </button>
        <CopyButton text={text} label="Copy JSON" />
      </footer>
      {dialog === "definition" && (
        <Dialog
          title={suggestion.title}
          subtitle="Verified against the inspected response; its example is real output."
          onClose={() => setDialog(null)}
          actions={<CopyButton text={text} />}
        >
          <CodeEditor className="dialog-editor" value={text} language="json" readOnly />
        </Dialog>
      )}
      {dialog === "origin" && (
        <Dialog
          title="Where this comes from"
          subtitle={suggestion.title}
          size="form"
          onClose={() => setDialog(null)}
        >
          <div className="origin-details">
            <p>
              <strong>{origin.label}.</strong> {origin.about}
            </p>
            <dl className="facts">
              {origin.facts.map(([name, value]) => (
                <div key={name} className="fact">
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Dialog>
      )}
    </article>
  );
}
