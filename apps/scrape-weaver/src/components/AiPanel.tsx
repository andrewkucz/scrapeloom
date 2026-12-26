import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { GenerateStep, ScraperDetail } from "../../server/types.ts";
import { errorDetails, isCancellation } from "../api.ts";
import { useAiStatus } from "../lib/ai.ts";
import { Link } from "../lib/router.tsx";
import { createScraper, useInvalidateScrapers } from "../lib/scrapers.ts";
import type { JobMutation } from "../lib/useJob.ts";
import type { StudioDraft } from "../views/StudioView.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import { CopyButton, ErrorBox, formatMs, formatNumber, plural } from "./common.tsx";
import { JobStatus } from "./JobStatus.tsx";
import { SaveDialog } from "./SaveDialog.tsx";

const stepsOf = (log: { data?: unknown }[]): GenerateStep[] =>
  log.flatMap((entry) => {
    const step = (entry.data as { step?: GenerateStep } | undefined)?.step;
    return step ? [step] : [];
  });

const formatCost = (cost: number) =>
  cost === 0 ? "no cost reported" : cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`;

/**
 * Generate a definition with AI: the model looks at the page (and, when it
 * needs to, loads it in a browser), writes a definition, and runs it until
 * it returns what the user asked for.
 */
export function AiPanel({
  ai,
  intent,
  onIntentChange,
  onGenerate,
  onOpenDraft,
}: {
  ai: JobMutation<"generate">;
  intent: string;
  onIntentChange: (intent: string) => void;
  onGenerate: () => void;
  onOpenDraft: (draft: StudioDraft) => void;
}) {
  const status = useAiStatus();
  const queryClient = useQueryClient();
  const invalidateScrapers = useInvalidateScrapers();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<ScraperDetail | null>(null);
  const result = ai.data;
  const steps = result?.steps ?? stepsOf(ai.progress?.log ?? []);

  // A new generation (or a finished one) changes how many are left today.
  useEffect(() => {
    if (!ai.isPending) void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
    setSaved(null);
  }, [ai.isPending, queryClient]);

  if (status.data && !status.data.enabled) {
    return (
      <section className="panel">
        <h2>Generate with AI</h2>
        <p className="muted">
          AI generation is not set up on this server. Set <code>OPENROUTER_API_KEY</code> and{" "}
          <code>OPENROUTER_MODEL</code> (any OpenRouter model that supports tool calling) and
          restart it.
        </p>
      </section>
    );
  }
  const left = status.data ? Math.max(0, status.data.dailyLimit - status.data.usedToday) : null;

  return (
    <div className="stack">
      <section className="panel ai-head">
        <label className="field">
          <span>What do you want from this page?</span>
          <textarea
            className="ai-intent"
            value={intent}
            onChange={(e) => onIntentChange(e.target.value)}
            placeholder="e.g. the latest posts with title, link, author and date"
            rows={2}
          />
        </label>
        <div className="network-controls">
          <button
            type="button"
            className="primary"
            onClick={onGenerate}
            disabled={ai.isPending || left === 0}
          >
            {result || ai.isError ? "Generate again" : "Generate a definition"}
          </button>
          <span className="muted small-text">
            {status.data?.model && <code>{status.data.model}</code>}
            {left !== null && ` · ${plural(left, "generation")} left today`}
          </span>
        </div>
        {!result && !ai.isPending && !ai.isError && (
          <p className="muted">
            A model looks at the page the way you would here (the suggestions, the markup, the API
            calls in a browser), writes a definition, and runs it until it returns what you asked
            for. It only finishes with a definition that worked. It takes a minute or two.
          </p>
        )}
      </section>

      {ai.isPending && (
        <div className="placeholder">
          <JobStatus progress={ai.progress} running="Working on it…" onCancel={ai.cancel} />
        </div>
      )}
      {ai.isError && !isCancellation(ai.error) && (
        <ErrorBox error={errorDetails(ai.error)} title="No definition this time" />
      )}

      {result && !ai.isPending && (
        <section className="panel ai-result">
          <div className="section-row">
            <h2>{result.definition.name}</h2>
            <span className="code-pill ok">ran and returned data</span>
            <span className="spacer" />
            <button
              type="button"
              className="primary"
              onClick={() => onOpenDraft({ text: result.text, format: result.format })}
            >
              Open in Studio
            </button>
            {saved ? (
              <Link to={`/app/scrapers/${saved.id}`} className="button">
                Saved: open it
              </Link>
            ) : (
              <button type="button" onClick={() => setSaving(true)}>
                Save…
              </button>
            )}
          </div>
          {result.explanation && <p>{result.explanation}</p>}
          <div className="ai-columns">
            <div className="stack">
              <div className="section-row">
                <strong>Definition</strong>
                <span className="spacer" />
                <CopyButton text={result.text} />
              </div>
              <CodeEditor
                value={result.text}
                language="yaml"
                readOnly
                className="ai-editor"
                ariaLabel="Generated definition"
              />
            </div>
            <div className="stack">
              <strong>What it returned</strong>
              <CodeEditor
                value={JSON.stringify(result.output, null, 2)}
                language="json"
                readOnly
                className="ai-editor"
                ariaLabel="Output"
              />
            </div>
          </div>
          <p className="muted small-text">
            {plural(result.usage.turns, "turn")} ·{" "}
            {formatNumber(result.usage.promptTokens + result.usage.completionTokens)} tokens
            {result.usage.cachedTokens > 0 &&
              ` (${formatNumber(result.usage.cachedTokens)} cached)`}{" "}
            · {formatCost(result.usage.cost)} · {formatMs(result.durationMs)} ·{" "}
            <code>{result.usage.model}</code>
          </p>
        </section>
      )}

      {steps.length > 0 && (
        <section className="panel">
          <h2>Steps</h2>
          <ol className="ai-steps">
            {steps.map((step, i) => (
              <li
                key={`${step.at}-${i}`}
                className={step.tool === null ? "note" : step.ok === false ? "failed" : "done"}
              >
                <span className="ai-step-title">{step.title}</span>
                {step.detail && <span className="muted small-text"> {step.detail}</span>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {saving && result && (
        <SaveDialog
          initial={{
            title: result.definition.name,
            description: result.definition.description ?? "",
            visibility: "private",
          }}
          definition={result.definition}
          onSave={async (details) => {
            const scraper = await createScraper({
              text: result.text,
              format: result.format,
              ...details,
            });
            setSaved(scraper);
            setSaving(false);
            void invalidateScrapers();
          }}
          onClose={() => setSaving(false)}
        />
      )}
    </div>
  );
}
